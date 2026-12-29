use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

use tauri_specta::Event;

use crate::errors::error_message;
use crate::events::{TrayRecentOpened, UpdateCheckRequested};
use crate::main_window::restore_main_window;
use crate::tray_menu::{
    action, capture_item_id, menu_label, recent_item_id, TrayAction, TrayRecent, CAPTURE_ITEMS,
    NO_RECENTS, RECENT_LIMIT,
};

// Stable id so a re-run of setup can't leave two icons behind.
const TRAY_ID: &str = "main-tray";

// Whether the tray icon actually came up. The close-to-tray path consults this
// before hiding the window, so a failed tray can never strand the only window
// with no way to bring it back.
static TRAY_AVAILABLE: AtomicBool = AtomicBool::new(false);

// Both systems fade a menu out after the click, and a capture of the whole
// screen would show what is left of it. The capture itself waits as well, but
// only as long as a window needs to disappear.
const MENU_FADE: Duration = Duration::from_millis(500);

// The Recent submenu, to be refilled when the list in the window changes.
struct RecentSubmenu(Mutex<Submenu<tauri::Wry>>);

// Build the always-present system tray icon. It's the only way back to the main
// window once "close to tray" hides it, so it exists on every launch regardless
// of the setting. Left-click restores the window; right-click opens a Show/Quit
// menu. Best-effort: a tray failure must not abort app startup — it just leaves
// `tray_available()` false so close-to-tray falls back to a normal close.
pub(crate) fn build(app: &AppHandle) {
    match try_build(app) {
        Ok(()) => TRAY_AVAILABLE.store(true, Ordering::Relaxed),
        Err(err) => log::error!("could not create system tray: {err}"),
    }
}

// True only once a tray icon has been successfully built.
pub(crate) fn tray_available() -> bool {
    TRAY_AVAILABLE.load(Ordering::Relaxed)
}

fn try_build(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // No icon means an invisible tray — treat that as a build failure rather
    // than shipping an unclickable icon the user can't find.
    //
    // macOS menu bar: use a dedicated monochrome silhouette rendered as a
    // template image (see `icon_templated` below). The full-colour app icon
    // can't be a template — its opaque rounded-square background fills the whole
    // alpha mask, so macOS would draw it as a solid white box. The template asset
    // is just the capture-frame + plus on transparency, so only that shape shows.
    // Windows has no template concept and a dark taskbar tray, so it keeps the
    // colourful app icon where it reads well.
    #[cfg(target_os = "macos")]
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-macos.png"))?;
    #[cfg(not(target_os = "macos"))]
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or("no default window icon available for the tray")?;

    let captures = CAPTURE_ITEMS
        .iter()
        .map(|(mode, label)| {
            MenuItem::with_id(app, capture_item_id(mode), label, true, None::<&str>)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let recents = Submenu::new(app, "Recent Captures", true)?;
    fill_recents(app, &recents, &[])?;
    let show = MenuItem::with_id(app, "show", "Show ScreenPick", true, None::<&str>)?;
    let check_updates = MenuItem::with_id(
        app,
        "check-updates",
        "Check for Updates...",
        true,
        None::<&str>,
    )?;
    let separator = || PredefinedMenuItem::separator(app);
    let quit = MenuItem::with_id(app, "quit", "Quit ScreenPick", true, None::<&str>)?;
    let menu = Menu::new(app)?;
    for capture in &captures {
        menu.append(capture)?;
    }
    menu.append_items(&[
        &recents,
        &separator()?,
        &show,
        &check_updates,
        &separator()?,
        &quit,
    ])?;
    app.manage(RecentSubmenu(Mutex::new(recents)));

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("ScreenPick")
        // On the macOS menu bar, render as a template image so the icon adapts to
        // light/dark and matches native menu-bar items. Same as `icon` elsewhere.
        .icon_templated(icon)
        .menu(&menu)
        // Left-click restores the window; the menu is reserved for right-click.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match action(event.id.as_ref()) {
            Some(TrayAction::Capture(mode)) => capture_after_menu(app, mode),
            Some(TrayAction::OpenRecent(key)) => {
                restore_main_window(app);
                if let Err(err) = TrayRecentOpened(key.to_string()).emit(app) {
                    log::warn!("failed to emit the recent capture to open: {err}");
                }
            }
            Some(TrayAction::Show) => restore_main_window(app),
            Some(TrayAction::CheckUpdates) => {
                // Show the window first: the check reports itself through the
                // in-app banner, so running it against a hidden window would
                // look like the menu item did nothing.
                restore_main_window(app);
                if let Err(err) = UpdateCheckRequested.emit(app) {
                    log::warn!("failed to emit update check request: {err}");
                }
            }
            Some(TrayAction::Quit) => app.exit(0),
            None => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                restore_main_window(tray.app_handle());
            }
        });

    builder.build(app)?;
    Ok(())
}

fn capture_after_menu(app: &AppHandle, mode: &str) {
    let app = app.clone();
    let request = crate::RequestedCapture {
        mode: mode.to_string(),
        from_tray: true,
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(MENU_FADE).await;
        crate::request_capture(&app, request);
    });
}

fn fill_recents(
    app: &AppHandle,
    submenu: &Submenu<tauri::Wry>,
    entries: &[TrayRecent],
) -> tauri::Result<()> {
    while submenu.remove_at(0)?.is_some() {}
    if entries.is_empty() {
        let none = MenuItem::with_id(app, "no-recents", NO_RECENTS, false, None::<&str>)?;
        return submenu.append(&none);
    }
    for entry in entries.iter().take(RECENT_LIMIT) {
        submenu.append(&MenuItem::with_id(
            app,
            recent_item_id(&entry.key),
            menu_label(&entry.label),
            true,
            None::<&str>,
        )?)?;
    }
    Ok(())
}

// The page owns the Recent list and sends it here whenever it changes, newest
// first. Without a tray there is nothing to fill.
#[tauri::command]
#[specta::specta]
pub(crate) fn set_tray_recents(app: AppHandle, entries: Vec<TrayRecent>) -> Result<(), String> {
    let Some(state) = app.try_state::<RecentSubmenu>() else {
        return Ok(());
    };
    let submenu = state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    fill_recents(&app, &submenu, &entries).map_err(error_message)
}

// Quit the whole app from the frontend. Needed because, with "close to tray"
// on, the window's close button only hides — this is the in-app way out.
#[tauri::command]
#[specta::specta]
pub(crate) fn quit_app(app: AppHandle) {
    app.exit(0);
}
