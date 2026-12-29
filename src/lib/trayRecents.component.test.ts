// @vitest-environment jsdom
//
// The Recent submenu of the tray icon, on the real main page.
import { clearMocks, mockConvertFileSrc } from "@tauri-apps/api/mocks";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Page from "../routes/+page.svelte";
import { commands, events, type TrayRecent } from "./bindings";
import { capture as orchestration } from "./captureOrchestration.svelte";
import { logWarn } from "./diagnosticsLog";
import { editor, type RecentCapture } from "./editor.svelte";
import { statusLine } from "./statusLine.svelte";
import { TRAY_RECENT_LIMIT, trayRecentEntries, TrayRecents } from "./trayRecents";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

const capture = (name: string, more: Partial<RecentCapture> = {}): RecentCapture => ({
  mode: "region",
  title: `Region - ${name}`,
  path: `/captures/${name}.png`,
  width: 300,
  height: 200,
  assetUrl: `asset://${name}.png`,
  ...more,
});

const ok = { status: "ok", data: null } as const;
let sent: TrayRecent[][];

beforeEach(() => {
  mockConvertFileSrc("windows");
  sent = [];
  vi.spyOn(commands, "setTrayRecents").mockImplementation((entries) => {
    sent.push(entries);
    return Promise.resolve(ok);
  });
});

afterEach(() => {
  cleanup();
  for (const recent of [...editor.recentCaptures]) editor.closeDocument(recent);
  vi.restoreAllMocks();
  vi.mocked(logWarn).mockClear();
  clearMocks();
});

describe("the main page", () => {
  let click: (key: string) => void;

  beforeEach(async () => {
    vi.spyOn(orchestration, "setup").mockReturnValue(() => {});
    vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
    vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
    vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
    vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
    vi.spyOn(commands, "createDocument").mockResolvedValue({ status: "error", error: "no disk" });
    vi.spyOn(events.trayRecentOpened, "listen").mockImplementation((handler) => {
      click = (key) => void handler({ event: "tray-recent-opened", id: 0, payload: key });
      return Promise.resolve(() => {});
    });
    render(Page);
    await tick();
  });

  const settled = async () => {
    await tick();
    await new Promise((resolve) => setTimeout(resolve));
  };

  it("sends the list when a capture is added and when one is closed", async () => {
    editor.ingestCompleted(capture("one"));
    await settled();
    editor.ingestCompleted(capture("two"));
    await settled();
    expect(sent.at(-1)?.map((entry) => entry.key)).toEqual([
      "/captures/two.png",
      "/captures/one.png",
    ]);

    editor.closeDocument(editor.recentCaptures[0]);
    await settled();
    expect(sent.at(-1)?.map((entry) => entry.key)).toEqual(["/captures/one.png"]);
    editor.closeDocument(editor.recentCaptures[0]);
    await settled();
    // An empty list, for which Rust shows a disabled entry.
    expect(sent.at(-1)).toEqual([]);
  });

  it("opens the clicked capture in the editor", async () => {
    editor.ingestCompleted(capture("one"));
    editor.ingestCompleted(capture("two"));
    await settled();
    expect(editor.currentCapture?.path).toBe("/captures/two.png");

    click("/captures/one.png");
    await settled();
    expect(editor.currentCapture?.path).toBe("/captures/one.png");
  });

  it("says so when the clicked capture is gone, and keeps the open one", async () => {
    editor.ingestCompleted(capture("one"));
    await settled();
    click("/captures/closed.png");
    await settled();
    expect(editor.currentCapture?.path).toBe("/captures/one.png");
    expect(statusLine.message).toBe("This capture is no longer in the Recent list.");
  });
});

describe("the entries", () => {
  it("carry the document id, a number, the size and the title", () => {
    expect(
      trayRecentEntries([
        capture("one", { documentId: "id-1", dirty: true }),
        capture("two", { width: 1920, height: 1080 }),
      ]),
    ).toEqual([
      { key: "id-1", label: "1. 300 × 200, edited - Region - one" },
      { key: "/captures/two.png", label: "2. 1920 × 1080 - Region - two" },
    ]);
  });

  it("stop at the limit Rust shows", () => {
    const many = Array.from({ length: 14 }, (_, index) => capture(String(index)));
    expect(trayRecentEntries(many)).toHaveLength(TRAY_RECENT_LIMIT);
  });
});

describe("sending", () => {
  const list = (key: string) => [{ key, label: key }];

  it("sends an unchanged list once", async () => {
    const recents = new TrayRecents();
    await recents.show(list("a"));
    await recents.show(list("a"));
    expect(sent).toEqual([list("a")]);
  });

  it("waits for the running call and then sends only the latest list", async () => {
    const waiting: (() => void)[] = [];
    vi.mocked(commands.setTrayRecents).mockImplementation((entries) => {
      sent.push(entries);
      return new Promise((resolve) => waiting.push(() => resolve(ok)));
    });
    const recents = new TrayRecents();
    const first = recents.show(list("a"));
    void recents.show(list("b"));
    void recents.show(list("c"));
    expect(sent).toEqual([list("a")]);
    waiting.shift()!();
    await vi.waitFor(() => expect(sent).toEqual([list("a"), list("c")]));
    waiting.shift()!();
    await first;
    expect(sent).toHaveLength(2);
  });

  it("logs a failure and tries again with the next change", async () => {
    vi.mocked(commands.setTrayRecents).mockResolvedValueOnce({ status: "error", error: "no menu" });
    const recents = new TrayRecents();
    await recents.show(list("a"));
    expect(logWarn).toHaveBeenCalledTimes(1);
    await recents.show(list("a"));
    expect(sent).toEqual([list("a")]);
  });

  it("sends the list that came in while a call failed", async () => {
    vi.mocked(commands.setTrayRecents).mockRejectedValueOnce(new Error("busy"));
    const recents = new TrayRecents();
    const first = recents.show(list("a"));
    void recents.show(list("b"));
    await first;
    expect(sent).toEqual([list("b")]);
  });

  it("finds a capture by its path while it has just got its document id", () => {
    let click: (key: string) => void = () => {};
    vi.spyOn(events.trayRecentOpened, "listen").mockImplementation((handler) => {
      click = (key) => void handler({ event: "", id: 0, payload: key });
      return Promise.resolve(() => {});
    });
    const open = vi.fn();
    const one = capture("one", { documentId: "id-1" });
    new TrayRecents().listen(() => [one], open);
    click("id-1");
    click("/captures/one.png");
    click("id-2");
    expect(open.mock.calls).toEqual([[one], [one], [null]]);
  });
});
