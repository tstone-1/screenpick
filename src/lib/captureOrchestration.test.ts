import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import nativeModes from "./captureModeIds.json";
import type { CaptureMode, CaptureSettings, ShortcutStatus } from "./bindings";

// Mock the modules the orchestrator imports BEFORE importing the class
// itself, so the singleton's constructor never touches a real Tauri IPC.
const settingsHolder = {
  current: {
    saveDirectory: null,
    copyToClipboard: false,
    playCaptureSound: false,
    autoOpenEditor: true,
    bringToFrontOnHotkeyCapture: false,
    closeToTray: false,
    shortcutOverrides: {},
  } satisfies CaptureSettings as CaptureSettings,
};

const commandsMock = vi.hoisted(() => ({
  appStatus: vi.fn(),
  screenRecordingAccess: vi.fn(),
  listCaptureModes: vi.fn(),
  shortcutStatus: vi.fn(),
  effectiveShortcutAccelerators: vi.fn(),
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  autostartEnabled: vi.fn(),
  takeStartupCapture: vi.fn(),
  startRegionSelection: vi.fn(),
  startScrollingRegion: vi.fn(),
  stopScrollingRegion: vi.fn(),
  startWindowSelection: vi.fn(),
  startScreenSelection: vi.fn(),
  startQrScan: vi.fn(),
  startDelayedScreenCapture: vi.fn(),
  cancelDelayedCapture: vi.fn(),
  captureScreenUnderCursor: vi.fn(),
  cancelRegionSelection: vi.fn(),
  cancelWindowSelection: vi.fn(),
  cancelScreenSelection: vi.fn(),
  captureActiveWindow: vi.fn(),
  copyImageToClipboard: vi.fn().mockResolvedValue({ status: "ok", data: null }),
}));

const captureSoundMock = vi.hoisted(() => ({
  playCaptureSound: vi.fn(),
  unlockCaptureSound: vi.fn(),
}));

const eventsMock = vi.hoisted(() => ({
  captureShortcut: { listen: vi.fn().mockResolvedValue(() => {}) },
  trayCapture: { listen: vi.fn().mockResolvedValue(() => {}) },
  shortcutRegistration: { listen: vi.fn().mockResolvedValue(() => {}) },
  captureCompleted: { listen: vi.fn().mockResolvedValue(() => {}) },
  captureCancelled: { listen: vi.fn().mockResolvedValue(() => {}) },
  qrScanCompleted: { listen: vi.fn().mockResolvedValue(() => {}) },
}));

const editorMock = vi.hoisted(() => ({
  ingestCompleted: vi.fn((p) => ({ ...p, assetUrl: `asset://${p.path}` })),
  ingestWithoutOpening: vi.fn((p) => ({ ...p, assetUrl: `asset://${p.path}` })),
}));

vi.mock("./bindings", () => ({
  commands: commandsMock,
  events: eventsMock,
}));

vi.mock("./editor.svelte", () => ({
  editor: editorMock,
}));

vi.mock("./editorCommands", () => ({
  pickDirectory: vi.fn(),
}));

vi.mock("./captureSound", () => captureSoundMock);

vi.mock("./diagnosticsLog", () => ({
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

const { logError } = await import("./diagnosticsLog");

// The class lives in a .svelte.ts file but its logic is testable here: under
// this file's default `node` environment the module compiles in SSR mode, where
// `$state` is a plain value and `$derived` is computed on read. There is no
// proxy and no reactive tracking, so a test here cannot observe either.
const { CaptureOrchestration } = await import("./captureOrchestration.svelte");
// The settings/shortcut half of the old class now lives in its own store,
// composed as `orchestration.settingsStore` — its own suite is
// settingsState.test.ts; what is asserted through it here is what the capture
// side and the startup sequence read and write.
const { statusLine } = await import("./statusLine.svelte");

const modes: CaptureMode[] = [
  { id: "region", label: "Region", accelerators: ["CommandOrControl+Shift+4"] },
  {
    id: "window",
    label: "Window",
    accelerators: ["CommandOrControl+Shift+W", "CommandOrControl+Alt+W"],
  },
  { id: "screen", label: "Screen", accelerators: ["CommandOrControl+Shift+S"] },
  { id: "screen-delay", label: "Delayed screen", accelerators: [] },
  { id: "screen-pick", label: "Pick display", accelerators: ["CommandOrControl+Shift+Alt+S"] },
  { id: "qr", label: "Scan QR", accelerators: ["CommandOrControl+Shift+Alt+R"] },
];

function status(accelerator: string, mode: string, state: "registered" | "failed"): ShortcutStatus {
  return { accelerator, mode, state, error: null };
}

function keyEvent(fields: {
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}): KeyboardEvent {
  return {
    code: fields.code,
    ctrlKey: fields.ctrlKey ?? false,
    metaKey: fields.metaKey ?? false,
    altKey: fields.altKey ?? false,
    shiftKey: fields.shiftKey ?? false,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent;
}

function sanitize(overrides: Record<string, string[]>): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [mode, accelerators] of Object.entries(overrides)) {
    if (accelerators.length === 0) {
      result[mode] = [];
      continue;
    }
    const kept = accelerators.map((a) => a.trim()).filter((a) => a.length > 0);
    if (kept.length > 0) result[mode] = kept;
  }
  return result;
}

function commandOrControl(o: InstanceType<typeof CaptureOrchestration>) {
  return o.isMac ? { metaKey: true } : { ctrlKey: true };
}

beforeEach(() => {
  vi.clearAllMocks();
  // The status line is a module singleton shared by every orchestrator, so a
  // message left by the previous test would satisfy a `toContain` here.
  statusLine.set("");
  settingsHolder.current = {
    saveDirectory: null,
    copyToClipboard: false,
    playCaptureSound: false,
    autoOpenEditor: true,
    bringToFrontOnHotkeyCapture: false,
    shortcutOverrides: {},
  };
  commandsMock.appStatus.mockResolvedValue("ready");
  commandsMock.listCaptureModes.mockResolvedValue(modes);
  commandsMock.shortcutStatus.mockResolvedValue([]);
  commandsMock.effectiveShortcutAccelerators.mockResolvedValue({
    region: ["CommandOrControl+Shift+4"],
    window: ["CommandOrControl+Shift+W", "CommandOrControl+Alt+W"],
    screen: ["CommandOrControl+Shift+S"],
  });
  commandsMock.getSettings.mockResolvedValue(settingsHolder.current);
  commandsMock.updateSettings.mockImplementation(async (s: CaptureSettings) => {
    // Mirrors Rust's `sanitize_settings`: blank entries are dropped and a mode
    // whose entries were all blank disappears. A fake that echoed the payload
    // back verbatim would let a draft/stored mismatch pass unnoticed.
    settingsHolder.current = { ...s, shortcutOverrides: sanitize(s.shortcutOverrides ?? {}) };
    return { status: "ok", data: settingsHolder.current };
  });
  commandsMock.autostartEnabled.mockResolvedValue({ status: "ok", data: false });
  commandsMock.takeStartupCapture.mockResolvedValue(null);
});

describe("startup", () => {
  it("checks access before a Mac shortcut and remembers Later across launches", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
    });
    let resolve!: (granted: boolean) => void;
    commandsMock.screenRecordingAccess.mockResolvedValue(false).mockReturnValueOnce(
      new Promise<boolean>((done) => {
        resolve = done;
      }),
    );
    const first = new CaptureOrchestration();
    vi.spyOn(first, "isMac", "get").mockReturnValue(true);
    const stop = first.setup();
    try {
      const shortcut = first.requestCapture("window", "shortcut");
      expect(commandsMock.captureActiveWindow).not.toHaveBeenCalled();
      resolve(false);
      await shortcut;
      expect(first.showRecordingIntro).toBe(true);
      expect(commandsMock.captureActiveWindow).not.toHaveBeenCalled();
      first.finishRecordingIntro();
      expect(first.showRecordingIntro).toBe(false);
      const next = new CaptureOrchestration();
      vi.spyOn(next, "isMac", "get").mockReturnValue(true);
      const close = next.setup();
      try {
        await vi.waitFor(() => expect(next.showScreenRecordingNotice).toBe(true));
        expect(next.showRecordingIntro).toBe(false);
        commandsMock.screenRecordingAccess.mockResolvedValue(true);
        await next.refreshScreenRecordingAccess();
        expect(next.showScreenRecordingNotice).toBe(false);
      } finally {
        close();
      }
    } finally {
      stop();
      vi.unstubAllGlobals();
    }
  });

  it("exposes capture modes and fallback hotkeys only after the terminal listeners attach", async () => {
    let finishAttach!: (stop: () => void) => void;
    eventsMock.captureCancelled.listen.mockReturnValueOnce(
      new Promise((resolve) => {
        finishAttach = resolve;
      }),
    );
    const o = new CaptureOrchestration();
    const cleanup = o.setup();
    await vi.waitFor(() => expect(eventsMock.captureCancelled.listen).toHaveBeenCalledOnce());
    expect(o.captureModes).toEqual([]);
    expect(
      o.handleFallbackShortcut(
        keyEvent({ code: "Digit4", ...commandOrControl(o), shiftKey: true }),
      ),
    ).toBe(false);
    expect(eventsMock.captureShortcut.listen).not.toHaveBeenCalled();
    finishAttach(() => {});
    await vi.waitFor(() => expect(o.captureModes).toEqual(modes));
    expect(eventsMock.captureShortcut.listen).toHaveBeenCalledOnce();
    cleanup();
  });

  it("removes earlier listeners if a later subscription fails", async () => {
    const stop = vi.fn();
    eventsMock.captureCompleted.listen.mockResolvedValueOnce(stop);
    eventsMock.captureCancelled.listen.mockRejectedValueOnce(new Error("subscription refused"));
    const o = new CaptureOrchestration();
    const cleanup = o.setup();
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(o.captureModes).toEqual([]);
    expect(eventsMock.captureShortcut.listen).not.toHaveBeenCalled();
    cleanup();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("disposes a pending subscription that returns after teardown", async () => {
    let finishAttach!: (stop: () => void) => void;
    eventsMock.captureCompleted.listen.mockReturnValueOnce(
      new Promise((resolve) => {
        finishAttach = resolve;
      }),
    );
    const o = new CaptureOrchestration();
    const cleanup = o.setup();
    await vi.waitFor(() => expect(eventsMock.captureCompleted.listen).toHaveBeenCalledOnce());
    cleanup();
    const stop = vi.fn();
    finishAttach(stop);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(eventsMock.captureCancelled.listen).not.toHaveBeenCalled();
    expect(o.captureModes).toEqual([]);
  });

  it("loads the OS autostart state", async () => {
    commandsMock.autostartEnabled.mockResolvedValueOnce({ status: "ok", data: true });
    const o = new CaptureOrchestration();
    const cleanup = o.setup();

    await vi.waitFor(() => {
      expect(o.settingsStore.autostartEnabled).toBe(true);
    });

    cleanup();
  });

  it("surfaces autostart load errors without failing setup", async () => {
    commandsMock.autostartEnabled.mockResolvedValueOnce({
      status: "error",
      error: "startup unavailable",
    });
    const o = new CaptureOrchestration();
    const cleanup = o.setup();

    await vi.waitFor(() => {
      expect(statusLine.message).toContain("startup unavailable");
    });

    cleanup();
  });
});

// `screenpick capture <mode>` on the command line that started the app.
describe("startup capture", () => {
  const windowShot = {
    mode: "window",
    title: "Notes",
    path: "/captures/w.png",
    width: 800,
    height: 600,
  };

  it("runs the requested mode as its shortcut would, once the listeners exist", async () => {
    commandsMock.takeStartupCapture.mockResolvedValue({ mode: "window", fromTray: false });
    commandsMock.captureActiveWindow.mockResolvedValue({ status: "ok", data: windowShot });
    const o = new CaptureOrchestration();
    const cleanup = o.setup();

    await vi.waitFor(() => {
      expect(editorMock.ingestCompleted).toHaveBeenCalledWith(windowShot);
    });

    // The shortcut path captures the active window; the button path would have
    // opened the picker instead.
    expect(commandsMock.captureActiveWindow).toHaveBeenCalledTimes(1);
    expect(commandsMock.startWindowSelection).not.toHaveBeenCalled();
    // Asking before the completion listener exists would lose an overlay
    // capture's result.
    const asked = commandsMock.takeStartupCapture.mock.invocationCallOrder[0];
    for (const event of Object.values(eventsMock)) {
      expect(event.listen.mock.invocationCallOrder[0]).toBeLessThan(asked);
    }
    cleanup();
  });

  it("runs a request from the tray that came before the page was ready", async () => {
    commandsMock.takeStartupCapture.mockResolvedValue({ mode: "window", fromTray: true });
    commandsMock.startWindowSelection.mockResolvedValue({ status: "ok", data: null });
    const o = new CaptureOrchestration();
    const cleanup = o.setup();

    await vi.waitFor(() => {
      expect(commandsMock.startWindowSelection).toHaveBeenCalledTimes(1);
    });
    expect(commandsMock.captureActiveWindow).not.toHaveBeenCalled();
    cleanup();
  });

  it("starts nothing when the command line asked for no capture", async () => {
    const o = new CaptureOrchestration();
    const cleanup = o.setup();

    await vi.waitFor(() => {
      expect(commandsMock.takeStartupCapture).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();

    expect(o.capturePending).toBe(false);
    // A request for the mode `null` would be logged as an unknown mode.
    expect(logError).not.toHaveBeenCalled();
    for (const start of [
      commandsMock.startRegionSelection,
      commandsMock.startWindowSelection,
      commandsMock.startScreenSelection,
      commandsMock.captureScreenUnderCursor,
      commandsMock.captureActiveWindow,
    ]) {
      expect(start).not.toHaveBeenCalled();
    }
    cleanup();
  });

  it("logs a failed request without reporting the shortcut listeners as broken", async () => {
    commandsMock.takeStartupCapture.mockRejectedValue(new Error("ipc down"));
    const o = new CaptureOrchestration();
    const cleanup = o.setup();

    await vi.waitFor(() => {
      expect(logError).toHaveBeenCalledWith(expect.stringContaining("ipc down"));
    });

    expect(o.settingsStore.shortcutStatus).not.toBe("Shortcut listener failed");
    expect(o.capturePending).toBe(false);
    cleanup();
  });
});

describe("activeAccelerator", () => {
  it("returns the registered accelerator for a mode", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.registrations = [status("Cmd+Shift+4", "region", "registered")];
    expect(o.activeAccelerator(modes[0])).toBe("Cmd+Shift+4");
  });

  it("falls back to the first declared accelerator when registrations are empty", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.registrations = [];
    expect(o.activeAccelerator(modes[0])).toBe("CommandOrControl+Shift+4");
  });

  it("shows a settled disabled state when every shortcut is disabled", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.loadStatusSnapshot([], Object.fromEntries(modes.map((mode) => [mode.id, []])));
    for (const mode of modes) expect(o.activeAccelerator(mode)).toBeNull();
    expect(o.settingsStore.shortcutStatus).toBe("No shortcuts enabled");
  });

  it("returns null when registrations exist but the mode has none registered", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.registrations = [status("Cmd+Shift+W", "window", "registered")];
    expect(o.activeAccelerator(modes[0])).toBeNull();
  });
});

// The gate itself (a save refused before `get_settings` has answered) is
// asserted in settingsState.test.ts. This is its control from the outside: the
// startup sequence must actually open it, or the gate would read as a fix while
// quietly making every settings change inert.
describe("settings-load gate", () => {
  it("opens once setup has loaded the stored settings", async () => {
    settingsHolder.current = { ...settingsHolder.current, saveDirectory: "/stored/captures" };
    commandsMock.getSettings.mockResolvedValue(settingsHolder.current);
    const o = new CaptureOrchestration();
    const cleanup = o.setup();
    await vi.waitFor(() => {
      expect(o.settingsStore.settingsLoaded).toBe(true);
    });

    await o.settingsStore.toggleSetting("autoOpenEditor");

    expect(commandsMock.updateSettings).toHaveBeenCalledTimes(1);
    expect(settingsHolder.current.saveDirectory).toBe("/stored/captures");
    cleanup();
  });
});

// The tray menu starts the same captures as the shortcuts and buttons do.
describe("tray capture", () => {
  const chosen = async (mode: string) => {
    const o = new CaptureOrchestration();
    const cleanup = o.setup();
    await vi.waitFor(() => {
      expect(commandsMock.takeStartupCapture).toHaveBeenCalledTimes(1);
    });
    const click = eventsMock.trayCapture.listen.mock.calls[0][0] as (event: {
      payload: string;
    }) => void;
    click({ payload: mode });
    await vi.waitFor(() => {
      expect(o.capturePending).toBe(true);
    });
    return { o, cleanup };
  };

  it.each([
    ["region", "startRegionSelection"],
    // Not the active window: the click in the menu took the foreground from it.
    ["window", "startWindowSelection"],
    // Like the shortcut, without a picker.
    ["screen", "captureScreenUnderCursor"],
  ] as const)("%s runs %s", async (mode, command) => {
    const starts = [
      "startRegionSelection",
      "startWindowSelection",
      "captureActiveWindow",
      "startScreenSelection",
      "captureScreenUnderCursor",
    ] as const;
    for (const start of starts) {
      commandsMock[start].mockResolvedValue({ status: "ok", data: null });
    }
    const { cleanup } = await chosen(mode);

    expect(commandsMock[command]).toHaveBeenCalledTimes(1);
    for (const start of starts.filter((other) => other !== command)) {
      expect(commandsMock[start]).not.toHaveBeenCalled();
    }
    cleanup();
  });

  it("is ignored while another capture runs", async () => {
    commandsMock.startRegionSelection.mockResolvedValue({ status: "ok", data: null });
    const { o, cleanup } = await chosen("region");
    await o.requestCapture("window", "tray");
    expect(commandsMock.startWindowSelection).not.toHaveBeenCalled();
    cleanup();
  });
});

describe("requestCapture", () => {
  it("stops a scrolling region by its own id on a second region shortcut", async () => {
    const o = new CaptureOrchestration();
    commandsMock.startScrollingRegion.mockResolvedValue({ status: "ok", data: null });
    await o.requestCapture("region", "button", true);
    expect(o.scrolling).toBe(true);
    expect(commandsMock.startScrollingRegion).toHaveBeenCalledOnce();
    await o.requestCapture("window", "shortcut");
    expect(commandsMock.stopScrollingRegion).not.toHaveBeenCalled();
    await o.requestCapture("region", "shortcut");
    expect(commandsMock.stopScrollingRegion).toHaveBeenCalledWith(
      commandsMock.startScrollingRegion.mock.calls[0][0],
    );
    expect(commandsMock.startRegionSelection).not.toHaveBeenCalled();
    expect(o.capturePending).toBe(true);
  });
  it("dispatches to the right Tauri command per mode", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    commandsMock.startRegionSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startWindowSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startScreenSelection.mockResolvedValue({ status: "ok", data: null });

    await o.requestCapture("region", "button");
    expect(commandsMock.startRegionSelection).toHaveBeenCalledOnce();

    o.capturePending = false;
    await o.requestCapture("window", "button");
    expect(commandsMock.startWindowSelection).toHaveBeenCalledOnce();

    o.capturePending = false;
    await o.requestCapture("screen", "button");
    expect(commandsMock.startScreenSelection).toHaveBeenCalledOnce();
  });

  it("captures the display under the cursor (not the picker) for a screen hotkey", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    commandsMock.captureScreenUnderCursor.mockResolvedValue({ status: "ok", data: null });

    await o.requestCapture("screen", "shortcut");

    expect(commandsMock.captureScreenUnderCursor).toHaveBeenCalledOnce();
    expect(commandsMock.startScreenSelection).not.toHaveBeenCalled();
  });

  it("opens the picker for the dedicated screen-pick hotkey", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    commandsMock.startScreenSelection.mockResolvedValue({ status: "ok", data: null });

    await o.requestCapture("screen-pick", "shortcut");

    expect(commandsMock.startScreenSelection).toHaveBeenCalledOnce();
    expect(commandsMock.captureScreenUnderCursor).not.toHaveBeenCalled();
  });

  it("captures the active window (not the picker) for a window hotkey", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    commandsMock.captureActiveWindow.mockResolvedValue({
      status: "ok",
      data: { mode: "window", title: "Editor", path: "/tmp/w.png", width: 800, height: 600 },
    });

    await o.requestCapture("window", "shortcut");

    expect(commandsMock.captureActiveWindow).toHaveBeenCalledOnce();
    expect(commandsMock.startWindowSelection).not.toHaveBeenCalled();
    expect(editorMock.ingestCompleted).toHaveBeenCalledOnce();
  });

  it("plays the capture sound for a hotkey capture only when enabled", async () => {
    const result = {
      status: "ok" as const,
      data: { mode: "window", title: "W", path: "/w.png", width: 10, height: 10 },
    };
    commandsMock.captureActiveWindow.mockResolvedValue(result);

    const off = new CaptureOrchestration();
    off.captureModes = modes;
    await off.requestCapture("window", "shortcut");
    expect(captureSoundMock.playCaptureSound).not.toHaveBeenCalled();

    const on = new CaptureOrchestration();
    on.captureModes = modes;
    on.settingsStore.settings = { ...on.settingsStore.settings, playCaptureSound: true };
    await on.requestCapture("window", "shortcut");
    expect(captureSoundMock.playCaptureSound).toHaveBeenCalledOnce();
  });

  // The copy after a capture is fire-and-forget. Both ways it can fail have to
  // end in the status line: an error result, and an IPC call that rejects.
  it.each([
    ["returns an error", () => Promise.resolve({ status: "error" as const, error: "busy" })],
    ["rejects", () => Promise.reject(new Error("ipc down"))],
  ])("reports a failed copy to the clipboard when the command %s", async (_name, outcome) => {
    commandsMock.captureActiveWindow.mockResolvedValue({
      status: "ok",
      data: { mode: "window", title: "Notes", path: "/w.png", width: 10, height: 10 },
    });
    commandsMock.copyImageToClipboard.mockImplementationOnce(outcome);
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.settings = { ...o.settingsStore.settings, copyToClipboard: true };

    await o.requestCapture("window", "shortcut");

    await vi.waitFor(() => {
      expect(statusLine.message).toBe("Notes saved but copy to clipboard failed.");
    });
  });

  it("no-ops while a capture is already pending", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.capturePending = true;
    await o.requestCapture("region", "button");
    expect(commandsMock.startRegionSelection).not.toHaveBeenCalled();
  });

  // The mode id crosses the IPC boundary as a plain string, so nothing in the
  // typed contract catches a mode Rust lists and the dispatch table lacks. It
  // used to land in a silent else: no command, no error, no log — a control
  // that did nothing. Assert every mode the backend reports is dispatchable.
  it("dispatches every mode the backend lists", async () => {
    commandsMock.startRegionSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startWindowSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startScreenSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startQrScan.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startDelayedScreenCapture.mockResolvedValue({ status: "ok", data: null });

    expect(modes.map((mode) => mode.id)).toEqual(nativeModes);
    for (const mode of modes) {
      const o = new CaptureOrchestration();
      o.captureModes = modes;
      await o.requestCapture(mode.id, "button");
      expect(o.capturePending, mode.id).toBe(true);
    }

    expect(logError).not.toHaveBeenCalled();
  });

  // A scan ends with QrScanCompleted instead of CaptureCompleted: the result
  // goes to the QR panel, never into the editor or Recent, and the pending
  // flag must still drop or every capture button stays disabled.
  it("starts a QR scan and hands its result to the QR panel, not the editor", async () => {
    const { qrReader } = await import("./qrReader.svelte");
    qrReader.dismiss();
    commandsMock.startQrScan.mockResolvedValue({ status: "ok", data: null });
    const o = new CaptureOrchestration();
    const teardown = o.setup();
    await vi.waitFor(() => expect(eventsMock.qrScanCompleted.listen).toHaveBeenCalledOnce());
    const onScan = eventsMock.qrScanCompleted.listen.mock.calls[0][0] as (event: {
      payload: unknown;
    }) => void;

    await o.requestCapture("qr", "shortcut");
    expect(commandsMock.startQrScan).toHaveBeenCalledOnce();
    expect(commandsMock.startRegionSelection).not.toHaveBeenCalled();
    expect(o.capturePending).toBe(true);

    const result = { codes: [{ text: "https://example.com", isUrl: true }], copied: true };
    const id = commandsMock.startQrScan.mock.calls[0][0] as number;
    onScan({ payload: [id - 1, result] });
    expect(o.capturePending).toBe(true);
    expect(qrReader.result).toBeNull();
    onScan({ payload: [id, result] });

    expect(o.capturePending).toBe(false);
    expect(qrReader.result).toEqual(result);
    expect(statusLine.message).toBe("QR code read and copied to the clipboard.");
    expect(editorMock.ingestCompleted).not.toHaveBeenCalled();
    expect(editorMock.ingestWithoutOpening).not.toHaveBeenCalled();
    teardown();
    qrReader.dismiss();
  });

  it("cancels a running countdown when the delayed capture is requested again", async () => {
    commandsMock.startDelayedScreenCapture.mockResolvedValue({ status: "ok", data: null });
    commandsMock.cancelDelayedCapture.mockResolvedValue({ status: "ok", data: null });
    const o = new CaptureOrchestration();
    const teardown = o.setup();
    await vi.waitFor(() => expect(o.captureModes).toEqual(modes));
    expect(o.countdownRunning).toBe(false);

    await o.requestCapture("screen-delay", "shortcut");
    const id = commandsMock.startDelayedScreenCapture.mock.calls[0][0] as number;
    expect(commandsMock.startDelayedScreenCapture).toHaveBeenLastCalledWith(id, true);
    expect(o.countdownRunning).toBe(true);

    // Another mode neither starts nor ends anything.
    await o.requestCapture("region", "shortcut");
    expect(commandsMock.startRegionSelection).not.toHaveBeenCalled();
    expect(commandsMock.cancelDelayedCapture).not.toHaveBeenCalled();

    await o.requestCapture("screen-delay", "shortcut");
    expect(commandsMock.startDelayedScreenCapture).toHaveBeenCalledOnce();
    expect(commandsMock.cancelDelayedCapture).toHaveBeenCalledOnce();
    // Still pending until Rust has put the window back and says so.
    expect(o.capturePending).toBe(true);
    const onCancelled = eventsMock.captureCancelled.listen.mock.calls[0][0] as (event: {
      payload: unknown;
    }) => void;
    onCancelled({ payload: [id, "Delayed capture cancelled."] });
    expect(o.countdownRunning).toBe(false);
    expect(statusLine.message).toBe("Delayed capture cancelled.");

    await o.requestCapture("screen-delay", "button");
    expect(commandsMock.startDelayedScreenCapture).toHaveBeenLastCalledWith(id + 1, false);
    teardown();
  });

  it("does not cancel another capture when the delayed one is requested", async () => {
    commandsMock.startRegionSelection.mockResolvedValue({ status: "ok", data: null });
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    await o.requestCapture("region", "button");
    await o.requestCapture("screen-delay", "shortcut");
    expect(commandsMock.cancelDelayedCapture).not.toHaveBeenCalled();
    expect(commandsMock.startDelayedScreenCapture).not.toHaveBeenCalled();
  });

  it("takes a held in-app shortcut as one request", async () => {
    commandsMock.startDelayedScreenCapture.mockResolvedValue({ status: "ok", data: null });
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.effectiveAccelerators = { "screen-delay": ["CommandOrControl+Shift+9"] };
    const press = keyEvent({ code: "Digit9", shiftKey: true, ...commandOrControl(o) });
    expect(o.handleFallbackShortcut(press)).toBe(true);
    await vi.waitFor(() => expect(o.countdownRunning).toBe(true));
    expect(o.handleFallbackShortcut({ ...press, repeat: true })).toBe(true);
    expect(commandsMock.cancelDelayedCapture).not.toHaveBeenCalled();
  });

  it("logs and clears pending for a mode id with no dispatch entry", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = [...modes, { id: "hologram", label: "Hologram", accelerators: [] }];

    await o.requestCapture("hologram", "button");

    expect(logError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logError).mock.calls[0][0]).toContain("hologram");
    expect(statusLine.message).toContain("hologram");
    expect(o.capturePending).toBe(false);
    expect(commandsMock.startRegionSelection).not.toHaveBeenCalled();
    expect(commandsMock.startWindowSelection).not.toHaveBeenCalled();
    expect(commandsMock.startScreenSelection).not.toHaveBeenCalled();
  });
});

describe("fallback shortcuts", () => {
  it("does not fire a default accelerator disabled by shortcut overrides", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.appliedSettings = {
      ...o.settingsStore.appliedSettings,
      shortcutOverrides: { region: [] },
    };
    o.settingsStore.effectiveAccelerators = { region: [], window: [], screen: [] };
    const event = keyEvent({
      code: "Digit4",
      ...commandOrControl(o),
      shiftKey: true,
    });

    expect(o.handleFallbackShortcut(event)).toBe(false);
    expect(commandsMock.startRegionSelection).not.toHaveBeenCalled();
  });

  it("fires an unregistered custom accelerator as an in-app fallback", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.appliedSettings = {
      ...o.settingsStore.appliedSettings,
      shortcutOverrides: { region: ["CommandOrControl+Shift+R"] },
    };
    o.settingsStore.effectiveAccelerators = {
      region: ["CommandOrControl+Shift+R"],
      window: [],
      screen: [],
    };
    const event = keyEvent({
      code: "KeyR",
      ...commandOrControl(o),
      shiftKey: true,
    });

    expect(o.handleFallbackShortcut(event)).toBe(true);
    expect(commandsMock.startRegionSelection).toHaveBeenCalledOnce();
  });

  // Each event differs from the accelerator in one modifier only, so Ctrl and
  // Meta are checked apart: the other key of the pair held as well, and the
  // required key missing. The per-modifier table is in shortcutRecording.test.ts.
  it.each([
    ["the other of Ctrl and Meta held as well", { ctrlKey: true, metaKey: true }],
    ["neither Ctrl nor Meta held", { ctrlKey: false, metaKey: false }],
  ])("does not fire the fallback with %s", (_name, modifiers) => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.registrations = [status("CommandOrControl+Shift+S", "screen", "failed")];
    const event = keyEvent({ code: "KeyS", ...modifiers, shiftKey: true });

    expect(o.handleFallbackShortcut(event)).toBe(false);
    expect(commandsMock.captureScreenUnderCursor).not.toHaveBeenCalled();
    expect(commandsMock.startScreenSelection).not.toHaveBeenCalled();
  });

  it("fires the fallback when the modifiers agree", () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    o.settingsStore.registrations = [status("CommandOrControl+Shift+S", "screen", "failed")];
    const event = keyEvent({ code: "KeyS", ...commandOrControl(o), shiftKey: true });

    expect(o.handleFallbackShortcut(event)).toBe(true);
  });
});

describe("capture watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores an old start failure after a watchdog retry", async () => {
    const first = Promise.withResolvers<never>();
    commandsMock.startRegionSelection
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ status: "ok", data: null });
    const o = new CaptureOrchestration();
    const old = o.requestCapture("region", "button");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(o.capturePending).toBe(false);
    await o.requestCapture("region", "button");
    first.reject(new Error("late"));
    await old;
    expect(o.capturePending).toBe(true);
    expect(statusLine.message).not.toBe("late");
  });

  it("keeps the retry pending across a late event and cancel reply", async () => {
    const o = new CaptureOrchestration();
    const teardown = o.setup();
    await vi.waitFor(() => expect(eventsMock.qrScanCompleted.listen).toHaveBeenCalledOnce());
    const cancel = Promise.withResolvers<null>();
    commandsMock.cancelRegionSelection.mockReturnValueOnce(cancel.promise);
    commandsMock.startRegionSelection.mockResolvedValue({ status: "ok", data: null });
    const cancelled = eventsMock.captureCancelled.listen.mock.calls[0][0] as (event: {
      payload: unknown;
    }) => void;
    const completed = eventsMock.captureCompleted.listen.mock.calls[0][0] as (event: {
      payload: unknown;
    }) => void;
    await o.requestCapture("region", "button");
    const id = commandsMock.startRegionSelection.mock.calls[0][0] as number;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commandsMock.cancelRegionSelection).toHaveBeenCalledOnce();
    cancelled({ payload: [id, "timeout"] });
    expect(o.capturePending).toBe(false);
    await o.requestCapture("region", "button");
    cancel.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.capturePending).toBe(true);
    cancelled({ payload: [id, "late"] });
    completed({ payload: [id, { path: "old" }] });
    expect(editorMock.ingestCompleted).not.toHaveBeenCalled();
    expect(o.capturePending).toBe(true);
    const retry = commandsMock.startRegionSelection.mock.calls[1][0] as number;
    completed({ payload: [retry, { path: "new" }] });
    expect(editorMock.ingestCompleted).toHaveBeenCalledExactlyOnceWith({ path: "new" });
    expect(o.capturePending).toBe(false);
    teardown();
  });

  // Regression: `screen-pick` used to fall through `#cancelPendingCapture`'s
  // mode if/else (it only handled region/window/screen), so a wedged
  // display-picker overlay recovered the local UI but never told Rust to
  // cancel the still-recorded `ScreenPickerSession` — the overlay windows and
  // hidden main window were stranded. Assert the watchdog now routes
  // screen-pick through the same cancel_screen_selection command as screen.
  it("cancels a wedged screen-pick session after the watchdog timeout", async () => {
    const o = new CaptureOrchestration();
    o.captureModes = modes;
    commandsMock.startScreenSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.cancelScreenSelection.mockResolvedValue({ status: "ok", data: null });

    await o.requestCapture("screen-pick", "shortcut");
    expect(o.capturePending).toBe(true);
    expect(commandsMock.cancelScreenSelection).not.toHaveBeenCalled();

    // CAPTURE_WATCHDOG_MS is 60_000 and not exported; advancing well past it
    // is equivalent and avoids the test drifting silently if the constant
    // changes without this file noticing.
    await vi.advanceTimersByTimeAsync(60_000);

    expect(commandsMock.cancelScreenSelection).toHaveBeenCalledOnce();
    expect(o.capturePending).toBe(false);
  });

  // Start and cancel now come from one table, so the pairing is worth asserting
  // per mode: a wrong cancel command leaves the Rust session recorded and its
  // overlay on screen while the local UI reports itself recovered.
  it("cancels each mode through that mode's own cancel command", async () => {
    commandsMock.startRegionSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.startWindowSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.cancelRegionSelection.mockResolvedValue({ status: "ok", data: null });
    commandsMock.cancelWindowSelection.mockResolvedValue({ status: "ok", data: null });

    const region = new CaptureOrchestration();
    region.captureModes = modes;
    await region.requestCapture("region", "button");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commandsMock.cancelRegionSelection).toHaveBeenCalledOnce();
    expect(commandsMock.cancelWindowSelection).not.toHaveBeenCalled();
    expect(commandsMock.cancelScreenSelection).not.toHaveBeenCalled();

    const window = new CaptureOrchestration();
    window.captureModes = modes;
    await window.requestCapture("window", "button");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commandsMock.cancelWindowSelection).toHaveBeenCalledOnce();
    expect(commandsMock.cancelRegionSelection).toHaveBeenCalledOnce();
    expect(commandsMock.cancelScreenSelection).not.toHaveBeenCalled();

    // The QR scan runs on the region overlay, so it is cancelled as one.
    commandsMock.startQrScan.mockResolvedValue({ status: "ok", data: null });
    const qr = new CaptureOrchestration();
    qr.captureModes = modes;
    await qr.requestCapture("qr", "button");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commandsMock.cancelRegionSelection).toHaveBeenCalledTimes(2);
    expect(commandsMock.cancelWindowSelection).toHaveBeenCalledOnce();
    expect(qr.capturePending).toBe(false);

    commandsMock.startDelayedScreenCapture.mockResolvedValue({ status: "ok", data: null });
    commandsMock.cancelDelayedCapture.mockResolvedValue({ status: "ok", data: null });
    const delayed = new CaptureOrchestration();
    delayed.captureModes = modes;
    await delayed.requestCapture("screen-delay", "button");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(commandsMock.cancelDelayedCapture).toHaveBeenCalledOnce();
    expect(commandsMock.cancelScreenSelection).not.toHaveBeenCalled();
    expect(delayed.capturePending).toBe(false);
  });
});

describe("failedShortcuts derived", () => {
  it("hides failures once the user dismisses the banner", () => {
    const o = new CaptureOrchestration();
    o.settingsStore.shortcutStatusByKey = {
      "Cmd+Shift+4:region": status("Cmd+Shift+4", "region", "failed"),
    };
    expect(o.failedShortcuts.length).toBe(1);
    o.dismissShortcutConflicts();
    expect(o.failedShortcuts.length).toBe(0);
  });
});
