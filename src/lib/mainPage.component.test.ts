// @vitest-environment jsdom
//
// The wiring of the main page: the Recent cards with their pointer gestures,
// selection and menu, the tool rail and the keys. What the actions do is tested
// at EditorState; here it counts which one is called, and when.
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import Page from "../routes/+page.svelte";
import { commands, events } from "./bindings";
import { capture as orchestration } from "./captureOrchestration.svelte";
import { editor, type RecentCapture } from "./editor.svelte";
import { confirmDiscard } from "./editorCommands";
import { statusLine } from "./statusLine.svelte";
import { textReader } from "./textReader.svelte";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));
vi.mock("./dragPreview", () => ({ dragPreviewDataUrl: () => "data:image/png;base64," }));
vi.mock("./editorCommands", async (original) => ({
  ...(await original<typeof import("./editorCommands")>()),
  confirmDiscard: vi.fn(),
}));

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
});

beforeEach(async () => {
  mockConvertFileSrc("windows");
  vi.spyOn(events.documentOpenRequested, "listen").mockResolvedValue(() => {});
  vi.spyOn(commands, "takeLaunchDocument").mockResolvedValue(null);
  vi.spyOn(orchestration, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  vi.spyOn(commands, "canReadText").mockResolvedValue(true);
  vi.spyOn(commands, "setTrayRecents").mockResolvedValue({ status: "ok", data: null });
  vi.spyOn(commands, "createDocument").mockResolvedValue({ status: "error", error: "no disk" });
  // The newest is first in the list: three, two, one.
  for (const name of ["one", "two", "three"])
    editor.ingestCompleted({
      mode: "region",
      title: name,
      path: `/captures/${name}.png`,
      width: 100,
      height: 80,
    });
  statusLine.set("");
  render(Page);
  await tick();
});

afterEach(() => {
  cleanup();
  for (const recent of [...editor.recentCaptures]) editor.closeDocument(recent);
  vi.restoreAllMocks();
  clearMocks();
});

const card = (title: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".recent-item")].find(
    (entry) => entry.querySelector("strong")!.textContent === title,
  )!;
const selected = () =>
  [...document.querySelectorAll(".recent-item.selected strong")].map((entry) => entry.textContent);
const readTextButton = () =>
  document.querySelector<HTMLButtonElement>("button[title^='Copy the text']");
const status = () => document.querySelector(".status-message")!.textContent.trim();
const titles = (captures: RecentCapture[]) => captures.map((entry) => entry.title);

function pointer(
  type: string,
  target: EventTarget,
  x: number,
  y: number,
  init: MouseEventInit = {},
  pointerId = 7,
) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, ...init });
  Object.assign(event, { pointerId, isPrimary: true });
  target.dispatchEvent(event);
}
const press = (target: EventTarget, init = {}) =>
  pointer("pointerdown", target, 10, 10, { buttons: 1, ...init });
const move = (target: EventTarget, x: number, y: number, init = {}) =>
  pointer("pointermove", target, x, y, { buttons: 1, ...init });

describe("dragging a Recent card out", () => {
  type Drag = {
    captures: RecentCapture[];
    signal: AbortSignal;
    finish: (e: string | null) => void;
  };
  let drags: Drag[];

  beforeEach(() => {
    drags = [];
    vi.spyOn(editor, "dragCaptures").mockImplementation(
      (captures, _preview, signal) =>
        new Promise((finish) => drags.push({ captures, signal, finish })),
    );
  });

  async function startDrag(title = "two") {
    press(card(title));
    move(card(title), 30, 10);
    await tick();
    expect(drags).toHaveLength(1);
    return drags[0];
  }

  it("starts once, after five pixels, and says what to wait for", async () => {
    press(card("two"));
    move(card("two"), 13, 13);
    expect(drags).toHaveLength(0);
    move(card("two"), 15, 10);
    move(card("two"), 60, 10);
    await tick();
    expect(drags).toHaveLength(1);
    expect(titles(drags[0].captures)).toEqual(["two"]);
    expect(drags[0].signal.aborted).toBe(false);
    expect(status()).toBe("Drop the PNG when the drag preview appears.");
  });

  // The file is still being written. Letting go now must not start a drag of the
  // system that nobody holds.
  it.each([
    ["released", () => pointer("pointerup", window, 30, 10)],
    ["cancelled", () => pointer("pointercancel", window, 30, 10)],
    ["lost", () => pointer("lostpointercapture", card("two"), 30, 10)],
  ])("is called off when the pointer is %s", async (_name, end) => {
    const drag = await startDrag();
    end();
    await tick();
    expect(drag.signal.aborted).toBe(true);
    expect(status()).toBe("");
  });

  it("is called off when the window loses the focus", async () => {
    const drag = await startDrag();
    window.dispatchEvent(new FocusEvent("blur"));
    expect(drag.signal.aborted).toBe(true);
  });

  it("goes on when another pointer is released", async () => {
    const drag = await startDrag();
    pointer("pointerup", window, 30, 10, {}, 8);
    expect(drag.signal.aborted).toBe(false);
  });

  it("does not start when the pointer was released before it moved", async () => {
    press(card("two"));
    pointer("pointerup", window, 10, 10);
    move(card("two"), 60, 10);
    await tick();
    expect(drags).toHaveLength(0);
  });

  it("does not start without the button held, or with another button", async () => {
    press(card("two"));
    move(card("two"), 60, 10, { buttons: 0 });
    pointer("pointerup", window, 10, 10);
    press(card("two"), { button: 2, buttons: 2 });
    move(card("two"), 60, 10, { buttons: 2 });
    await tick();
    expect(drags).toHaveLength(0);
  });

  it("takes the selected cards, in the order of the list", async () => {
    await fireEvent.click(card("one"), { ctrlKey: true });
    await fireEvent.click(card("three"), { ctrlKey: true });
    const drag = await startDrag("one");
    expect(titles(drag.captures)).toEqual(["three", "one"]);
  });

  it("does not open the card on the click that ends the drag", async () => {
    await startDrag("one");
    pointer("pointerup", window, 60, 10);
    await fireEvent.click(card("one"), { detail: 1 });
    expect(editor.currentCapture?.title).toBe("three");
    // The next press is a new one.
    press(card("one"));
    pointer("pointerup", window, 10, 10);
    await fireEvent.click(card("one"), { detail: 1 });
    expect(editor.currentCapture?.title).toBe("one");
  });

  it("reports a failure, but not the one of a drag that was replaced", async () => {
    const drag = await startDrag();
    press(card("one"));
    drag.finish("too late");
    await tick();
    expect(status()).toBe("");
    expect(drag.signal.aborted).toBe(true);

    move(card("one"), 60, 10);
    await tick();
    drags[1].finish("Could not save the selected screenshot.");
    await vi.waitFor(() => expect(status()).toBe("Could not save the selected screenshot."));
  });
});

describe("the Recent list", () => {
  it("opens a card on a click and marks it", async () => {
    await fireEvent.click(card("one"));
    expect(editor.currentCapture?.title).toBe("one");
    expect(card("one").classList.contains("active")).toBe(true);
    expect(card("three").classList.contains("active")).toBe(false);
  });

  it("selects with Ctrl and Shift without opening, and a click ends it", async () => {
    await fireEvent.click(card("three"), { ctrlKey: true });
    expect(selected()).toEqual(["three"]);
    await fireEvent.click(card("one"), { shiftKey: true });
    expect(selected()).toEqual(["three", "two", "one"]);
    await fireEvent.click(card("two"), { ctrlKey: true });
    expect(selected()).toEqual(["three", "one"]);
    expect(editor.currentCapture?.title).toBe("three");
    await fireEvent.click(card("two"));
    expect(selected()).toEqual([]);
    expect(editor.currentCapture?.title).toBe("two");
  });

  it("offers the actions for one capture, or saving for the selection", async () => {
    const labels = () =>
      [...document.querySelectorAll(".recent-menu button")].map((entry) =>
        entry.textContent.trim(),
      );
    await fireEvent.contextMenu(card("two"));
    await tick();
    expect(labels()).toHaveLength(4);
    const copy = vi.spyOn(editor, "copyCaptureImage").mockResolvedValue(null);
    await fireEvent.click(document.querySelectorAll(".recent-menu button")[2]);
    expect(copy.mock.calls.map(([target]) => target.title)).toEqual(["two"]);
    expect(labels()).toEqual([]);

    await fireEvent.click(card("one"), { ctrlKey: true });
    await fireEvent.click(card("two"), { ctrlKey: true });
    await fireEvent.contextMenu(card("one"));
    await tick();
    expect(labels()).toEqual(["Save 2 images as..."]);
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(labels()).toEqual([]);
    // Escape closed the menu and nothing else.
    expect(selected()).toEqual(["two", "one"]);
  });

  it("closes a card with its button and a middle click", async () => {
    await fireEvent.click(document.querySelector('[aria-label="Close two"]')!);
    expect(titles(editor.recentCaptures)).toEqual(["three", "one"]);
    await fireEvent(card("one"), new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(titles(editor.recentCaptures)).toEqual(["three"]);
    expect(confirmDiscard).not.toHaveBeenCalled();
  });

  it("asks before it drops annotations, and keeps them without an answer", async () => {
    editor.annotations = [
      {
        kind: "highlight",
        id: 1,
        rect: { x: 0, y: 0, width: 9, height: 9 },
        color: "#ffff00",
        opacity: 0.4,
      },
    ];
    const close = document.querySelector('[aria-label="Close three"]')!;
    vi.mocked(confirmDiscard).mockResolvedValueOnce(false);
    await fireEvent.click(close);
    vi.mocked(confirmDiscard).mockRejectedValueOnce(new Error("no dialog"));
    await fireEvent.click(close);
    await vi.waitFor(() => expect(status()).toContain("the screenshot was kept"));
    expect(titles(editor.recentCaptures)).toEqual(["three", "two", "one"]);
    vi.mocked(confirmDiscard).mockResolvedValueOnce(true);
    await fireEvent.click(close);
    await vi.waitFor(() => expect(titles(editor.recentCaptures)).toEqual(["two", "one"]));
  });
});

describe("the tools and keys", () => {
  it("activates every tool of the rail", async () => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".tool-rail button")];
    const seen = new Set<string>();
    for (const button of buttons) {
      await fireEvent.click(button);
      expect(button.classList.contains("active")).toBe(true);
      seen.add(editor.activeTool);
    }
    expect(seen.size).toBe(buttons.length);
    expect(buttons.length).toBeGreaterThan(10);
  });

  it("deletes the selected annotation, but not while a field is being typed in", async () => {
    editor.annotations = [
      {
        kind: "highlight",
        id: 1,
        rect: { x: 0, y: 0, width: 9, height: 9 },
        color: "#ffff00",
        opacity: 0.4,
      },
    ];
    editor.activeTool = "select";
    editor.selectedAnnotationId = 1;
    const field = document.body.appendChild(document.createElement("input"));
    await fireEvent.keyDown(field, { key: "Backspace" });
    expect(editor.annotations).toHaveLength(1);
    field.remove();
    await fireEvent.keyDown(document.body, { key: "Delete" });
    expect(editor.annotations).toHaveLength(0);
    await fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(editor.annotations).toHaveLength(1);
  });
});

describe("the Read text button", () => {
  afterEach(() => textReader.dismiss());

  it("reads what the editor would export and shows the text", async () => {
    vi.spyOn(commands, "copyText").mockResolvedValue({ status: "ok", data: null });
    vi.spyOn(editor, "exportedPicture").mockResolvedValue({
      bytes: new Uint8Array([1]),
      isCurrent: () => true,
    });
    mockIPC((command) => (command === "read_text_in_image" ? "first\nsecond" : null));
    await vi.waitFor(() => expect(readTextButton()).not.toBeNull());
    await fireEvent.click(readTextButton()!);
    await vi.waitFor(() =>
      expect(document.querySelector(".qr-text")?.textContent).toBe("first\nsecond"),
    );
    expect(status()).toBe("Text copied to the clipboard.");
    await fireEvent.click(document.querySelector("button[aria-label='Dismiss text']")!);
    expect(document.querySelector(".qr-text")).toBeNull();
  });

  it("is not there on a system without text recognition", async () => {
    vi.mocked(commands.canReadText).mockResolvedValue(false);
    await textReader.checkAvailable();
    await tick();
    expect(readTextButton()).toBeNull();
  });
});
