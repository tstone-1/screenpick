//! Commands that open an image the user already has: a file dropped on the
//! window and the image on the clipboard. Decoding is pure and lives in
//! `image_decode.rs`.
//!
//! No command here takes a path. A dropped file arrives as its content, so
//! opening one needs no file-system permission at all.

use tauri::{
    ipc::{CommandArg, CommandItem, InvokeBody, InvokeError},
    AppHandle, Runtime,
};
use xcap::image::{DynamicImage, RgbaImage};

use crate::capture::{save_imported_image, CaptureResult};
use crate::image_decode::{decode_image, ensure_pixels_fit};
use crate::picker_session::run_capture_off_ui_thread;

/// The request body as sent, not as JSON: a `Vec<u8>` argument would turn every
/// byte into a decimal number in a string, several times the size of the file.
pub(crate) struct ImageBytes(Vec<u8>);

impl AsRef<[u8]> for ImageBytes {
    fn as_ref(&self) -> &[u8] {
        &self.0
    }
}

impl<'a, R: Runtime> CommandArg<'a, R> for ImageBytes {
    fn from_command(command: CommandItem<'a, R>) -> Result<Self, InvokeError> {
        match command.message.payload() {
            InvokeBody::Raw(bytes) => Ok(Self(bytes.clone())),
            InvokeBody::Json(_) => Err(InvokeError::from("The image must be sent as bytes.")),
        }
    }
}

// Not an argument in the generated bindings: `importImage` in
// editorCommands.ts sends the body.
impl specta::function::FunctionArg for ImageBytes {
    fn to_datatype(_: &mut specta::Types) -> Option<specta::datatype::DataType> {
        None
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn import_image(
    app: AppHandle,
    bytes: ImageBytes,
) -> Result<CaptureResult, String> {
    run_capture_off_ui_thread(move || {
        let image = decode_image(&bytes.0)?;
        save_imported_image(&app, &image, "Imported image")
    })
    .await
}

// Save the clipboard's image as a new capture. `None` means there is nothing
// to open: no image, or, with `skip_own`, only the one ScreenPick wrote there
// itself.
#[tauri::command]
#[specta::specta]
pub(crate) async fn import_clipboard_image(
    app: AppHandle,
    skip_own: bool,
) -> Result<Option<CaptureResult>, String> {
    run_capture_off_ui_thread(move || {
        if skip_own && crate::clipboard_watch::holds_own_image() {
            return Ok(None);
        }
        let Some(image) = clipboard_image()? else {
            return Ok(None);
        };
        save_imported_image(&app, &image, "Pasted image").map(Some)
    })
    .await
}

fn clipboard_image() -> Result<Option<DynamicImage>, String> {
    const UNREADABLE: &str = "Could not read the image on the clipboard.";

    let read = arboard::Clipboard::new().and_then(|mut clipboard| clipboard.get_image());
    let data = match read {
        Ok(data) => data,
        Err(arboard::Error::ContentNotAvailable) => return Ok(None),
        Err(err) => {
            log::warn!("could not read the clipboard image: {err}");
            return Err(UNREADABLE.to_string());
        }
    };
    // A side beyond u32 is far over the limit; saturating leaves the refusal
    // to the one check below.
    let width = u32::try_from(data.width).unwrap_or(u32::MAX);
    let height = u32::try_from(data.height).unwrap_or(u32::MAX);
    ensure_pixels_fit(width, height)
        .map_err(|reason| format!("The clipboard image was not opened: {reason}."))?;
    RgbaImage::from_raw(width, height, data.bytes.into_owned())
        .map(|image| Some(DynamicImage::ImageRgba8(image)))
        .ok_or_else(|| UNREADABLE.to_string())
}
