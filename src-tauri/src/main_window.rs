//! The main editor window, for the modules that bring it back: the tray, the
//! pickers after a capture, a second launch. Kept out of `capture` so those
//! modules do not depend on the capture code for a window call.

use tauri::{window::Color, AppHandle, Manager, Theme};

// `--window` in theme.css, for the time before the page is drawn: without it a
// window opens white, whatever the theme. themeContrast.test.ts compares them.
const WINDOW_LIGHT: Color = Color(0xee, 0xf1, 0xf4, 0xff);
const WINDOW_DARK: Color = Color(0x14, 0x18, 0x1d, 0xff);

pub(crate) fn window_background(theme: Theme) -> Color {
    match theme {
        Theme::Dark => WINDOW_DARK,
        _ => WINDOW_LIGHT,
    }
}

/// Before the first show, and again when the system changes its theme.
pub(crate) fn apply_window_background(app: &AppHandle, theme: Option<Theme>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let result = theme
        .map_or_else(|| window.theme(), Ok)
        .and_then(|theme| window.set_background_color(Some(window_background(theme))));
    if let Err(err) = result {
        log::warn!("could not set the window background: {err}");
    }
}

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
    // Tauri 2.13 exposes windows 0.62's HWND. Pass the same native handle
    // to the newer bindings without mixing their wrapper types.
    let hwnd =
        windows::Win32::Foundation::HWND(window.hwnd().map_err(crate::errors::error_message)?.0);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_background_follows_the_theme() {
        assert_eq!(window_background(Theme::Light), WINDOW_LIGHT);
        assert_eq!(window_background(Theme::Dark), WINDOW_DARK);
        assert_ne!(WINDOW_LIGHT, WINDOW_DARK);
    }
}
