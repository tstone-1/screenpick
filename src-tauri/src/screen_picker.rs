use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use tauri::{
    webview::PageLoadEvent, window::Color, AppHandle, Manager, PhysicalPosition, PhysicalSize,
    Theme, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

use crate::capture::{
    bring_to_front_on_hotkey_capture, capture_monitor_by_id, list_capturable_monitors,
    pointer_for_capture, CapturableMonitor, CaptureResult,
};
use crate::capture_delay::badge_rect;
use crate::errors::error_message;
use crate::main_window::{restore_main_window, set_background_window_visible, window_background};
use crate::monitor_pairing::{pair_monitor_targets, CapMonitorInfo, TauriMonInfo};
use crate::picker_session::{
    emit_capture_cancelled, emit_capture_outcome, end_then_teardown, finish_capture,
    finish_sequence, hide_before_capture, place_overlay, run_capture_off_ui_thread, PickerSession,
};

const SCREEN_PICKER: &str = "screen-picker";
const SCREEN_OVERLAY_PREFIX: &str = "screen-overlay-";
// Carries the prefix so that the overlay capability and `close_screen_overlays`
// cover the badge as well.
const COUNTDOWN_BADGE: &str = "screen-overlay-countdown";

#[derive(Default)]
pub(crate) struct ScreenPickerSession(PickerSession);

impl ScreenPickerSession {
    // Explicit accessor instead of Deref: a call site always says which
    // session methods it's using, rather than relying on inherited methods
    // resolving invisibly through pseudo-inheritance.
    fn session(&self) -> &PickerSession {
        &self.0
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn start_screen_selection(app: AppHandle, id: u32) -> Result<(), String> {
    let pointer = pointer_for_capture(&app);
    app.state::<ScreenPickerSession>()
        .session()
        .close_existing(&app, SCREEN_PICKER);
    close_screen_overlays(&app);

    let monitors = list_capturable_monitors()?;
    if monitors.is_empty() {
        return Err("No displays available for capture.".to_string());
    }

    if monitors.len() == 1 {
        // Button/in-app path: the user is looking at ScreenPick, so put the
        // window back exactly as the multi-display picker does at finish time.
        return capture_monitor_now(&app, id, monitors[0].id, MainWindowRestore::Always).await;
    }

    // Enumerate displays before hiding the main window or recording a session.
    // If this fails we must not leave the main window hidden behind a phantom
    // session with an error the user can no longer see (it is delivered to the
    // now-hidden main window).
    let mut tauri_monitors = app.available_monitors().map_err(error_message)?;
    if tauri_monitors.is_empty() {
        return Err("No displays available for capture.".to_string());
    }
    tauri_monitors.sort_by(|a, b| {
        a.position()
            .y
            .cmp(&b.position().y)
            .then(a.position().x.cmp(&b.position().x))
    });

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }

    let overlay_targets =
        screen_overlay_targets(&monitors, &tauri_monitors).inspect_err(|_err| {
            restore_main_window(&app);
        })?;

    let session_state = app.state::<ScreenPickerSession>();
    session_state.session().set_pointer(pointer);
    session_state.session().record(id);

    for (index, (monitor_id, position, size)) in overlay_targets.into_iter().enumerate() {
        tauri::async_runtime::spawn(create_screen_overlay_window(
            app.clone(),
            id,
            index,
            monitor_id,
            position,
            size,
        ));
    }
    tauri::async_runtime::spawn(create_screen_picker_window(app.clone(), id));

    Ok(())
}

/// Capture the display under the mouse cursor immediately, with no picker UI.
///
/// This is what the plain Screen hotkey does: because nothing is shown and no
/// focus is taken, a context menu (or other transient UI) open at the moment
/// the hotkey fires stays open and is captured — the original reason the
/// always-show-picker behaviour was a problem. The picker is still reachable on
/// its own hotkey (the `screen-pick` mode) and from the in-app Screen button.
#[tauri::command]
#[specta::specta]
pub(crate) async fn capture_screen_under_cursor(app: AppHandle, id: u32) -> Result<(), String> {
    app.state::<ScreenPickerSession>()
        .session()
        .close_existing(&app, SCREEN_PICKER);
    close_screen_overlays(&app);

    let target = monitor_to_capture(&app, &list_capturable_monitors()?)?;
    capture_monitor_now(&app, id, target, MainWindowRestore::HotkeyGated).await
}

/// The display under the cursor; the primary (then first) display if the cursor
/// can't be resolved to a known monitor.
fn monitor_to_capture(app: &AppHandle, monitors: &[CapturableMonitor]) -> Result<u32, String> {
    monitor_id_under_cursor(app, monitors)
        .or_else(|| monitors.iter().find(|m| m.primary).map(|m| m.id))
        .or_else(|| monitors.first().map(|m| m.id))
        .ok_or_else(|| "No displays available for capture.".to_string())
}

/// Whether an immediate (picker-less) capture puts the main window back.
///
/// The two callers of `capture_monitor_now` differ in who asked: the in-app
/// button ran with ScreenPick in front of the user, while the hotkey may well
/// have fired with ScreenPick living in the tray. Only the second one is a
/// "hotkey capture" in the sense the setting means.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum MainWindowRestore {
    /// Always restore — the in-app button's single-display fast path.
    Always,
    /// Restore only if `bring_to_front_on_hotkey_capture` says so, matching
    /// `capture_active_window`; the window hotkey and the screen hotkey have to
    /// answer the same setting the same way.
    HotkeyGated,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum WindowBeforeCapture {
    HiddenOrMinimized,
    Focused,
    Background,
}

impl WindowBeforeCapture {
    fn observe(window: &tauri::WebviewWindow) -> Result<Self, String> {
        if !window.is_visible().map_err(error_message)?
            || window.is_minimized().map_err(error_message)?
        {
            return Ok(Self::HiddenOrMinimized);
        }
        if window.is_focused().map_err(error_message)? {
            Ok(Self::Focused)
        } else {
            Ok(Self::Background)
        }
    }

    fn should_activate(self, policy: MainWindowRestore, bring_to_front: bool) -> bool {
        policy == MainWindowRestore::Always || bring_to_front || self == Self::Focused
    }
}

/// The main window around an immediate capture: out of the picture, and back
/// the way it was found.
struct MainWindowAside {
    window: Option<tauri::WebviewWindow>,
    before: WindowBeforeCapture,
}

impl MainWindowAside {
    fn observe(app: &AppHandle) -> Result<Self, String> {
        let window = app.get_webview_window("main");
        let before = window
            .as_ref()
            .map(WindowBeforeCapture::observe)
            .transpose()?
            .unwrap_or(WindowBeforeCapture::HiddenOrMinimized);
        Ok(Self { window, before })
    }

    fn hide(&self) {
        let Some(window) = &self.window else { return };
        match self.before {
            WindowBeforeCapture::Background => {
                if let Err(err) = set_background_window_visible(window, false) {
                    log::warn!("failed to hide background main window: {err}");
                }
            }
            WindowBeforeCapture::Focused => hide_before_capture(window, "main window", 0),
            WindowBeforeCapture::HiddenOrMinimized => {}
        }
    }

    fn restore(&self, app: &AppHandle, policy: MainWindowRestore, bring_to_front: bool) {
        if self.before == WindowBeforeCapture::Background {
            if let Some(window) = &self.window {
                if let Err(err) = set_background_window_visible(window, true) {
                    log::warn!("failed to restore background main window: {err}");
                }
            }
        }
        if self.before.should_activate(policy, bring_to_front) {
            restore_main_window(app);
        }
    }
}

// Deliberately a longer settle than the picker's PICKER_HIDE_DELAY_MS: an
// immediate capture hides the OPAQUE main editor window (not a translucent
// overlay), and it lands in the full-screen shot if it's still compositing, so
// give it a touch more time to disappear.
const MAIN_WINDOW_SETTLE: Duration = Duration::from_millis(180);

/// Resolve the xcap monitor id of the display containing the mouse cursor.
///
#[cfg(not(target_os = "macos"))]
/// The cursor position and the Tauri monitor bounds are in the same winit
/// physical coordinate space, so the hit-test happens there; the matching Tauri
/// monitor is mapped back to its xcap id through the existing pairing logic
/// (which already handles duplicate names / hot-plug). Returns `None` if the
/// cursor can't be read, the displays can't be paired, or the cursor sits
/// outside every known display — callers fall back to the primary display.
fn monitor_id_under_cursor(app: &AppHandle, monitors: &[CapturableMonitor]) -> Option<u32> {
    let cursor = app.cursor_position().ok()?;
    let tauri_monitors = app.available_monitors().ok()?;
    let targets = screen_overlay_targets(monitors, &tauri_monitors).ok()?;
    // Flatten the tauri-typed targets to plain numbers so the hit-test lives in
    // the pure (and Windows-unit-testable) monitor_pairing module.
    let displays: Vec<(u32, i32, i32, u32, u32)> = targets
        .iter()
        .map(|(id, pos, size)| (*id, pos.x, pos.y, size.width, size.height))
        .collect();
    crate::monitor_pairing::monitor_at_point((cursor.x, cursor.y), &displays)
}

// On macOS tao scales the cursor by the primary display's scale and each
// monitor rectangle by that monitor's scale. Core Graphics and xcap both
// supply global logical display points, including on mixed-scale desktops.
#[cfg(target_os = "macos")]
fn monitor_id_under_cursor(_app: &AppHandle, monitors: &[CapturableMonitor]) -> Option<u32> {
    use objc2_core_graphics::CGEvent;
    let event = CGEvent::new(None)?;
    let cursor = CGEvent::location(Some(&event));
    monitor_in_display_points((cursor.x, cursor.y), monitors)
}

#[cfg(target_os = "macos")]
fn monitor_in_display_points(cursor: (f64, f64), monitors: &[CapturableMonitor]) -> Option<u32> {
    let displays = monitors
        .iter()
        .map(|m| (m.id, m.x, m.y, m.width, m.height))
        .collect::<Vec<_>>();
    crate::monitor_pairing::monitor_at_point(cursor, &displays)
}

/// Capture a single display immediately, with no picker UI: record a session
/// (so a re-entrant hotkey press during the hide delay can't double-fire a
/// `CaptureCompleted`), hide the main window so ScreenPick isn't in the shot,
/// capture, then emit the outcome. Shared by the single-display fast path and
/// the capture-under-cursor hotkey.
async fn capture_monitor_now(
    app: &AppHandle,
    id: u32,
    monitor_id: u32,
    restore: MainWindowRestore,
) -> Result<(), String> {
    let main_window = MainWindowAside::observe(app)?;
    app.state::<ScreenPickerSession>().session().record(id);

    let app = app.clone();
    // Off the UI thread: the settle sleep below would otherwise block the very
    // thread that has to apply the hide. See run_capture_off_ui_thread.
    run_capture_off_ui_thread(move || {
        // The same order as a picker's finish: the session is ended before the
        // capture, so a capture that was superseded during the settle writes no
        // file. The teardown is the non-restoring one, and the restore is
        // decided separately below: this path is the one that has a say in
        // whether the main window comes back, so it must not delegate that to
        // PickerSession::end. Guarded by still_active so a superseded capture
        // can't yank focus for a session it no longer owns.
        let (still_active, result) = finish_sequence(
            Some(id),
            "Screen capture was already cancelled.",
            || {
                main_window.hide();
                std::thread::sleep(MAIN_WINDOW_SETTLE);
            },
            |expected_id| finish_screen_session(&app, expected_id),
            || {
                let pointer = pointer_for_capture(&app);
                capture_monitor_by_id(&app, monitor_id, pointer.as_ref())
            },
        )
        .unwrap_or_else(|| {
            (
                false,
                Err("Screen capture was already cancelled.".to_string()),
            )
        });
        let still_active =
            still_active && app.state::<ScreenPickerSession>().session().is_latest(id);
        if still_active {
            main_window.restore(&app, restore, bring_to_front_on_hotkey_capture(&app));
        }

        emit_capture_outcome(&app, still_active.then_some(id), result).map(|_| ())
    })
    .await
}

const DELAYED_CAPTURE_CANCELLED: &str = "Delayed capture cancelled.";
// How often the countdown looks at the session, the clock and the cursor.
const COUNTDOWN_POLL: Duration = Duration::from_millis(100);
// The countdown starts when the badge can show it, but not later than this.
const BADGE_LOAD_LIMIT: Duration = Duration::from_secs(3);

// Capture the display under the cursor after a countdown, so that a menu or a
// tooltip can be opened first. ScreenPick's own window is out of the way during
// the whole wait, and the badge never takes the focus: either would close what
// the user is setting up.
//
// This function owns the end of the session. `cancel_delayed_capture` and a
// closed badge only release it; the main window comes back and the terminal
// event goes out here, whichever way the countdown ended.
#[tauri::command]
#[specta::specta]
pub(crate) async fn start_delayed_screen_capture(
    app: AppHandle,
    id: u32,
    from_shortcut: bool,
) -> Result<(), String> {
    app.state::<ScreenPickerSession>()
        .session()
        .close_existing(&app, SCREEN_PICKER);
    close_screen_overlays(&app);

    let displays = list_capturable_monitors()?;
    monitor_to_capture(&app, &displays)?;
    let seconds = app
        .state::<crate::settings::SettingsState>()
        .get()
        .capture_delay_seconds;
    let restore = if from_shortcut {
        MainWindowRestore::HotkeyGated
    } else {
        MainWindowRestore::Always
    };

    let main_window = MainWindowAside::observe(&app)?;
    app.state::<ScreenPickerSession>().session().record(id);
    main_window.hide();

    let badge_loaded = Arc::new(AtomicBool::new(false));
    let badge = match build_countdown_badge(&app, id, seconds, badge_loaded.clone()) {
        Ok(badge) => badge,
        Err(err) => {
            // Without the badge there would be no sign of the countdown and
            // nothing to cancel it with.
            finish_screen_session(&app, Some(id));
            main_window.restore(&app, restore, false);
            return Err(err);
        }
    };
    let counted_down =
        wait_for_countdown(&app, id, seconds, &displays, &badge, &badge_loaded).await;

    run_capture_off_ui_thread(move || {
        let mut main_window = main_window;
        let outcome = counted_down
            .then(|| {
                finish_sequence(
                    Some(id),
                    DELAYED_CAPTURE_CANCELLED,
                    || {
                        // The same call that showed it: tao never learned that
                        // the badge is visible, so its own hide does nothing.
                        if let Err(err) = set_background_window_visible(&badge, false) {
                            log::warn!("failed to hide the countdown before capture: {err}");
                        }
                        // Opened again from the tray during the countdown.
                        if let Ok(now) = MainWindowAside::observe(&app) {
                            if now.before != WindowBeforeCapture::HiddenOrMinimized {
                                now.hide();
                                main_window = now;
                            }
                        }
                        std::thread::sleep(MAIN_WINDOW_SETTLE);
                    },
                    |expected_id| finish_screen_session(&app, expected_id),
                    || {
                        let target = monitor_to_capture(&app, &list_capturable_monitors()?)?;
                        let pointer = pointer_for_capture(&app);
                        capture_monitor_by_id(&app, target, pointer.as_ref())
                    },
                )
            })
            .flatten();
        let (captured, result) =
            outcome.unwrap_or_else(|| (false, Err(DELAYED_CAPTURE_CANCELLED.to_string())));
        // A newer request owns the main window and the events from here on.
        if !app.state::<ScreenPickerSession>().session().is_latest(id) {
            return Ok(());
        }
        let bring_to_front = captured && bring_to_front_on_hotkey_capture(&app);
        main_window.restore(&app, restore, bring_to_front);
        emit_capture_outcome(&app, Some(id), result).map(|_| ())
    })
    .await
}

// End the countdown, if there is one. `start_delayed_screen_capture` notices and
// does the rest.
#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_delayed_capture(app: AppHandle) -> Result<(), String> {
    let current = app.state::<ScreenPickerSession>().session().current();
    if current.is_some() {
        finish_screen_session(&app, current);
    }
    Ok(())
}

/// Wait until the picture is due. `false` when the session ended before that.
async fn wait_for_countdown(
    app: &AppHandle,
    id: u32,
    seconds: u32,
    displays: &[CapturableMonitor],
    badge: &tauri::WebviewWindow,
    badge_loaded: &AtomicBool,
) -> bool {
    let requested = Instant::now();
    let mut due = None;
    // The display the badge was put on, and how often.
    let mut placed = (None, 0);
    loop {
        if !app.state::<ScreenPickerSession>().session().is_current(id) {
            return false;
        }
        let loaded = badge_loaded.load(Ordering::SeqCst);
        // The display that will be captured is the one that shows the badge.
        let display = monitor_to_capture(app, displays).ok();
        if placed.0 != display {
            placed = (display, 0);
        }
        // Twice: a change of scale between two displays resizes the window
        // after it has moved.
        if placed.1 < 2 {
            place_countdown_badge(app, badge, displays, display);
            placed.1 += 1;
        }
        if due.is_none() && (loaded || requested.elapsed() >= BADGE_LOAD_LIMIT) {
            if loaded {
                if let Err(err) = set_background_window_visible(badge, true) {
                    log::warn!("failed to show the countdown: {err}");
                }
            } else {
                log::warn!("the countdown page did not load; capturing without it");
            }
            due = Some(Instant::now() + Duration::from_secs(u64::from(seconds)));
        }
        if due.is_some_and(|due| Instant::now() >= due) {
            return true;
        }
        tokio::time::sleep(COUNTDOWN_POLL).await;
    }
}

fn build_countdown_badge(
    app: &AppHandle,
    id: u32,
    seconds: u32,
    loaded: Arc<AtomicBool>,
) -> Result<tauri::WebviewWindow, String> {
    let badge = WebviewWindowBuilder::new(
        app,
        COUNTDOWN_BADGE,
        WebviewUrl::App(format!("/countdown?seconds={seconds}").into()),
    )
    .title("ScreenPick Countdown")
    .inner_size(1.0, 1.0)
    .decorations(false)
    .shadow(false)
    .transparent(true)
    .background_color(Color(0, 0, 0, 0))
    .resizable(false)
    .always_on_top(true)
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    // One click cancels, also while another program is in front.
    .accept_first_mouse(true)
    .focused(false)
    .focusable(false)
    .visible(false)
    .on_page_load(move |_, payload| {
        if matches!(payload.event(), PageLoadEvent::Finished) {
            loaded.store(true, Ordering::SeqCst);
        }
    })
    .build()
    .map_err(error_message)?;

    let app_for_handler = app.clone();
    badge.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            finish_screen_session(&app_for_handler, Some(id));
        }
    });
    Ok(badge)
}

#[cfg(not(target_os = "macos"))]
fn place_countdown_badge(
    app: &AppHandle,
    badge: &tauri::WebviewWindow,
    displays: &[CapturableMonitor],
    display: Option<u32>,
) {
    let Ok(monitors) = app.available_monitors() else {
        return;
    };
    let Ok(targets) = screen_overlay_targets(displays, &monitors) else {
        return;
    };
    let Some((_, origin, size)) = targets.into_iter().find(|(id, ..)| Some(*id) == display) else {
        return;
    };
    let scale = monitors
        .iter()
        .find(|monitor| *monitor.position() == origin)
        .map_or(1.0, |monitor| monitor.scale_factor());
    let ((x, y), (width, height)) = badge_rect((origin.x, origin.y, size.width), scale);
    place_overlay(
        badge,
        PhysicalPosition { x, y },
        PhysicalSize { width, height },
    );
}

// In display points, as xcap reports them: a physical position is converted with
// the scale of the display the window is still on, which is the wrong one when
// it moves to a display of another scale.
#[cfg(target_os = "macos")]
fn place_countdown_badge(
    _app: &AppHandle,
    badge: &tauri::WebviewWindow,
    displays: &[CapturableMonitor],
    display: Option<u32>,
) {
    let Some(monitor) = displays.iter().find(|monitor| Some(monitor.id) == display) else {
        return;
    };
    let ((x, y), (width, height)) = badge_rect((monitor.x, monitor.y, monitor.width), 1.0);
    let _ = badge.set_size(tauri::LogicalSize::new(width, height));
    let _ = badge.set_position(tauri::LogicalPosition::new(x, y));
}

/// `(monitor id, overlay position, overlay size)` for one screen-picker overlay window.
type ScreenOverlayTarget = (u32, PhysicalPosition<i32>, PhysicalSize<u32>);

/// Converts the real monitor types into light-weight descriptors, pairs
/// them, and returns (monitor_id, position, size) tuples for overlay windows.
fn screen_overlay_targets(
    monitors: &[CapturableMonitor],
    tauri_monitors: &[tauri::Monitor],
) -> Result<Vec<ScreenOverlayTarget>, String> {
    let caps: Vec<CapMonitorInfo> = monitors
        .iter()
        .map(|m| CapMonitorInfo {
            id: m.id,
            name: m.name.clone(),
            x: m.x,
            y: m.y,
        })
        .collect();

    let tauris: Vec<TauriMonInfo> = tauri_monitors
        .iter()
        .map(|t| TauriMonInfo {
            name: t.name().cloned(),
            x: t.position().x,
            y: t.position().y,
            width: t.size().width,
            height: t.size().height,
        })
        .collect();

    pair_monitor_targets(&caps, &tauris).map(|targets| {
        targets
            .into_iter()
            .map(|(id, (x, y), (w, h))| {
                (
                    id,
                    PhysicalPosition { x, y },
                    PhysicalSize {
                        width: w,
                        height: h,
                    },
                )
            })
            .collect()
    })
}

async fn create_screen_picker_window(app: AppHandle, id: u32) {
    let app_for_load = app.clone();
    // Like the main window, whose theme it shares.
    let theme = app
        .get_webview_window("main")
        .and_then(|window| window.theme().ok())
        .unwrap_or(Theme::Light);
    let picker = match WebviewWindowBuilder::new(
        &app,
        SCREEN_PICKER,
        WebviewUrl::App(format!("/{SCREEN_PICKER}").into()),
    )
    .title("ScreenPick Display")
    .background_color(window_background(theme))
    .inner_size(560.0, 600.0)
    .resizable(true)
    .always_on_top(true)
    .focused(false)
    .visible(false)
    .on_page_load(move |window, payload| {
        if matches!(payload.event(), PageLoadEvent::Finished) {
            if !app_for_load
                .state::<ScreenPickerSession>()
                .session()
                .is_current(id)
            {
                let _ = window.close();
                return;
            }
            let _ = window.show();
            let _ = window.set_focus();
        }
    })
    .build()
    {
        Ok(window) => window,
        Err(err) => {
            let message = error_message(err);
            if end_screen_session(&app, Some(id)) {
                emit_capture_cancelled(&app, id, message);
                retry_close_screen_overlays(app.clone());
            }
            return;
        }
    };

    let app_for_handler = app.clone();
    picker.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) && end_screen_session(&app_for_handler, Some(id))
        {
            emit_capture_cancelled(&app_for_handler, id, "Screen capture cancelled.");
        }
    });
}

async fn create_screen_overlay_window(
    app: AppHandle,
    id: u32,
    index: usize,
    monitor_id: u32,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) {
    // Label by enumeration index, not monitor id: xcap ids are not guaranteed
    // unique across hot-plug / duplicate hardware (the whole reason
    // monitor_pairing exists), and a duplicate label would fail the second
    // overlay build and tear down the entire picker session. The monitor id
    // still travels as the query param so finish_screen_selection targets the
    // right display.
    let label = format!("{SCREEN_OVERLAY_PREFIX}{index}");
    let app_for_load = app.clone();
    let overlay = match WebviewWindowBuilder::new(
        &app,
        label.clone(),
        WebviewUrl::App(format!("/screen-overlay?monitorId={monitor_id}").into()),
    )
    .title("ScreenPick Display Overlay")
    .inner_size(1.0, 1.0)
    .decorations(false)
    .transparent(true)
    .background_color(Color(0, 0, 0, 0))
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .on_page_load(move |window, payload| {
        if matches!(payload.event(), PageLoadEvent::Finished) {
            if !app_for_load
                .state::<ScreenPickerSession>()
                .session()
                .is_current(id)
            {
                let _ = window.close();
                return;
            }
            let _ = window.show();
            let _ = window.set_focus();
        }
    })
    .build()
    {
        Ok(window) => window,
        Err(err) => {
            let message = error_message(err);
            if end_screen_session(&app, Some(id)) {
                emit_capture_cancelled(&app, id, message);
                retry_close_screen_overlays(app.clone());
            }
            return;
        }
    };
    place_overlay(&overlay, position, size);

    let app_for_handler = app.clone();
    overlay.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) && end_screen_session(&app_for_handler, Some(id))
        {
            emit_capture_cancelled(&app_for_handler, id, "Screen capture cancelled.");
        }
    });
}

#[tauri::command]
#[specta::specta]
pub(crate) fn list_screens_for_selection() -> Result<Vec<CapturableMonitor>, String> {
    list_capturable_monitors()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn finish_screen_selection(
    app: AppHandle,
    monitor_id: u32,
) -> Result<CaptureResult, String> {
    // Snapshot the session id BEFORE the hide-and-capture window so a re-entry
    // doesn't cause us to emit a CaptureCompleted on someone else's session.
    // finish_capture owns the hide/settle/end/restore/emit sequence; screen is
    // the one picker that also hides per-display overlays in the hide step.
    let session_id = app.state::<ScreenPickerSession>().session().current();
    let pointer = app.state::<ScreenPickerSession>().session().pointer();
    // async + run_capture_off_ui_thread so the overlays' hide is applied before
    // the shot instead of being blocked behind our own settle sleep.
    run_capture_off_ui_thread(move || {
        finish_capture(
            &app,
            session_id,
            "Screen capture was already cancelled.",
            |app| {
                if let Some(window) = app.get_webview_window(SCREEN_PICKER) {
                    hide_before_capture(&window, "screen picker", 0);
                }
                hide_screen_overlays(app);
            },
            finish_screen_session,
            move |app| capture_monitor_by_id(app, monitor_id, pointer.as_ref()),
        )
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_screen_selection(app: AppHandle) -> Result<(), String> {
    let Some(id) = app.state::<ScreenPickerSession>().session().current() else {
        return Ok(());
    };
    if end_screen_session(&app, Some(id)) {
        emit_capture_cancelled(&app, id, "Screen capture cancelled.");
    }
    Ok(())
}

// Both end the session BEFORE closing the per-display overlays, and close them
// only when this call ended it: each overlay's Destroyed handler calls
// `end_screen_session` itself. See `end_then_teardown` for what the other
// order costs.
fn end_screen_session(app: &AppHandle, expected_id: Option<u32>) -> bool {
    end_then_teardown(
        || {
            app.state::<ScreenPickerSession>()
                .session()
                .end(app, SCREEN_PICKER, expected_id)
        },
        || close_screen_overlays(app),
    )
}

fn finish_screen_session(app: &AppHandle, expected_id: Option<u32>) -> bool {
    end_then_teardown(
        || {
            app.state::<ScreenPickerSession>()
                .session()
                .end_without_restore(app, SCREEN_PICKER, expected_id)
        },
        || close_screen_overlays(app),
    )
}

fn hide_screen_overlays(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(SCREEN_OVERLAY_PREFIX) {
            // Load-bearing: this hide must land before the screenshot or the
            // overlay tint/border bleeds into the capture. Log rather than
            // swallow so that failure is diagnosable.
            if let Err(err) = window.hide() {
                log::warn!("failed to hide {label} before capture: {err}");
            }
        }
    }
}

fn close_screen_overlays(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if label.starts_with(SCREEN_OVERLAY_PREFIX) {
            let _ = window.close();
        }
    }
}

fn retry_close_screen_overlays(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // tokio::time::sleep, not std::thread::sleep: this runs on a tokio
        // worker thread (tauri::async_runtime::spawn), and blocking that
        // thread for 75ms would starve any other task scheduled onto it.
        tokio::time::sleep(std::time::Duration::from_millis(75)).await;
        close_screen_overlays(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::{MainWindowRestore, WindowBeforeCapture};

    #[cfg(target_os = "macos")]
    #[test]
    fn cursor_uses_display_points_on_mixed_scale_monitors() {
        let monitor = |id, x, width, scale_factor| super::CapturableMonitor {
            id,
            x,
            y: 0,
            width,
            height: 900,
            scale_factor,
            name: String::new(),
            friendly_name: String::new(),
            primary: id == 1,
        };
        let monitors = [
            monitor(1, 0, 1440, 2.0),
            monitor(2, 1440, 1920, 1.0),
            monitor(3, -1200, 1200, 1.0),
        ];
        assert_eq!(
            super::monitor_in_display_points((2600.0, 300.0), &monitors),
            Some(2)
        );
        assert_eq!(
            super::monitor_in_display_points((-1100.0, 100.0), &monitors),
            Some(3)
        );
    }

    #[test]
    fn hotkey_activates_only_on_request_or_when_originally_focused() {
        use WindowBeforeCapture::*;
        for state in [Focused, Background, HiddenOrMinimized] {
            assert!(state.should_activate(MainWindowRestore::Always, false));
            assert!(state.should_activate(MainWindowRestore::HotkeyGated, true));
        }
        assert!(Focused.should_activate(MainWindowRestore::HotkeyGated, false));
        assert!(!Background.should_activate(MainWindowRestore::HotkeyGated, false));
        assert!(!HiddenOrMinimized.should_activate(MainWindowRestore::HotkeyGated, false));
    }
}
