//! The main editor window, for the modules that bring it back: the tray, the
//! pickers after a capture, a second launch. Kept out of `capture` so those
//! modules do not depend on the capture code for a window call.

use tauri::{AppHandle, Manager};

pub(crate) fn restore_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// Both halves of a passive hide/show use the same native API. On Windows this
// leaves tao's cached VISIBLE flag consistent again when the capture finishes.
// A regular Tauri show may activate on both platforms.
#[cfg(target_os = "windows")]
pub(crate) fn set_background_window_visible(
    window: &tauri::WebviewWindow,
    visible: bool,
) -> Result<(), String> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        SWP_SHOWWINDOW,
    };
    let hwnd = window.hwnd().map_err(crate::errors::error_message)?;
    let visibility = if visible {
        SWP_SHOWWINDOW
    } else {
        SWP_HIDEWINDOW
    };
    // SAFETY: hwnd belongs to this live webview window. These flags preserve
    // foreground ownership, z-order, position and size.
    unsafe {
        SetWindowPos(
            hwnd,
            None,
            0,
            0,
            0,
            0,
            visibility | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER,
        )
    }
    .map_err(crate::errors::error_message)
}

#[cfg(target_os = "macos")]
pub(crate) fn set_background_window_visible(
    window: &tauri::WebviewWindow,
    visible: bool,
) -> Result<(), String> {
    dispatch2::run_on_main(|_| {
        let handle = window.ns_window().map_err(crate::errors::error_message)?;
        // SAFETY: Tauri returns this live webview's NSWindow. AppKit window
        // ordering is done on the main thread.
        let window = unsafe { handle.cast::<objc2_app_kit::NSWindow>().as_ref() }
            .ok_or("Main window is no longer available.")?;
        if visible {
            window.orderBack(None);
        } else {
            window.orderOut(None);
        }
        Ok(())
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn set_background_window_visible(
    window: &tauri::WebviewWindow,
    visible: bool,
) -> Result<(), String> {
    (if visible {
        window.show()
    } else {
        window.hide()
    })
    .map_err(crate::errors::error_message)
}
