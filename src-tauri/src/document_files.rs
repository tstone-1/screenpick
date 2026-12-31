//! Commands that save a document as a `.screenpick` file and open one. What is in
//! the file, and what is refused, is pure and lives in `document_format.rs`.

use std::path::Path;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};

use crate::atomic_write::write_atomic;
use crate::capture::{allowed_export_roots, save_imported_image, CaptureResult};
use crate::capture_trust_roots::verify_capture_source;
use crate::document_format::{pack, unpack};
use crate::export_validation::{is_document_path, verify_export_destination};
use crate::image_import::ImageBytes;
use crate::picker_session::run_capture_off_ui_thread;

// The image is saved like any other opened one. The annotations are for the page
// to check: it knows what they mean.
#[derive(Serialize, Deserialize, Clone, Debug, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenedDocument {
    capture: CaptureResult,
    annotations: String,
}

// `dest_path` comes from the save dialog, which has asked before an existing file
// is replaced. `source_path` is the image below the annotations; it is read here,
// so the page does not have to hand the pixels over.
#[tauri::command]
#[specta::specta]
pub(crate) async fn save_document_file(
    app: AppHandle,
    dest_path: String,
    source_path: String,
    title: String,
    annotations: String,
) -> Result<(), String> {
    if !is_document_path(&dest_path) {
        return Err("The file name must end with .screenpick.".to_string());
    }
    verify_export_destination(&dest_path, &allowed_export_roots(&app))?;
    let source = verify_capture_source(&app, &source_path)?;
    run_capture_off_ui_thread(move || {
        let image = std::fs::read(&source).map_err(|err| {
            log::error!("could not read {} to save it: {err}", source.display());
            "Could not read the image.".to_string()
        })?;
        let bytes = pack(&title, &annotations, &image)
            .map_err(|reason| format!("The document was not saved: {reason}."))?;
        write_atomic(Path::new(&dest_path), &bytes).map_err(|err| {
            log::error!("failed to write the document to {dest_path}: {err}");
            "Failed to write the document.".to_string()
        })
    })
    .await
}

// Always a new document with an image of its own. The file is not kept in mind,
// so nothing can write to it later.
#[tauri::command]
#[specta::specta]
pub(crate) async fn open_document_file(
    app: AppHandle,
    bytes: ImageBytes,
) -> Result<OpenedDocument, String> {
    run_capture_off_ui_thread(move || open_copy(&app, bytes.as_ref(), "")).await
}

fn open_copy(app: &AppHandle, bytes: &[u8], fallback: &str) -> Result<OpenedDocument, String> {
    let document = unpack(bytes)?;
    let title = if document.title.trim().is_empty() {
        fallback
    } else {
        &document.title
    };
    Ok(OpenedDocument {
        capture: save_imported_image(app, &document.image, title)?,
        annotations: document.annotations,
    })
}

// A refusal consumes one file. A failed IPC call consumes none and must not
// cause the page to keep invoking a broken command.
#[derive(Serialize, Type)]
pub(crate) enum LaunchDocument {
    Opened(OpenedDocument),
    Refused(String),
}

// The editor can collect the next launch but cannot supply a path to read.
#[tauri::command]
#[specta::specta]
pub(crate) async fn take_launch_document(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Option<LaunchDocument> {
    if window.label() != "main" {
        return None;
    }
    let path = app
        .state::<crate::document_launch::PendingDocuments>()
        .take(|| crate::main_window::restore_main_window(&app))?;
    let result = run_capture_off_ui_thread(move || {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        crate::document_launch::read_file(&path)
            .and_then(|bytes| open_copy(&app, &bytes, &name))
            .map_err(|why| format!("{name} was not opened: {why}."))
    })
    .await;
    Some(match result {
        Ok(document) => LaunchDocument::Opened(document),
        Err(message) => LaunchDocument::Refused(message),
    })
}
