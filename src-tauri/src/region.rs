use std::{
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{
    webview::PageLoadEvent, AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
use xcap::Monitor;

use crate::capture::{
    capture_region_image, ensure_screen_capture_access, pointer_for_capture, primary_monitor,
    CaptureResult,
};
use crate::cursor::CursorSnapshot;
use crate::errors::error_message;
use crate::loupe::{LoupePixels, LoupeSnapshot, SnapshotSlot};
use crate::picker_session::{
    emit_capture_cancelled, finish_capture, finish_picker, hide_before_capture, place_overlay,
    run_capture_off_ui_thread, PickerSession,
};
use crate::qr_scan::{emit_qr_scan_outcome, QrScanResult};

const REGION_WINDOW: &str = "region-selector";

// The main window has to be gone from the screen before the picture for the
// loupe is taken, as before a capture.
const MAIN_WINDOW_SETTLE: Duration = Duration::from_millis(180);
// How long a loaded overlay stays hidden for that picture. After this it is shown
// without a loupe: the selection matters more.
const SNAPSHOT_LIMIT: Duration = Duration::from_millis(600);
const SNAPSHOT_POLL: Duration = Duration::from_millis(10);

/// What a finished region selection is for. The overlay is the same for both
/// and does not know which one it serves; the session records it at start and
/// `finish_region_selection` branches on it.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RegionPurpose {
    /// Save the region as a capture and emit `CaptureCompleted`.
    #[default]
    Capture,
    Scrolling,
    /// Decode QR codes in the region, write no file, emit `QrScanCompleted`.
    QrScan,
}

#[derive(Default)]
pub(crate) struct RegionPickerSession {
    session: PickerSession,
    /// Monitor that was chosen at `start_region_selection` time. The overlay
    /// is sized to this monitor; the capture must read pixels from this same
    /// monitor at finish time even if the display configuration has changed
    /// in between (e.g. a hot-plug changed the "primary" monitor).
    target_monitor_id: Mutex<Option<u32>>,
    purpose: Mutex<RegionPurpose>,
    scrolling: Mutex<Option<u32>>,
    /// The picture the loupe reads. In memory only, and gone with the session.
    snapshot: Mutex<SnapshotSlot<LoupeSnapshot>>,
}

impl RegionPickerSession {
    // Explicit accessor instead of Deref: a call site always says which
    // session methods it's using, rather than relying on inherited methods
    // resolving invisibly through pseudo-inheritance.
    fn session(&self) -> &PickerSession {
        &self.session
    }

    fn snapshot(&self) -> MutexGuard<'_, SnapshotSlot<LoupeSnapshot>> {
        self.snapshot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set_target_monitor(&self, id: Option<u32>) {
        *self
            .target_monitor_id
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = id;
    }

    fn target_monitor(&self) -> Option<u32> {
        *self
            .target_monitor_id
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set_purpose(&self, purpose: RegionPurpose) {
        *self
            .purpose
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = purpose;
    }

    fn purpose(&self) -> RegionPurpose {
        *self
            .purpose
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegionSelection {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale_factor: f64,
}

#[tauri::command]
#[specta::specta]
pub(crate) fn start_region_selection(app: AppHandle, id: u32) -> Result<(), String> {
    begin_region_selection(app, id, RegionPurpose::Capture)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn start_scrolling_region(app: AppHandle, id: u32) -> Result<(), String> {
    if option_env!("VITE_SCROLL_CAPTURE") != Some("1") {
        return Err("Scrolling capture is disabled in this build.".into());
    }
    begin_region_selection(app, id, RegionPurpose::Scrolling)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn stop_scrolling_region(app: AppHandle, id: u32) {
    let state = app.state::<RegionPickerSession>();
    let mut running = state.scrolling.lock().unwrap_or_else(|e| e.into_inner());
    if *running == Some(id) {
        *running = None;
    }
}

/// Open the region overlay for `purpose`. Shared by `start_region_selection`
/// and `start_qr_scan`, so the two cannot differ in how the overlay is placed.
pub(crate) fn begin_region_selection(
    app: AppHandle,
    id: u32,
    purpose: RegionPurpose,
) -> Result<(), String> {
    ensure_screen_capture_access()?;

    // A scan reads the pixels only; a pointer over the code would be in the way.
    let pointer = match purpose {
        RegionPurpose::Capture => pointer_for_capture(&app),
        RegionPurpose::QrScan | RegionPurpose::Scrolling => None,
    };
    app.state::<RegionPickerSession>()
        .session()
        .close_existing(&app, REGION_WINDOW);
    app.state::<RegionPickerSession>().snapshot().clear();

    let primary = primary_monitor()?;
    let monitor_id = primary.id().ok();
    let tauri_primary = app
        .primary_monitor()
        .map_err(error_message)?
        .ok_or_else(|| "No primary display available for capture.".to_string())?;
    let position = *tauri_primary.position();
    let size = *tauri_primary.size();

    let mut settle = Duration::ZERO;
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(true) {
            settle = MAIN_WINDOW_SETTLE;
        }
        let _ = window.hide();
    }

    let session_state = app.state::<RegionPickerSession>();
    session_state.set_target_monitor(monitor_id);
    session_state.set_purpose(purpose);
    session_state.session().set_pointer(pointer);
    session_state.session().record(id);
    match purpose {
        RegionPurpose::Capture | RegionPurpose::Scrolling => {
            session_state.snapshot().expect(id);
            let app = app.clone();
            let reported_scale = tauri_primary.scale_factor();
            tauri::async_runtime::spawn_blocking(move || {
                std::thread::sleep(settle);
                let snapshot = loupe_snapshot(monitor_id, reported_scale)
                    .inspect_err(|err| log::warn!("no picture for the loupe: {err}"))
                    .ok();
                app.state::<RegionPickerSession>()
                    .snapshot()
                    .fill(id, snapshot);
            });
        }
        // A QR code is framed roughly; its overlay opens without the wait.
        RegionPurpose::QrScan => session_state.snapshot().clear(),
    }

    tauri::async_runtime::spawn(create_region_window(app.clone(), id, position, size));

    Ok(())
}

fn loupe_snapshot(monitor_id: Option<u32>, reported_scale: f64) -> Result<LoupeSnapshot, String> {
    let monitor = resolve_target_monitor(monitor_id)?;
    let desktop_size = (
        monitor.width().map_err(error_message)?,
        monitor.height().map_err(error_message)?,
    );
    let image = crate::capture_backend::monitor_image(&monitor)?;
    Ok(LoupeSnapshot {
        image,
        css_to_desktop: region_coordinate_scale_factor(preferred_region_scale(
            &monitor,
            reported_scale,
        )),
        desktop_size,
    })
}

/// Show the loaded overlay once the picture for the loupe is there. The picture
/// must not show the overlay, so one that comes later is not used.
async fn show_after_snapshot(app: AppHandle, id: u32, window: tauri::WebviewWindow) {
    let deadline = Instant::now() + SNAPSHOT_LIMIT;
    while app.state::<RegionPickerSession>().snapshot().is_awaited(id) && Instant::now() < deadline
    {
        tokio::time::sleep(SNAPSHOT_POLL).await;
    }
    let session = app.state::<RegionPickerSession>();
    session.snapshot().stop_waiting(id);
    // Cancelled or replaced meanwhile: its window is being closed.
    if session.session().is_current(id) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// The pixels around a point of the overlay, for its loupe. `None` when there is
// no picture; there will be none later in this selection either.
#[tauri::command]
#[specta::specta]
pub(crate) fn loupe_pixels(app: AppHandle, x: f64, y: f64, radius: u32) -> Option<LoupePixels> {
    let session = app.state::<RegionPickerSession>();
    let id = session.session().current()?;
    let pixels = session.snapshot().get(id)?.around(x, y, radius);
    pixels
}

async fn create_region_window(
    app: AppHandle,
    id: u32,
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
) {
    let app_for_load = app.clone();
    let window = match WebviewWindowBuilder::new(
        &app,
        REGION_WINDOW,
        WebviewUrl::App(format!("/{REGION_WINDOW}").into()),
    )
    .title("ScreenPick Region")
    .inner_size(1.0, 1.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .on_page_load(move |window, payload| {
        if matches!(payload.event(), PageLoadEvent::Finished) {
            tauri::async_runtime::spawn(show_after_snapshot(app_for_load.clone(), id, window));
        }
    })
    .build()
    {
        Ok(window) => window,
        Err(err) => {
            let message = error_message(err);
            if end_region_session(&app, Some(id)) {
                emit_capture_cancelled(&app, id, message);
            }
            return;
        }
    };

    place_overlay(&window, position, size);

    let app_for_handler = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) && end_region_session(&app_for_handler, Some(id))
        {
            emit_capture_cancelled(&app_for_handler, id, "Region capture cancelled.");
        }
    });
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn finish_region_selection(
    app: AppHandle,
    selection: RegionSelection,
) -> Result<(), String> {
    // Snapshot the session id BEFORE the hide-and-capture window so a re-entry
    // (global shortcut firing again, or the user clicking start while the
    // overlay is hiding) can't emit a CaptureCompleted on someone else's
    // session. finish_capture owns the hide/settle/end/restore/emit sequence.
    let session_id = app.state::<RegionPickerSession>().session().current();
    // Teardown clears session state before capture. Own the target across it.
    let target_monitor = app.state::<RegionPickerSession>().target_monitor();
    let purpose = app.state::<RegionPickerSession>().purpose();
    let pointer = app.state::<RegionPickerSession>().session().pointer();
    let hide = |app: &AppHandle| {
        if let Some(window) = app.get_webview_window(REGION_WINDOW) {
            hide_before_capture(&window, "region overlay", 0);
        }
    };
    // async + run_capture_off_ui_thread so the overlay's hide is applied before
    // the shot instead of being blocked behind our own settle sleep. The result
    // travels to the main window as an event; the overlay only needs to know
    // whether the finish failed.
    run_capture_off_ui_thread(move || match purpose {
        RegionPurpose::Capture => finish_capture(
            &app,
            session_id,
            "Region capture was already cancelled.",
            hide,
            finish_region_session,
            |app| capture_region_selection(app, &selection, target_monitor, pointer.as_ref()),
        )
        .map(|_| ()),
        RegionPurpose::Scrolling => finish_capture(
            &app,
            session_id,
            "Scrolling capture was already cancelled.",
            hide,
            finish_region_session,
            |app| {
                let id = session_id.ok_or("Missing scrolling session.")?;
                let state = app.state::<RegionPickerSession>();
                let (monitor, x, y, width, height) = region_pixels(&selection, target_monitor)?;
                ensure_screen_capture_access()?;
                *state.scrolling.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);
                let image = crate::scroll_capture::record(
                    || crate::capture_backend::region_image(&monitor, x, y, width, height),
                    || *state.scrolling.lock().unwrap_or_else(|e| e.into_inner()) != Some(id),
                );
                stop_scrolling_region(app.clone(), id);
                crate::capture::save_region(app, image?, "Scrolling region".into())
            },
        )
        .map(|_| ()),
        RegionPurpose::QrScan => finish_picker(
            &app,
            session_id,
            "QR scan was already cancelled.",
            hide,
            finish_region_session,
            |_| scan_region_selection(&selection, target_monitor),
            emit_qr_scan_outcome,
        )
        .map(|_| ()),
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cancel_region_selection(app: AppHandle) -> Result<(), String> {
    let Some(id) = app.state::<RegionPickerSession>().session().current() else {
        return Ok(());
    };
    if end_region_session(&app, Some(id)) {
        emit_capture_cancelled(&app, id, "Region capture cancelled.");
    }
    Ok(())
}

fn end_region_session(app: &AppHandle, expected_id: Option<u32>) -> bool {
    let session = app.state::<RegionPickerSession>();
    let ended = session.session().end(app, REGION_WINDOW, expected_id);
    if ended {
        session.set_target_monitor(None);
        session.snapshot().clear();
    }
    ended
}

fn finish_region_session(app: &AppHandle, expected_id: Option<u32>) -> bool {
    let session = app.state::<RegionPickerSession>();
    let ended = session
        .session()
        .end_without_restore(app, REGION_WINDOW, expected_id);
    if ended {
        session.set_target_monitor(None);
        session.snapshot().clear();
    }
    ended
}

// Region capture targets the monitor that was recorded at `start_region_selection`
// time. The overlay was sized to that monitor; if the display configuration
// changed (e.g. a hot-plug shifted the "primary" between start and finish),
// re-resolving primary_monitor() at finish time would capture from a different
// display than the one the user dragged on.
fn capture_region_selection(
    app: &AppHandle,
    selection: &RegionSelection,
    target_monitor: Option<u32>,
    pointer: Option<&CursorSnapshot>,
) -> Result<CaptureResult, String> {
    let (monitor, x, y, width, height) = region_pixels(selection, target_monitor)?;
    capture_region_image(app, &monitor, (x, y), (width, height), pointer)
}

// The QR scan reads the same pixels a region capture would save, through the
// same backend (so HDR displays get the same correction), and keeps them in
// memory: a scan leaves no file in the save directory and no Recent entry.
fn scan_region_selection(
    selection: &RegionSelection,
    target_monitor: Option<u32>,
) -> Result<QrScanResult, String> {
    ensure_screen_capture_access()?;
    let (monitor, x, y, width, height) = region_pixels(selection, target_monitor)?;
    let image = crate::capture_backend::region_image(&monitor, x, y, width, height)?;
    Ok(crate::qr_scan::scan_result(
        &xcap::image::DynamicImage::ImageRgba8(image),
    ))
}

/// The selection in the target monitor's physical pixels, clamped to it.
fn region_pixels(
    selection: &RegionSelection,
    target_monitor: Option<u32>,
) -> Result<(Monitor, u32, u32, u32, u32), String> {
    let monitor = resolve_target_monitor(target_monitor)?;
    let monitor_width = monitor.width().map_err(error_message)?;
    let monitor_height = monitor.height().map_err(error_message)?;
    if monitor_width == 0 || monitor_height == 0 {
        return Err("Capture monitor reported zero dimensions.".to_string());
    }
    let scale_factor =
        region_coordinate_scale_factor(preferred_region_scale(&monitor, selection.scale_factor));

    let (x, width) = clipped_axis(selection.x, selection.width, scale_factor, monitor_width)?;
    let (y, height) = clipped_axis(selection.y, selection.height, scale_factor, monitor_height)?;
    Ok((monitor, x, y, width, height))
}

fn clipped_axis(start: f64, length: f64, scale: f64, limit: u32) -> Result<(u32, u32), String> {
    let pixel = |v: f64| (v * scale).round().clamp(0.0, f64::from(limit)) as u32;
    let left = pixel(start);
    let right = pixel(start + length);
    if !start.is_finite()
        || !length.is_finite()
        || !scale.is_finite()
        || scale <= 0.0
        || right <= left
    {
        return Err("Selection is outside the capture monitor.".into());
    }
    Ok((left, right - left))
}

#[test]
fn selection_intersects_both_monitor_edges() {
    assert_eq!(clipped_axis(-50., 150., 1., 200), Ok((0, 100)));
    assert_eq!(clipped_axis(0.5, 9., 1.5, 200), Ok((1, 13)));
    assert_eq!(clipped_axis(90., 30., 2., 200), Ok((180, 20)));
    assert!(clipped_axis(-30., 10., 1., 200).is_err());
    assert!(clipped_axis(200., 10., 1., 200).is_err());
}

/// Look up the monitor that the overlay was sized to at start time. Falls
/// back to the live primary monitor if the session id was lost (cancellation
/// race) or the recorded monitor is no longer enumerable (disconnected mid-
/// selection — the user then gets the next best capture instead of an error).
fn resolve_target_monitor(recorded: Option<u32>) -> Result<Monitor, String> {
    if let Some(target_id) = recorded {
        if let Ok(monitors) = Monitor::all() {
            if let Some(monitor) = monitors
                .into_iter()
                .find(|m| m.id().ok() == Some(target_id))
            {
                return Ok(monitor);
            }
        }
    }
    primary_monitor()
}

/// Scale that converts the overlay's CSS-pixel selection into the monitor's
/// physical pixels. Prefers the monitor's authoritative `scale_factor()` over
/// the frontend-reported `devicePixelRatio`, falling back to the reported value
/// only if the monitor query fails. The reported DPR is the overlay window's,
/// which can diverge from the true monitor scale on mixed-DPI Windows setups.
fn preferred_region_scale(monitor: &Monitor, reported: f64) -> f64 {
    monitor.scale_factor().map(f64::from).unwrap_or(reported)
}

#[cfg(target_os = "macos")]
fn region_coordinate_scale_factor(_scale_factor: f64) -> f64 {
    1.0
}

#[cfg(not(target_os = "macos"))]
fn region_coordinate_scale_factor(scale_factor: f64) -> f64 {
    scale_factor.max(0.25)
}

#[cfg(test)]
mod tests {
    use super::region_coordinate_scale_factor;

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_ignores_selection_scale_factor() {
        assert_eq!(region_coordinate_scale_factor(1.0), 1.0);
        assert_eq!(region_coordinate_scale_factor(2.0), 1.0);
        assert_eq!(region_coordinate_scale_factor(0.1), 1.0);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn non_macos_clamps_selection_scale_factor() {
        assert_eq!(region_coordinate_scale_factor(0.5), 0.5);
        assert_eq!(region_coordinate_scale_factor(2.0), 2.0);
        assert_eq!(region_coordinate_scale_factor(0.1), 0.25);
        assert_eq!(region_coordinate_scale_factor(0.0), 0.25);
    }
}
