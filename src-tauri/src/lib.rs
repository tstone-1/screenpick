mod atomic_write;
#[cfg(not(all(test, target_os = "windows")))]
mod capture_backend;
#[cfg(target_os = "windows")]
mod capture_color;
mod capture_delay;
mod capture_modes;
mod capture_trust;
mod cli;
mod scroll_capture;
// Pure or plain Win32, so tested on Windows too; what calls it is not. On Linux
// no pointer can be read, so none is ever drawn.
#[cfg_attr(
    any(
        all(test, target_os = "windows"),
        not(any(target_os = "windows", target_os = "macos"))
    ),
    allow(dead_code)
)]
mod cursor;
#[cfg(target_os = "macos")]
mod cursor_macos;
#[cfg(target_os = "windows")]
mod cursor_windows;
// Pure, so tested on Windows too; the commands are in `document_files`.
#[cfg_attr(all(test, target_os = "windows"), allow(dead_code))]
mod document_format;
mod document_launch;
mod document_store;
mod export_validation;
mod image_decode;
#[cfg_attr(all(test, target_os = "windows"), allow(dead_code))]
mod loupe;
mod monitor_pairing;
// The text recognition. Pure or without the desktop stack, so tested on Windows
// too; the commands that call it are not. Linux has no engine for it.
#[cfg_attr(
    any(
        all(test, target_os = "windows"),
        not(any(target_os = "windows", target_os = "macos"))
    ),
    allow(dead_code)
)]
mod ocr;
#[cfg(target_os = "macos")]
mod ocr_macos;
#[cfg(target_os = "windows")]
#[cfg_attr(test, allow(dead_code))]
mod ocr_windows;
mod path_utils;
mod png_export;
mod qr;
mod shortcut_config;
#[cfg_attr(all(test, target_os = "windows"), allow(dead_code))]
mod tray_menu;
mod updates;
#[cfg(all(target_os = "windows", not(test)))]
mod windows_capture;

// Windows Rust unit-test harnesses do not get Tauri's generated GUI manifest.
// Keep pure tests runnable without linking the desktop stack that imports
// common-controls v6 entry points.
//
// Verified 2026-07: this is a hard platform limit, not
// laziness. Ungating these modules (and `specta_builder`/the
// `specta_export` test below) compiles and links cleanly on Windows, but the
// resulting `screenpick_lib-*.exe` test binary then fails to even START —
// `STATUS_ENTRYPOINT_NOT_FOUND` (0xc0000139) — because `tauri_build::build()`
// (build.rs) only embeds the generated Windows manifest (the one declaring
// the comctl32 v6 dependency) into the `bin` target via
// `rustc-link-arg-bin`; the `cargo test` harness links a `lib` target that
// never gets that manifest, so the OS side-by-side loader resolves a
// comctl32 import Tauri's GUI stack needs against the wrong (v5) DLL. There
// is no known way to get `tauri_build`'s manifest onto a test binary short of
// a nonstandard build.rs hack, which is out of proportion to the payoff here.
//
// Consequence: `export_typescript_bindings` (the bindings-drift guard for all
// 33+ commands / 4 events) — and every test inside these gated modules that
// isn't ALSO duplicated into an ungated pure module (see `document_store`,
// `path_utils`) — cannot run via `cargo test` on Windows, which is where all
// development happens. This is a real, standing gap: bindings drift is
// structurally invisible until someone runs `cargo test` on macOS/Linux.
// BUILD.md's release checklist has a hard gate for this — see "macOS bindings
// drift guard" under Pre-release Checklist. Do not cut a release without it.
#[cfg(not(all(test, target_os = "windows")))]
mod autostart;
#[cfg(not(all(test, target_os = "windows")))]
mod capture;
// Root lookup only; the policy it feeds is pure and ungated in `capture_trust`.
#[cfg(not(all(test, target_os = "windows")))]
mod capture_trust_roots;
#[cfg(not(all(test, target_os = "windows")))]
mod cli_capture;
#[cfg(not(all(test, target_os = "windows")))]
mod clipboard_watch;
#[cfg(not(all(test, target_os = "windows")))]
mod document_files;
#[cfg(not(all(test, target_os = "windows")))]
mod documents;
// Pure, but every consumer is one of the modules gated above, so leaving it
// compiled into the Windows test build only makes it dead code.
#[cfg(not(all(test, target_os = "windows")))]
mod errors;
#[cfg(not(all(test, target_os = "windows")))]
mod events;
#[cfg(not(all(test, target_os = "windows")))]
mod image_import;
#[cfg(target_os = "macos")]
mod macos_terminate;
#[cfg(target_os = "macos")]
mod macos_window_parts;
#[cfg(not(all(test, target_os = "windows")))]
mod main_window;
#[cfg(not(all(test, target_os = "windows")))]
mod ocr_read;
#[cfg(not(all(test, target_os = "windows")))]
mod picker_session;
#[cfg(not(all(test, target_os = "windows")))]
mod qr_scan;
#[cfg(not(all(test, target_os = "windows")))]
mod region;
#[cfg(not(all(test, target_os = "windows")))]
mod screen_picker;
#[cfg(not(all(test, target_os = "windows")))]
mod settings;
#[cfg(not(all(test, target_os = "windows")))]
mod shortcuts;
#[cfg(not(all(test, target_os = "windows")))]
mod tray;
#[cfg(not(all(test, target_os = "windows")))]
mod window_picker;

#[cfg(not(all(test, target_os = "windows")))]
use events::{
    AppExiting, CaptureCancelled, CaptureCompleted, CaptureShortcut, DocumentOpenRequested,
    QrScanCompleted, ShortcutRegistration, TrayCapture, TrayRecentOpened, UpdateCheckRequested,
};
#[cfg(not(all(test, target_os = "windows")))]
use region::RegionPickerSession;
#[cfg(not(all(test, target_os = "windows")))]
use screen_picker::ScreenPickerSession;
#[cfg(not(all(test, target_os = "windows")))]
use settings::SettingsState;
#[cfg(not(all(test, target_os = "windows")))]
use shortcuts::ShortcutRegistry;
#[cfg(not(all(test, target_os = "windows")))]
use tauri::Manager;
#[cfg(not(all(test, target_os = "windows")))]
use tauri_specta::{collect_commands, collect_events, Builder};
#[cfg(not(all(test, target_os = "windows")))]
use updates::UpdateTransition;
#[cfg(not(all(test, target_os = "windows")))]
use window_picker::WindowPickerSession;

#[cfg(not(all(test, target_os = "windows")))]
#[tauri::command]
#[specta::specta]
fn app_status() -> &'static str {
    "ready"
}

// How long the shutdown handshake waits for the webview to flush pending work
// before exiting regardless. Generous enough for a document save (which writes a
// freshly flattened PNG), short enough that a wedged — or already destroyed —
// webview can't make Quit feel broken.
#[cfg(not(all(test, target_os = "windows")))]
const EXIT_FLUSH_TIMEOUT_MS: u64 = 2_000;

// False until the webview has flushed (or the timeout gave up). While false, an
// exit request is intercepted and turned into a flush handshake; once true, exit
// proceeds untouched — which is also what lets `finish_shutdown`'s own
// `app.exit(0)` through the re-entrant ExitRequested it raises.
#[cfg(not(all(test, target_os = "windows")))]
static EXIT_CONFIRMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// Ensures the handshake is emitted once even if several exit paths fire (e.g.
// the user hits the window's close button and then the tray's Quit while the
// first flush is still in flight).
#[cfg(not(all(test, target_os = "windows")))]
static SHUTDOWN_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// Hold the quit and ask the frontend to flush. Without this, a debounced
// document save (500 ms) that hasn't fired yet dies with the process, silently
// losing the user's most recent annotation.
#[cfg(not(all(test, target_os = "windows")))]
fn begin_shutdown(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    use tauri_specta::Event as _;

    if SHUTDOWN_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    if AppExiting.emit(app).is_err() {
        // Nothing is listening — the webview was never mounted, or is already
        // gone. There is no pending write anyone can flush, so don't make the
        // user wait out the timeout for a reply that isn't coming.
        log::warn!("no webview to flush before exit; exiting immediately");
        finish_shutdown(app);
        return;
    }
    // Info, not debug: when a user reports "it lost my last annotation", the
    // first question is whether the handshake ran at all, and a release build
    // logs info and above. A silent handshake is indistinguishable from no
    // handshake — which is exactly the ambiguity this line removes.
    log::info!("holding exit while the frontend flushes pending work");
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(EXIT_FLUSH_TIMEOUT_MS));
        if !EXIT_CONFIRMED.load(Ordering::SeqCst) {
            log::warn!(
                "exit flush did not complete within {EXIT_FLUSH_TIMEOUT_MS}ms; exiting anyway"
            );
            finish_shutdown(&app);
        }
    });
}

#[cfg(not(all(test, target_os = "windows")))]
fn finish_shutdown(app: &tauri::AppHandle) {
    EXIT_CONFIRMED.store(true, std::sync::atomic::Ordering::SeqCst);
    // A quit that came in as AppKit's `terminate:` is waiting for its reply, and
    // the reply ends the process.
    #[cfg(target_os = "macos")]
    if macos_terminate::release() {
        return;
    }
    app.exit(0);
}

#[cfg(target_os = "macos")]
fn exit_confirmed() -> bool {
    EXIT_CONFIRMED.load(std::sync::atomic::Ordering::SeqCst)
}

// Called by the frontend once it has flushed. Releases the hold `begin_shutdown`
// placed on the quit.
#[cfg(not(all(test, target_os = "windows")))]
#[tauri::command]
#[specta::specta]
fn confirm_exit(app: tauri::AppHandle) {
    log::info!("frontend flushed; releasing the exit");
    finish_shutdown(&app);
}

// A capture that was asked for outside the window: `screenpick capture <mode>`
// or an entry of the tray menu.
#[derive(serde::Serialize, specta::Type, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RequestedCapture {
    mode: String,
    from_tray: bool,
}

// Where such a request goes while the frontend may not
// be listening yet. A running app gets the request as a `CaptureShortcut` or
// `TrayCapture` event, but an event emitted before the webview has registered its
// listener succeeds and reaches nobody. So until the frontend has collected once
// with `take_startup_capture` (which it calls after its listeners exist), a
// request is parked here instead: the mode from the cold-start command line, or
// one from the tray or a second launch that arrived while this process was still
// starting.
//
// One slot, last request wins: two capture commands inside the startup window
// start one capture, the later one. Queueing both would open a second picker
// on top of the first.
struct StartupCaptureState {
    ready: bool,
    parked: Option<RequestedCapture>,
}

impl StartupCaptureState {
    fn parked(request: Option<RequestedCapture>) -> Self {
        Self {
            ready: false,
            parked: request,
        }
    }

    // A capture request while the app runs. Returns it when it should be
    // emitted now; parks it and returns `None` while the frontend is not
    // ready.
    fn request(&mut self, request: RequestedCapture) -> Option<RequestedCapture> {
        if self.ready {
            return Some(request);
        }
        self.parked = Some(request);
        None
    }

    // The frontend collecting what is parked. From here on requests are
    // emitted. Takes the value, so a webview reload cannot repeat the capture.
    fn take(&mut self) -> Option<RequestedCapture> {
        self.ready = true;
        self.parked.take()
    }
}

#[cfg(not(all(test, target_os = "windows")))]
struct StartupCapture(std::sync::Mutex<StartupCaptureState>);

// Called once by the frontend, after its capture listeners exist.
#[cfg(not(all(test, target_os = "windows")))]
#[tauri::command]
#[specta::specta]
fn take_startup_capture(state: tauri::State<'_, StartupCapture>) -> Option<RequestedCapture> {
    state
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
}

/// Start a capture that was asked for outside the window. The page runs it, in
/// the same code as a capture started by a shortcut or a button.
#[cfg(not(all(test, target_os = "windows")))]
pub(crate) fn request_capture(app: &tauri::AppHandle, request: RequestedCapture) {
    use tauri_specta::Event as _;

    let source = if request.from_tray {
        "the tray menu"
    } else {
        "the command line"
    };
    let mode = request.mode.clone();
    let to_emit = app
        .state::<StartupCapture>()
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .request(request);
    let Some(request) = to_emit else {
        log::info!(
            "capture requested from {source} before the window was ready; \
             it starts once the window is: {mode}"
        );
        return;
    };
    log::info!("capture requested from {source}: {mode}");
    let emitted = if request.from_tray {
        TrayCapture(mode).emit(app)
    } else {
        CaptureShortcut(mode).emit(app)
    };
    if let Err(err) = emitted {
        log::warn!("failed to emit the capture event: {err}");
    }
}

/// A second launch hands its arguments to the process that is already running.
/// `capture <mode>` starts that capture the way the mode's global shortcut
/// does. A document launch also queues the file. Other launches show the window, as
/// before. Commands that need no running app (`--output`, `displays`, `--help`)
/// never get here: `run_without_app` ends their process first.
#[cfg(not(all(test, target_os = "windows")))]
fn handle_second_launch(app: &tauri::AppHandle, argv: Vec<String>, cwd: String) {
    match cli::parse(argv.into_iter().skip(1)) {
        cli::Invocation::Trigger(mode) => request_capture(
            app,
            RequestedCapture {
                mode,
                from_tray: false,
            },
        ),
        cli::Invocation::Open(path) => {
            request_documents(app, [std::path::Path::new(&cwd).join(path)])
        }
        _ => main_window::restore_main_window(app),
    }
}

#[cfg(not(all(test, target_os = "windows")))]
fn request_documents(app: &tauri::AppHandle, paths: impl IntoIterator<Item = std::path::PathBuf>) {
    use tauri_specta::Event as _;
    if app.state::<document_launch::PendingDocuments>().push(paths) {
        main_window::restore_main_window(app);
        if let Err(err) = DocumentOpenRequested.emit(app) {
            log::warn!("could not notify the editor of a document: {err}");
        }
    }
}

/// Run a command that needs no app and return its exit code, or `None` when
/// the app has to start (a plain launch, or a capture for the running app).
#[cfg(not(all(test, target_os = "windows")))]
fn run_without_app(invocation: &cli::Invocation) -> Option<i32> {
    let outcome = match invocation {
        cli::Invocation::Launch | cli::Invocation::Open(_) | cli::Invocation::Trigger(_) => {
            return None
        }
        cli::Invocation::Help => Ok(cli::USAGE.trim_end().to_string()),
        cli::Invocation::Version => Ok(format!("screenpick {}", env!("CARGO_PKG_VERSION"))),
        cli::Invocation::Displays => cli_capture::list_displays().map_err(|err| (1, err)),
        cli::Invocation::Headless(request) => {
            cli_capture::run_headless(request).map_err(|err| (1, err))
        }
        cli::Invocation::UsageError(message) => Err((
            2,
            format!("screenpick: {message}\nRun `screenpick --help` for the commands."),
        )),
    };
    cli_capture::attach_parent_console();
    Some(match outcome {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err((code, text)) => {
            eprintln!("{text}");
            code
        }
    })
}

#[cfg(not(all(test, target_os = "windows")))]
fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            app_status,
            confirm_exit,
            take_startup_capture,
            capture::list_capture_modes,
            shortcuts::shortcut_status,
            shortcuts::effective_shortcut_accelerators,
            shortcuts::suspend_shortcuts,
            shortcuts::resume_shortcuts,
            capture::crop_capture,
            capture::cutout_capture,
            capture::save_png_bytes,
            capture::save_png_for_editor,
            capture::save_png_bytes_new,
            capture::copy_image_to_clipboard,
            capture::copy_png_bytes_to_clipboard,
            capture::reveal_in_dir,
            image_import::import_image,
            image_import::import_clipboard_image,
            ocr_read::can_read_text,
            ocr_read::read_text_in_image,
            ocr_read::copy_text,
            capture::capture_active_window,
            capture::screen_recording_access,
            capture::open_screen_recording_settings,
            updates::open_releases_page,
            documents::list_documents,
            documents::create_document,
            documents::replace_document_base,
            documents::save_document,
            documents::delete_document,
            document_files::save_document_file,
            document_files::open_document_file,
            document_files::take_launch_document,
            settings::get_settings,
            settings::settings_reset_notice,
            settings::update_settings,
            settings::reset_shortcut_settings,
            settings::update_transition,
            autostart::autostart_enabled,
            autostart::set_autostart,
            region::start_region_selection,
            region::start_scrolling_region,
            region::stop_scrolling_region,
            region::finish_region_selection,
            region::cancel_region_selection,
            region::loupe_pixels,
            window_picker::start_window_selection,
            window_picker::finish_window_point_selection,
            window_picker::window_rect_at_point,
            window_picker::cancel_window_selection,
            screen_picker::start_screen_selection,
            screen_picker::start_delayed_screen_capture,
            screen_picker::cancel_delayed_capture,
            screen_picker::capture_screen_under_cursor,
            screen_picker::list_screens_for_selection,
            screen_picker::finish_screen_selection,
            screen_picker::cancel_screen_selection,
            qr_scan::start_qr_scan,
            qr_scan::decode_qr_in_capture,
            qr_scan::open_qr_url,
            tray::set_tray_recents,
            tray::quit_app,
        ])
        .events(collect_events![
            CaptureShortcut,
            TrayCapture,
            DocumentOpenRequested,
            TrayRecentOpened,
            ShortcutRegistration,
            CaptureCompleted,
            CaptureCancelled,
            QrScanCompleted,
            UpdateCheckRequested,
            AppExiting,
        ])
}

/// Whether a webview of this app may open `url`. The main window takes file
/// drops as page events (`dragDropEnabled` is off), and a webview's own answer
/// to a dropped file is to open it in place of the page. The page cancels that;
/// this holds when it cannot, for example before its script has run.
fn may_navigate(url: &tauri::Url) -> bool {
    url.scheme() != "file"
}

/// Argument the login-autostart entry carries so a process started at login
/// knows to stay in the tray rather than show its window. A normal (manual)
/// launch never has it. Defined in one place so the plugin registration, the
/// startup check, and the tests can't drift. Ungated (a plain `&str` with no
/// GUI deps) so it's usable from the Windows unit-test build too.
const AUTOSTART_HIDDEN_FLAG: &str = "--hidden";

/// Whether this process was started by the OS login-autostart entry — i.e. its
/// args contain `flag` (`AUTOSTART_HIDDEN_FLAG`). Pure over an arg iterator so it
/// can be unit tested without a real process or GUI.
fn launched_hidden<I: IntoIterator<Item = String>>(args: I, flag: &str) -> bool {
    args.into_iter().any(|arg| arg == flag)
}

/// Set the main window title to `"screenpick v<version>"`, appending `" DEV"`
/// in debug builds (i.e. `tauri dev`) so a dev instance is visually
/// distinguishable from an installed release. The version comes from the
/// bundle's package info, which is sourced from `tauri.conf.json` / `Cargo.toml`
/// — keeping the title in sync with the single version of record automatically.
#[cfg(not(all(test, target_os = "windows")))]
fn set_window_title(app: &tauri::AppHandle) {
    let version = app.package_info().version.to_string();
    let suffix = if cfg!(debug_assertions) { " DEV" } else { "" };
    let title = format!("screenpick v{version}{suffix}");
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(&title);
    }
}

/// Set once per launch, the first time we tell the user (on a close-to-tray
/// hide) that the app is still alive in the tray, so we don't nag on every
/// close. Intentionally resets each process start.
#[cfg(not(all(test, target_os = "windows")))]
static TRAY_HIDE_NOTICE_SHOWN: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Whether a close should hide-to-tray rather than quit. Requires both that the
/// user enabled the setting AND that a tray icon actually exists — hiding with
/// no tray would strand the only window with no way back. Pure so it's unit
/// testable without a GUI.
fn should_hide_to_tray(close_to_tray: bool, tray_available: bool) -> bool {
    close_to_tray && tray_available
}

/// Intercept the main window's close button. When the user has enabled
/// "close to tray" (and the tray came up), hide the window instead of letting
/// the close destroy it (which, as the only window, would quit the app); the
/// always-present tray icon is how they get it back. Picker overlays are
/// label-gated out so their own `Destroyed` cleanup is untouched.
#[cfg(not(all(test, target_os = "windows")))]
fn handle_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if window.label() != "main" {
        return;
    }
    if let tauri::WindowEvent::ThemeChanged(theme) = event {
        main_window::apply_window_background(window.app_handle(), Some(*theme));
    }
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        let close_to_tray = window
            .app_handle()
            .try_state::<SettingsState>()
            .map(|state| state.get().close_to_tray)
            .unwrap_or(false);
        if should_hide_to_tray(close_to_tray, tray::tray_available()) {
            api.prevent_close();
            let _ = window.hide();
            notify_first_hide(window.app_handle());
            return;
        }
        // Otherwise this close destroys the only window, which quits the app and
        // takes the webview — and any debounced document save still sitting in
        // its timer — with it. Hold the close instead and let the frontend flush
        // first; `confirm_exit` performs the actual exit. Handled here rather
        // than in ExitRequested alone because by the time that fires the webview
        // is already gone and there is nothing left to ask.
        if !EXIT_CONFIRMED.load(std::sync::atomic::Ordering::SeqCst) {
            api.prevent_close();
            begin_shutdown(window.app_handle());
        }
    }
}

/// On the first hide-to-tray, surface a system notification so the window
/// vanishing doesn't read as a crash. Best-effort — a notification failure must
/// not affect the hide.
#[cfg(not(all(test, target_os = "windows")))]
fn notify_first_hide(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    use tauri_plugin_notification::NotificationExt;

    if TRAY_HIDE_NOTICE_SHOWN.swap(true, Ordering::Relaxed) {
        return;
    }
    let _ = app
        .notification()
        .builder()
        .title("ScreenPick")
        .body("Still running in the tray. Use the tray icon to quit.")
        .show();
}

/// Tell the user when their saved settings had to be reset to defaults at
/// startup (an unreadable/oversized/corrupted file). A silent reset reads as
/// the app "forgetting" preferences; surfacing the cause — and where the bad
/// file was preserved — makes it explicable. Best-effort.
#[cfg(not(all(test, target_os = "windows")))]
fn notify_settings_reset(app: &tauri::AppHandle, recovery: &settings::SettingsRecovery) -> String {
    use tauri_plugin_notification::NotificationExt;

    let mut body = format!(
        "Your settings file {}. ScreenPick restored the default settings.",
        recovery.reason
    );
    if let Some(path) = &recovery.backup_path {
        body.push_str(&format!(" The previous file was kept at {path}."));
    }
    let _ = app
        .notification()
        .builder()
        .title("ScreenPick")
        .body(body.clone())
        .show();
    body
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[cfg(not(all(test, target_os = "windows")))]
pub fn run() {
    let invocation = cli::parse(std::env::args().skip(1));
    if let Some(code) = run_without_app(&invocation) {
        std::process::exit(code);
    }
    // Only meaningful when this process becomes the app; a second launch
    // passes its arguments on and exits inside the single-instance plugin.
    let documents = document_launch::PendingDocuments::default();
    let startup_capture = match invocation {
        cli::Invocation::Open(path) => {
            documents.push([path]);
            None
        }
        cli::Invocation::Trigger(mode) => Some(RequestedCapture {
            mode,
            from_tray: false,
        }),
        _ => None,
    };
    let started_by_capture_command = startup_capture.is_some();

    let builder = specta_builder();

    tauri::Builder::default()
        // Must be the FIRST plugin registered. When a second launch occurs, this
        // process keeps running and the new one exits after handing us its argv;
        // we surface the already-running window instead of spawning a duplicate
        // (which would fight over the global shortcut and produce a second tray icon).
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            handle_second_launch(app, argv, cwd);
        }))
        // File + stderr logging. In a packaged build stderr goes nowhere, so the
        // LogDir target is what makes "it didn't work" diagnosable; Stderr keeps
        // `tauri dev` output intact. Verbose in dev, info+ in release.
        .plugin(
            tauri_plugin_log::Builder::new()
                // targets(), not two target() calls: the builder already
                // defaults to [Stdout, LogDir] and target() APPENDS to that.
                // Adding LogDir and Stderr that way left the effective list as
                // Stdout + LogDir + LogDir + Stderr, so every record was
                // written to the log file twice (halving the rotation
                // threshold) and echoed on both stdout and stderr.
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: None,
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stderr),
                ])
                // The plugin default is 40,000 bytes and one kept file. A save
                // that fails in a loop must not rotate away its own first
                // occurrence, so allow 1 MB per file and keep a few old ones.
                .max_file_size(1_000_000)
                .level_for("oxipng", log::LevelFilter::Warn)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(3))
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("no-file-navigation")
                .on_navigation(|_, url| {
                    let allowed = may_navigate(url);
                    if !allowed {
                        log::warn!("refused to open a file in place of the app's page");
                    }
                    allowed
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // Register the login-autostart entry with AUTOSTART_HIDDEN_FLAG so a
        // login-launched process can tell itself apart from a manual launch and
        // stay in the tray instead of popping its window (see `launched_hidden`).
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_HIDDEN_FLAG]),
        ))
        .plugin(tauri_plugin_notification::init())
        // The updater does its HTTP work in Rust (reqwest), not the webview, so
        // the `connect-src` CSP in tauri.conf.json deliberately says nothing
        // about GitHub — adding it there would be cargo-culting.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(ShortcutRegistry::default())
        .manage(StartupCapture(std::sync::Mutex::new(
            StartupCaptureState::parked(startup_capture),
        )))
        .manage(documents)
        .manage(document_store::StartupDocuments::default())
        .manage(RegionPickerSession::default())
        .manage(ScreenPickerSession::default())
        .manage(WindowPickerSession::default())
        .invoke_handler(builder.invoke_handler())
        .on_window_event(handle_window_event)
        .setup(move |app| {
            builder.mount_events(app);
            #[cfg(target_os = "macos")]
            macos_terminate::install(app.handle());

            let (settings_state, settings_recovery) =
                SettingsState::load(app.handle()).map_err(|err| {
                    std::io::Error::other(format!("failed to load capture settings: {err}"))
                })?;
            let notice = settings_recovery
                .as_ref()
                .map(|r| notify_settings_reset(app.handle(), r));
            app.manage(settings::ResetNotice(notice));
            let initial_save_directory = settings_state
                .get()
                .save_directory
                .as_deref()
                .and_then(|dir| settings::validate_save_directory(app.handle(), Some(dir)).ok())
                .flatten();
            #[cfg(desktop)]
            let settings = settings_state.get();

            // Do this before `manage` hands the state away: the answer is needed
            // once, at startup, and stashing it as its own state keeps the
            // "did we just update?" question answerable after the settings file
            // has already been rewritten with the new version.
            let current_version = app.package_info().version.to_string();
            let previous_version = settings_state
                .record_run_version(&current_version)
                .unwrap_or_else(|err| {
                    // A failed write is not worth blocking startup over — the
                    // only consequence is the post-update notice reappearing on
                    // the next launch.
                    log::warn!("failed to record run version: {err}");
                    None
                });
            app.manage(UpdateTransition::new(previous_version, current_version));
            app.manage(settings_state);

            capture::seed_capture_sequence(app.handle());
            settings::extend_asset_scope_for_save_directory(
                app.handle(),
                initial_save_directory.as_deref(),
            );
            // Persistent annotation documents live under $APPLOCALDATA, outside the
            // default $APPCACHE asset scope — widen it so the editor can render
            // each document's base/current image.
            documents::extend_asset_scope(app.handle());
            // Move document folders no manifest entry references (a
            // create_document that failed before appending its entry) into
            // documents/recovered. Startup only; nothing is deleted, and the
            // manifest is read through the same corruption-recovery path the
            // commands use, so an unreadable manifest quarantines nothing.
            // Before the shortcuts: a capture must not change the store first.
            documents::open_store_at_startup(app.handle());

            #[cfg(desktop)]
            shortcuts::register_shortcuts_with_settings(app, &settings);

            set_window_title(app.handle());
            tray::build(app.handle());
            // Also for a hidden start: the tray shows this window later.
            main_window::apply_window_background(app.handle(), None);

            // The main window is `visible: false` in tauri.conf.json so nothing
            // flashes before we decide here. A login-launched process (its
            // autostart entry carries AUTOSTART_HIDDEN_FLAG) stays hidden in the
            // tray, matching the user's expectation that "start at login" means
            // "live in the tray". A manual launch shows the window as usual.
            if launched_hidden(std::env::args(), AUTOSTART_HIDDEN_FLAG) {
                log::info!("launched at login; staying hidden in the tray");
            } else if started_by_capture_command {
                // Same as a shortcut pressed while the app sits in the tray:
                // the capture decides whether the window comes forward.
                log::info!("started by a capture command; staying hidden in the tray");
            } else if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }

            // Heal autostart entries written by a build that predates the hidden
            // flag: if autostart is on, re-register so the login command includes
            // AUTOSTART_HIDDEN_FLAG. Without this, users who enabled it in an
            // older version would keep getting the window on login until they
            // toggled the setting off and on. Best-effort — a failure here must
            // not abort startup.
            #[cfg(desktop)]
            {
                use tauri_plugin_autostart::ManagerExt;
                let autolaunch = app.autolaunch();
                if autolaunch.is_enabled().unwrap_or(false) {
                    if let Err(err) = autolaunch.enable() {
                        log::warn!("could not refresh autostart entry: {err}");
                    }
                }
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                request_documents(app, urls.iter().filter_map(|url| url.to_file_path().ok()));
            }

            // On macOS, clicking the dock icon while the window is hidden to the
            // tray emits Reopen with no window to activate — bring ours back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = &event {
                main_window::restore_main_window(app);
            }

            // Covers the exit path that never touches a window close: the tray's
            // Quit (`app.exit(0)`). macOS Cmd-Q does not come through here (see
            // `macos_terminate`). `prevent_exit` is honoured
            // even when a code was supplied — Tauri only ignores it for a
            // restart (tauri/src/app.rs, `prevent_exit`) — so the tray path is
            // held here just like the close path.
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                if !EXIT_CONFIRMED.load(std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_exit();
                    begin_shutdown(app);
                }
            }
        });
}

#[cfg(all(test, target_os = "windows"))]
pub fn run() {}

#[cfg(test)]
mod tray_decision_tests {
    use super::should_hide_to_tray;

    #[test]
    fn should_hide_to_tray_requires_both_flags() {
        assert!(should_hide_to_tray(true, true));
        assert!(!should_hide_to_tray(true, false));
        assert!(!should_hide_to_tray(false, true));
        assert!(!should_hide_to_tray(false, false));
    }
}

#[cfg(test)]
mod navigation_tests {
    use super::may_navigate;

    #[test]
    fn a_window_opens_the_app_and_never_a_file() {
        for (url, allowed) in [
            ("http://tauri.localhost/", true),
            ("tauri://localhost/region-selector", true),
            ("http://localhost:1420/", true),
            ("file:///C:/photos/photo.png", false),
        ] {
            assert_eq!(may_navigate(&url.parse().unwrap()), allowed, "{url}");
        }
    }
}

#[cfg(test)]
mod startup_capture_tests {
    use super::{RequestedCapture, StartupCaptureState};

    fn from_command(mode: &str) -> RequestedCapture {
        RequestedCapture {
            mode: mode.to_string(),
            from_tray: false,
        }
    }

    fn from_tray(mode: &str) -> RequestedCapture {
        RequestedCapture {
            from_tray: true,
            ..from_command(mode)
        }
    }

    #[test]
    fn a_cold_start_mode_waits_for_the_frontend() {
        let mut state = StartupCaptureState::parked(Some(from_command("region")));
        assert_eq!(state.take(), Some(from_command("region")));
        // Taken once: a webview reload must not repeat the capture.
        assert_eq!(state.take(), None);
    }

    #[test]
    fn a_request_before_the_frontend_is_ready_is_parked_not_emitted() {
        let mut state = StartupCaptureState::parked(None);
        assert_eq!(state.request(from_tray("window")), None);
        assert_eq!(state.take(), Some(from_tray("window")));
    }

    #[test]
    fn the_last_request_before_ready_wins() {
        let mut state = StartupCaptureState::parked(Some(from_command("region")));
        assert_eq!(state.request(from_tray("screen")), None);
        assert_eq!(state.take(), Some(from_tray("screen")));
    }

    #[test]
    fn a_request_after_the_frontend_collected_is_emitted_and_not_kept() {
        let mut state = StartupCaptureState::parked(None);
        assert_eq!(state.take(), None);
        assert_eq!(
            state.request(from_tray("region")),
            Some(from_tray("region"))
        );
        assert_eq!(state.take(), None);
    }
}

#[cfg(test)]
mod launched_hidden_tests {
    use super::{launched_hidden, AUTOSTART_HIDDEN_FLAG};

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn detects_the_hidden_flag_among_args() {
        // Mirrors a real autostart launch: exe path followed by the flag.
        let argv = args(&["/path/to/screenpick", AUTOSTART_HIDDEN_FLAG]);
        assert!(launched_hidden(argv, AUTOSTART_HIDDEN_FLAG));
    }

    #[test]
    fn manual_launch_has_no_hidden_flag() {
        let argv = args(&["/path/to/screenpick"]);
        assert!(!launched_hidden(argv, AUTOSTART_HIDDEN_FLAG));
    }

    #[test]
    fn does_not_match_a_partial_or_substring_arg() {
        let argv = args(&["/path/to/screenpick", "--hidden-thing", "hidden"]);
        assert!(!launched_hidden(argv, AUTOSTART_HIDDEN_FLAG));
    }
}

#[cfg(all(test, not(target_os = "windows")))]
mod specta_export {
    use super::specta_builder;
    use specta_typescript::Typescript;

    const BINDINGS_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/bindings.ts");

    // Default: verifies src/lib/bindings.ts matches the live Rust contract; fails if drifted.
    // Regenerate with `BINDINGS_UPDATE=1 cargo test export_typescript_bindings`.
    #[test]
    fn export_typescript_bindings() {
        let dir = tempfile::tempdir().expect("failed to create bindings test directory");
        let temp = dir.path().join("bindings.ts");
        specta_builder()
            .export(Typescript::default(), &temp)
            .expect("failed to generate TypeScript bindings");
        let generated = std::fs::read_to_string(&temp).expect("failed to read generated bindings");

        if std::env::var_os("BINDINGS_UPDATE").is_some() {
            std::fs::write(BINDINGS_PATH, &generated).expect("failed to write src/lib/bindings.ts");
            return;
        }

        let current =
            std::fs::read_to_string(BINDINGS_PATH).expect("failed to read src/lib/bindings.ts");
        assert_eq!(
            current, generated,
            "src/lib/bindings.ts is out of sync with Rust types. \
             Regenerate with: BINDINGS_UPDATE=1 cargo test export_typescript_bindings"
        );
    }
}
