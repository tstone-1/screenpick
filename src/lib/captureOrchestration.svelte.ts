// Capture dispatch and the capture session lifecycle: the mode table, the
// start/cancel wiring, the wedge-recovery watchdog, ingest of a finished shot,
// the in-app fallback hotkeys, and the macOS Screen Recording (TCC) banner.
//
// The settings lifecycle, the shortcut editor
// and the OS autostart toggle used to live here too. They are now
// settingsState.svelte.ts, composed as `settingsStore` below the way
// `EditorState` composes `DocumentStore` — see that file's seam comment for
// what divides the two and why the capture side keeps `captureModes`.
import { commands, events, type CaptureMode, type CaptureResult } from "./bindings";
import type { Result } from "./commandResult";
import { editor } from "./editor.svelte";
import { playCaptureSound } from "./captureSound";
import { qrReader } from "./qrReader.svelte";
import { logError } from "./diagnosticsLog";
import { acceleratorMatches } from "./shortcutRecording";
import { isMacPlatform, SettingsState } from "./settingsState.svelte";
import { statusLine } from "./statusLine.svelte";

// "shortcut" = a registered global shortcut (ScreenPick is in the background, so
// the foreground window is the user's). "fallback" = the in-app keydown handler
// used when a global shortcut failed to register, which only fires while
// ScreenPick is focused — so it must not treat ScreenPick as the "active window".
// "tray" = the menu of the tray icon: in the background like a shortcut, but the
// click has taken the foreground from the user's window.
type CaptureSource = "button" | "shortcut" | "fallback" | "tray";

// Asked for while ScreenPick is not what the user is looking at.
const fromOutside = (source: CaptureSource) => source === "shortcut" || source === "tray";

// Backstop for a wedged capture: a start_* command can resolve Ok while its
// overlay is still being built on a spawned Rust task. If that task dies before
// emitting a terminal event, capturePending would stay true forever and disable
// all capture. This recovers the UI after a generous delay — long enough never
// to interrupt a normal interactive selection.
const CAPTURE_WATCHDOG_MS = 60_000;

// The capture modes this build knows how to drive. `CaptureMode.id` crosses the
// specta boundary as a plain `string`, so the typed-IPC contract cannot check
// that the frontend handles every mode Rust lists. This union and the table
// below keep the frontend consistent with itself: a mode named in the union
// without a table entry is a compile error (a missing `Record` key). A mode
// added only in Rust fails the shared captureModeIds.json fixture check.
// The runtime guard also reports unknown modes in the log and status line.
type KnownCaptureModeId = "region" | "window" | "screen" | "screen-delay" | "screen-pick" | "qr";

// A start either hands the interaction to an overlay — the shot arrives later
// as a `CaptureCompleted` event, so the pending flag stays up — or captures
// immediately and resolves with the result. Which of the two a mode does is the
// table's business; the caller must not re-derive it from the mode id.
type CaptureStart =
  | { kind: "pending"; result: Result<null, string> }
  | { kind: "completed"; result: Result<CaptureResult, string> };

// Everything the two dispatch sites need, per mode, in one place: the status
// line, the start command (including the shortcut-vs-button split where the two
// differ), and the cancel command. The start/cancel mapping used to exist twice
// — `requestCapture` and `#cancelPendingCapture` each held their own if/else —
// which left the watchdog's cancel able to fall a mode behind the start path,
// with nothing to fail until a wedged session's overlays needed cleaning up.
type CaptureModeDispatch = {
  // Set before the command is awaited, so the status line describes the
  // interaction that is on screen rather than the request that started it.
  activity: (source: CaptureSource) => string;
  start: (source: CaptureSource, id: number, scrolling: boolean) => Promise<CaptureStart>;
  cancel: () => Promise<Result<null, string>>;
};

const captureDispatch: Record<KnownCaptureModeId, CaptureModeDispatch> = {
  region: {
    activity: () => "Region selection active.",
    start: async (_source, id, scrolling) => ({
      kind: "pending",
      result: scrolling
        ? await commands.startScrollingRegion(id)
        : await commands.startRegionSelection(id),
    }),
    cancel: () => commands.cancelRegionSelection(),
  },
  window: {
    // From a global shortcut, capture the active (foreground) window directly
    // — like the OS Alt+PrintScreen. The in-app button keeps the click-to-pick
    // overlay, since ScreenPick itself is the foreground window when clicked, and
    // so does the tray menu, after which no window is the active one.
    activity: (source) =>
      source === "shortcut" ? "Capturing active window." : "Window selection active.",
    start: async (source, id) =>
      source === "shortcut"
        ? { kind: "completed", result: await commands.captureActiveWindow() }
        : { kind: "pending", result: await commands.startWindowSelection(id) },
    cancel: () => commands.cancelWindowSelection(),
  },
  screen: {
    // From a global shortcut, capture the display under the cursor directly
    // — no picker, so nothing steals focus and a context menu (or other
    // transient UI) open at that moment survives and is captured. The in-app
    // button keeps the picker: ScreenPick is the foreground window when it's
    // clicked, so there's no background menu to preserve and choosing a
    // display visually is the more useful behavior.
    activity: (source) =>
      fromOutside(source) ? "Capturing screen under cursor." : "Screen selection active.",
    start: async (source, id) => ({
      kind: "pending",
      result: fromOutside(source)
        ? await commands.captureScreenUnderCursor(id)
        : await commands.startScreenSelection(id),
    }),
    cancel: () => commands.cancelScreenSelection(),
  },
  "screen-delay": {
    // The display under the cursor, once the countdown is over. Rust reads the
    // delay from the settings, shows the badge and hides this window meanwhile.
    activity: () => "Countdown running. Click it to cancel.",
    start: async (source, id) => ({
      kind: "pending",
      result: await commands.startDelayedScreenCapture(id, fromOutside(source)),
    }),
    // Not cancelScreenSelection, which always brings this window forward: a
    // countdown started by a shortcut leaves it where it was.
    cancel: () => commands.cancelDelayedCapture(),
  },
  "screen-pick": {
    // Dedicated "choose a display" path (its own hotkey + in-app fallback):
    // always opens the picker overlays.
    activity: () => "Screen selection active.",
    start: async (_source, id) => ({
      kind: "pending",
      result: await commands.startScreenSelection(id),
    }),
    cancel: () => commands.cancelScreenSelection(),
  },
  qr: {
    // The region overlay, decoding instead of saving. It ends with
    // `QrScanCompleted` (or `CaptureCancelled`), never `CaptureCompleted`, and
    // it is cancelled like any region selection.
    activity: () => "Drag around a QR code.",
    start: async (_source, id) => ({ kind: "pending", result: await commands.startQrScan(id) }),
    cancel: () => commands.cancelRegionSelection(),
  },
};

function isKnownCaptureModeId(modeId: string): modeId is KnownCaptureModeId {
  return Object.hasOwn(captureDispatch, modeId);
}

export class CaptureOrchestration {
  captureModes = $state<CaptureMode[]>([]);
  activeCapture = $state("region");
  status = $state("Starting");
  #requestId = crypto.getRandomValues(new Uint32Array(1))[0];
  #owns(id: number) {
    return this.capturePending && this.#requestId === id;
  }

  capturePending = $state(false);
  scrolling = $state(false);
  #pendingMode = $state<string | null>(null);
  // While this holds, requesting the delayed mode again cancels it.
  countdownRunning = $derived(this.capturePending && this.#pendingMode === "screen-delay");
  dismissedConflicts = $state(false);
  // macOS Screen Recording (TCC) permission state, polled from the backend
  // (`screen_recording_access`, which never prompts). Default granted so the
  // banner never flashes before the first check resolves and so it stays hidden
  // on Windows, where there is no such gate. `screenRecordingNoticeDismissed`
  // lets the user hide the banner for now; a subsequent capture that still fails
  // on permission re-surfaces it (see #reassertScreenRecordingAfterFailure).
  screenRecordingGranted = $state(true);
  showRecordingIntro = $state(false);
  #recordingIntroSeen = false;
  #initialAccess: Promise<boolean> | undefined;

  finishRecordingIntro() {
    this.showRecordingIntro = false;
    this.#recordingIntroSeen = true;
    try {
      localStorage.setItem("screenpick.recordingIntroSeen", "1");
    } catch {
      // The session flag still works when storage is disabled.
    }
  }

  async #checkFirstRun() {
    try {
      this.#recordingIntroSeen ||= localStorage.getItem("screenpick.recordingIntroSeen") === "1";
    } catch {
      // Use the session flag alone.
    }
    const granted = await this.refreshScreenRecordingAccess();
    this.showRecordingIntro = !granted && !this.#recordingIntroSeen;
    return granted;
  }
  screenRecordingNoticeDismissed = $state(false);
  showScreenRecordingNotice = $derived(
    this.isMac && !this.screenRecordingGranted && !this.screenRecordingNoticeDismissed,
  );
  settingsPanelOpen = $state(false);

  // The settings + shortcut store. Public so SettingsPanel.svelte and
  // +page.svelte can address it directly (they import the `settingsStore`
  // singleton exported at the foot of this file, which is this instance) — a
  // per-orchestrator instance rather than a module singleton so a test can
  // construct independent orchestrators, as the suite does.
  readonly settingsStore = new SettingsState(() => this.captureModes);

  failedShortcuts = $derived(
    this.dismissedConflicts
      ? []
      : Object.values(this.settingsStore.shortcutStatusByKey).filter((s) => s.state === "failed"),
  );

  // Source of the in-flight capture, so completion handling can tell a hotkey
  // capture (which may finish with ScreenPick in the background) from a button.
  #pendingSource: CaptureSource | null = null;

  #captureWatchdog: ReturnType<typeof setTimeout> | null = null;

  get isMac(): boolean {
    return isMacPlatform;
  }

  toggleSettingsPanel() {
    this.settingsPanelOpen = !this.settingsPanelOpen;
  }

  dismissShortcutConflicts() {
    this.dismissedConflicts = true;
  }

  dismissScreenRecordingNotice() {
    this.screenRecordingNoticeDismissed = true;
  }

  // Poll the (non-prompting) backend permission state and update the banner
  // flag. On grant, clear the dismissed flag so the banner is fully reset for a
  // future revocation. Best-effort: a failed query leaves the last known state.
  // Returns the resolved grant state so callers can branch on it.
  async refreshScreenRecordingAccess(): Promise<boolean> {
    if (!this.isMac) return true;
    try {
      const granted = await commands.screenRecordingAccess();
      this.screenRecordingGranted = granted;
      if (granted) {
        this.screenRecordingNoticeDismissed = false;
        if (!this.#recordingIntroSeen) this.finishRecordingIntro();
      }
      return granted;
    } catch {
      return this.screenRecordingGranted;
    }
  }

  // Open the macOS Screen Recording settings pane. The backend deep-links via
  // the `x-apple.systempreferences` URL scheme (the webview can't open external
  // URLs itself — no opener plugin is registered).
  async openScreenRecordingSettings() {
    try {
      const result = await commands.openScreenRecordingSettings();
      if (result.status === "error") {
        statusLine.set(result.error || "Could not open System Settings.");
      }
    } catch (error) {
      statusLine.set(error instanceof Error ? error.message : "Could not open System Settings.");
    }
  }

  // Called after any capture failure: re-query permission and, if it's actually
  // missing, force the banner back into view even if the user had dismissed it.
  // This is the fix for "dismiss the notice, press the shortcut again, nothing
  // happens" — the denied state now re-announces itself on every failed attempt.
  // Non-permission failures leave `screenRecordingGranted` true, so the banner
  // stays hidden and this is a no-op beyond the cheap re-query.
  async #reassertScreenRecordingAfterFailure() {
    if (!this.isMac) return;
    const granted = await this.refreshScreenRecordingAccess();
    if (!granted) this.screenRecordingNoticeDismissed = false;
  }

  activeAccelerator(mode: CaptureMode): string | null {
    const registrations = this.settingsStore.registrations;
    const registered = registrations.find(
      (entry) => entry.mode === mode.id && entry.state === "registered",
    );
    if (registered) return registered.accelerator;
    return !this.settingsStore.shortcutStatusesLoaded && registrations.length === 0
      ? (mode.accelerators[0] ?? null)
      : null;
  }

  async quitApp() {
    // quit_app calls app.exit(0), so this invoke never resolves on success —
    // the catch only fires if the IPC transport fails before the process dies.
    try {
      await commands.quitApp();
    } catch (error) {
      statusLine.set(error instanceof Error ? error.message : "Failed to quit.");
    }
  }

  // Set capturePending and (re)arm or clear the wedge-recovery watchdog in
  // lockstep, so every path that flips the flag keeps the backstop consistent.
  #setCapturePending(pending: boolean) {
    this.capturePending = pending;
    // Clearing on every "not pending" transition covers all capture endings —
    // completion, cancel, error, and the catch path — in one place.
    if (!pending) this.#pendingSource = null;
    if (!pending) {
      this.#pendingMode = null;
      this.scrolling = false;
    }
    if (this.#captureWatchdog !== null) {
      clearTimeout(this.#captureWatchdog);
      this.#captureWatchdog = null;
    }
    if (pending && typeof setTimeout !== "undefined") {
      this.#captureWatchdog = setTimeout(
        () => {
          this.#captureWatchdog = null;
          void this.#cancelPendingCapture();
        },
        CAPTURE_WATCHDOG_MS + (this.scrolling ? 30_000 : 0),
      );
    }
  }

  async requestCapture(modeId: string, source: CaptureSource, scrolling = false) {
    // Tray and startup requests can beat the first permission poll.
    if (this.#initialAccess) {
      const initial = this.#initialAccess;
      await initial;
      if (initial !== this.#initialAccess || this.showRecordingIntro) return;
    }
    if (this.capturePending) {
      if (this.countdownRunning && modeId === "screen-delay") await this.#stopCountdown();
      // The window hides during capture. Region from the tray or its existing
      // global shortcut finishes a scroll without registering another hotkey.
      if (this.scrolling && modeId === "region") {
        try {
          await commands.stopScrollingRegion(this.#requestId);
        } catch (error) {
          logError("Could not stop scrolling capture", error);
        }
      }
      return;
    }
    const mode = this.captureModes.find((entry) => entry.id === modeId);
    // A native picker releases its session before capture I/O completes.
    // The watchdog may have admitted another request before the result arrives.
    const id = (this.#requestId = (this.#requestId + 1) >>> 0);
    this.#pendingSource = source;
    this.#pendingMode = modeId;
    this.scrolling = scrolling && modeId === "region";
    this.activeCapture = modeId;
    this.#setCapturePending(true);
    statusLine.set(`${mode?.label ?? "Capture"} capture requested from ${source}.`);

    if (!isKnownCaptureModeId(modeId)) {
      // Rust owns the mode list and `captureDispatch` owns the wiring; a mode in
      // one and not the other is a build-time wiring mistake that used to reach
      // the user as a control that did nothing at all — no command, no error, no
      // log line. Say so where a bug report can find it.
      logError(`No capture dispatch for mode "${modeId}"; the mode list and the table disagree.`);
      statusLine.set(`Capture mode "${modeId}" is not available in this build.`);
      this.#setCapturePending(false);
      return;
    }
    const dispatch = captureDispatch[modeId];

    try {
      statusLine.set(dispatch.activity(source));
      const started = await dispatch.start(source, id, this.scrolling);
      if (!this.#owns(id)) return;
      if (started.kind === "completed") {
        if (started.result.status === "error") {
          this.#failCapture(started.result.error);
          return;
        }
        this.#ingestCompletedCapture(started.result.data);
        return;
      }
      if (started.result.status === "error") {
        this.#failCapture(started.result.error);
      }
    } catch (error) {
      if (this.#owns(id)) this.#failCapture(error instanceof Error ? error.message : null);
    }
  }

  // Only asks: the pending flag drops when Rust reports the end, after it has
  // put the main window back.
  async #stopCountdown() {
    try {
      const result = await commands.cancelDelayedCapture();
      if (result.status === "error") statusLine.set(result.error);
    } catch (error) {
      logError("Cancelling the countdown failed", error);
    }
  }

  // Every failed start ends the same way: report it, drop the pending flag so
  // the UI unblocks, and re-query the macOS Screen Recording grant — a revoked
  // grant is the most common cause and the banner has to come back even after
  // the user dismissed it.
  #failCapture(message: string | null) {
    statusLine.set(message || "Capture failed.");
    this.#setCapturePending(false);
    void this.#reassertScreenRecordingAfterFailure();
  }

  // Route a finished capture (from the completion event or a direct command like
  // capture_active_window) into the editor/recents, update status, clear the
  // pending flag, and honor the copy-to-clipboard setting.
  #ingestCompletedCapture(payload: CaptureResult) {
    const settings = this.settingsStore.settings;
    const capture = settings.autoOpenEditor
      ? editor.ingestCompleted(payload)
      : editor.ingestWithoutOpening(payload);
    statusLine.set(`${capture.title} captured at ${capture.width} × ${capture.height}.`);
    // Audible confirmation for hotkey and tray captures, where ScreenPick may be
    // in the background and there's no on-screen feedback. Button captures already
    // open the editor in front of the user, so they don't chime.
    const unseen = this.#pendingSource !== null && this.#pendingSource !== "button";
    if (unseen && settings.playCaptureSound) {
      playCaptureSound();
    }
    // #setCapturePending(false) clears #pendingSource for us.
    this.#setCapturePending(false);
    if (settings.copyToClipboard) {
      const copyFailed = () =>
        statusLine.set(`${capture.title} saved but copy to clipboard failed.`);
      void commands
        .copyImageToClipboard(capture.path)
        .then((result) => {
          if (result.status === "error") copyFailed();
        })
        // A rejected IPC call is the same outcome for the user as an error
        // result, and must not surface as an unhandled rejection.
        .catch((error: unknown) => {
          logError(`Copy to clipboard after capture failed: ${String(error)}`);
          copyFailed();
        });
    }
  }

  handleFallbackShortcut(event: KeyboardEvent): boolean {
    for (const mode of this.captureModes) {
      for (const accelerator of this.#effectiveAcceleratorsForMode(mode)) {
        if (this.#isRegisteredAccelerator(accelerator, mode.id)) continue;
        if (acceleratorMatches(event, accelerator, this.isMac)) {
          event.preventDefault();
          // A held key would start a countdown and cancel it again.
          if (!event.repeat) void this.requestCapture(mode.id, "fallback");
          return true;
        }
      }
    }
    return false;
  }

  setup(): () => void {
    const lifetime = new AbortController();
    this.captureModes = [];
    if (this.isMac) this.#initialAccess = this.#checkFirstRun();
    void this.#start(lifetime.signal);

    // Re-check permission whenever the window regains focus — the user typically
    // leaves to toggle the setting in System Settings and returns, and we want
    // the banner to clear (or the capture buttons to just work) the moment they
    // do, without a restart.
    const onFocus = () => void this.refreshScreenRecordingAccess();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
    }

    return () => {
      lifetime.abort();
      this.#initialAccess = undefined;
      this.captureModes = [];
      this.#setCapturePending(false);
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
      }
    };
  }

  async #start(signal: AbortSignal) {
    const unlisteners: (() => void)[] = [];
    const detach = () => {
      for (const stop of unlisteners.splice(0)) stop();
    };
    signal.addEventListener("abort", detach, { once: true });
    const attach = async (subscription: Promise<() => void>) => {
      const stop = await subscription;
      if (signal.aborted) {
        stop();
        signal.throwIfAborted();
      } else {
        unlisteners.push(stop);
      }
    };
    try {
      this.status = await commands.appStatus();
      if (signal.aborted) return;
    } catch {
      if (!signal.aborted) this.status = "offline";
    }

    try {
      const modes = await commands.listCaptureModes();
      if (signal.aborted) return;
      const existing = await commands.shortcutStatus();
      const effective = await commands.effectiveShortcutAccelerators();
      if (signal.aborted) return;
      this.settingsStore.loadStatusSnapshot(existing, effective);

      const loadedSettings = await commands.getSettings();
      if (signal.aborted) return;
      this.settingsStore.adoptStoredSettings(loadedSettings);

      try {
        const autostart = await commands.autostartEnabled();
        if (signal.aborted) return;
        if (autostart.status === "error") {
          statusLine.set(autostart.error || "Could not read login startup state.");
        } else {
          this.settingsStore.autostartEnabled = autostart.data;
        }
      } catch (error) {
        if (!signal.aborted) {
          statusLine.set(
            error instanceof Error ? error.message : "Could not read login startup state.",
          );
        }
      }

      // Completion and cancel must already have listeners before a button,
      // fallback, global hotkey or CLI request can start a capture.
      await attach(
        events.captureCompleted.listen((event) => {
          if (!this.#owns(event.payload[0])) return;
          this.#ingestCompletedCapture(event.payload[1]);
        }),
      );
      await attach(
        events.captureCancelled.listen((event) => {
          if (!this.#owns(event.payload[0])) return;
          statusLine.set(event.payload[1]);
          this.#setCapturePending(false);
        }),
      );
      await attach(
        events.qrScanCompleted.listen((event) => {
          if (!this.#owns(event.payload[0])) return;
          this.#setCapturePending(false);
          qrReader.show(event.payload[1]);
        }),
      );
      await attach(
        events.shortcutRegistration.listen((event) => {
          this.settingsStore.applyRegistrationEvent(event.payload);
        }),
      );
      await attach(
        events.captureShortcut.listen((event) => {
          void this.requestCapture(event.payload, "shortcut");
        }),
      );
      await attach(
        events.trayCapture.listen((event) => {
          void this.requestCapture(event.payload, "tray");
        }),
      );

      this.captureModes = modes;
      if (modes[0] && !modes.some((mode) => mode.id === this.activeCapture)) {
        this.activeCapture = modes[0].id;
      }

      await this.#runStartupCapture(signal);
    } catch (error) {
      detach();
      if (!signal.aborted) {
        this.settingsStore.shortcutStatus = "Shortcut listener failed";
        statusLine.set(error instanceof Error ? error.message : "Unable to listen for shortcuts.");
      }
    }
  }

  // `screenpick capture <mode>` on a command line that also started the app, or
  // a tray menu that was quicker than this page: Rust holds the request until the
  // capture listeners above exist, because an event emitted before that would
  // reach nobody. A command behaves as the mode's shortcut does. A failure here
  // must not be reported as a listener failure, so it has its own catch.
  async #runStartupCapture(signal: AbortSignal) {
    try {
      const request = await commands.takeStartupCapture();
      if (request !== null && !signal.aborted) {
        void this.requestCapture(request.mode, request.fromTray ? "tray" : "shortcut");
      }
    } catch (error) {
      logError(`Could not read the startup capture request: ${String(error)}`);
    }
  }

  #effectiveAcceleratorsForMode(mode: CaptureMode): string[] {
    const effective = this.settingsStore.effectiveAccelerators;
    if (Object.hasOwn(effective, mode.id)) {
      return effective[mode.id] ?? [];
    }
    return mode.accelerators;
  }

  #isRegisteredAccelerator(accelerator: string, mode: string): boolean {
    return this.settingsStore.registrations.some(
      (entry) =>
        entry.mode === mode && entry.accelerator === accelerator && entry.state === "registered",
    );
  }

  async #cancelPendingCapture() {
    const id = this.#requestId;
    const mode = this.#pendingMode;
    try {
      // Same table `requestCapture` started from, so a mode can never be
      // startable and uncancellable — the failure a hand-maintained second
      // copy of the mapping would produce, silently, on the next mode added.
      if (mode !== null && isKnownCaptureModeId(mode)) {
        if (this.scrolling) await commands.stopScrollingRegion(id);
        await captureDispatch[mode].cancel();
      }
    } catch {
      // The watchdog is a recovery path. A failed cancel still must unblock the
      // local UI; the Rust picker commands remain the source of truth for live
      // overlay cleanup.
    } finally {
      if (this.#owns(id)) this.#setCapturePending(false);
    }
  }
}

export const capture = new CaptureOrchestration();

// The live settings/shortcut store — the one `capture` composes, re-exported so
// SettingsPanel.svelte and +page.svelte address it without reaching through the
// orchestrator. Constructed there (not as its own module singleton) so tests
// can build independent orchestrators; see settingsState.svelte.ts.
export const settingsStore = capture.settingsStore;
