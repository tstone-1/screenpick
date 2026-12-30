use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use crate::capture::CaptureResult;
use crate::qr_scan::QrScanResult;
use crate::shortcuts::ShortcutStatus;

#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct CaptureShortcut(pub String);

// A capture entry of the tray menu. Not `CaptureShortcut`: after a click in the
// menu the active window is no longer the one the user means.
#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct TrayCapture(pub String);

// Only a wake-up. The paths stay in the native queue.
#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct DocumentOpenRequested;

// An entry of the tray's Recent submenu, by the key that `set_tray_recents` got.
#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct TrayRecentOpened(pub String);

#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct ShortcutRegistration(pub ShortcutStatus);

#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct CaptureCompleted(pub u32, pub CaptureResult);

#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct CaptureCancelled(pub u32, pub String);

// The Scan QR mode's terminal event, in place of `CaptureCompleted`: the
// region was decoded, not saved. A failed scan emits `CaptureCancelled`.
#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct QrScanCompleted(pub u32, pub QrScanResult);

// Emitted by the tray's "Check for updates" item. The check itself runs in the
// webview (that is where the updater plugin's progress and banner live), so the
// tray can only ask for one — hence an event rather than a command.
#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct UpdateCheckRequested;

// Emitted when the app is about to exit, after the quit has been held. The
// frontend answers by flushing anything debounced (notably the document save)
// and then calling `confirm_exit`, which releases the hold. Rust cannot flush
// this itself: the pending write lives in the webview's timer, and the document
// payload it would persist is a render only the frontend can produce.
#[derive(Serialize, Deserialize, Clone, Debug, Type, Event)]
pub(crate) struct AppExiting;
