//! Commands of the editor's Read text action. The engines are in
//! `ocr_windows.rs` and `ocr_macos.rs`, what is done around them is in `ocr.rs`.
//!
//! What was read is never logged, only how much.

#[cfg(target_os = "macos")]
use crate::ocr_macos::Engine;
#[cfg(target_os = "windows")]
use crate::ocr_windows::Engine;

use crate::image_import::ImageBytes;

// Whether the system has a text recognition ScreenPick can use. The page shows
// the button only then.
#[tauri::command]
#[specta::specta]
pub(crate) fn can_read_text() -> bool {
    cfg!(any(target_os = "windows", target_os = "macos"))
}

// Read the text in a picture. It arrives as the page would export it, so what is
// blurred there is blurred here too: this takes no path, and must not get one.
// An empty answer means there was no text.
#[tauri::command]
#[specta::specta]
pub(crate) async fn read_text_in_image(bytes: ImageBytes) -> Result<String, String> {
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    return crate::picker_session::run_capture_off_ui_thread(move || read_text(bytes.as_ref()))
        .await;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        drop(bytes);
        Err("Reading text is not available on this system.".to_string())
    }
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn read_text(bytes: &[u8]) -> Result<String, String> {
    let image = crate::image_decode::decode_image(bytes)
        .map_err(|reason| format!("The text was not read: {reason}."))?
        .into_rgba8();
    let engine = Engine::new()?;
    let plan = engine.plan(image.width(), image.height());
    let text = crate::ocr::read_text(&image, &plan, |picture| engine.read(picture))?;
    log::info!(
        "read {} characters of text in {} x {} pixels",
        text.chars().count(),
        image.width(),
        image.height()
    );
    Ok(text)
}

// Put text on the clipboard. The webview may do so only shortly after a click,
// and reading a large picture takes longer.
#[tauri::command]
#[specta::specta]
pub(crate) fn copy_text(text: String) -> Result<(), String> {
    arboard::Clipboard::new()
        .and_then(|mut clipboard| clipboard.set_text(text))
        .map_err(|err| {
            log::warn!("could not copy text to the clipboard: {err}");
            "Could not copy the text to the clipboard.".to_string()
        })
}
