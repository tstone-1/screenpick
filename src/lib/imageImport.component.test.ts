// @vitest-environment jsdom
//
// Drives the real page: which events are cancelled is the part that keeps a
// dropped file from replacing the app, and that depends on the wiring.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import Page from "../routes/+page.svelte";
import { commands, events, type CaptureResult } from "./bindings";
import { capture } from "./captureOrchestration.svelte";
import { CLEAN_DOCUMENT_RETENTION } from "./documentStore.svelte";
import { editor } from "./editor.svelte";
import { importImage, isFileDragActive } from "./editorCommands";
import { imageImport } from "./imageImport.svelte";
import { statusLine } from "./statusLine.svelte";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));
vi.mock("./editorCommands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./editorCommands")>()),
  importImage: vi.fn(),
  isFileDragActive: vi.fn(),
  toAssetUrl: (path: string) => `asset://${path}`,
}));

const importMock = vi.mocked(importImage);
const clipboardMock = vi.spyOn(commands, "importClipboardImage");
let saved = 0;

function savedImage(title: string): CaptureResult {
  saved += 1;
  return { mode: "import", title, path: `/cache/import-${saved}.png`, width: 40, height: 30 };
}

function file(name: string, content = name): File {
  const result = new File([content], name);
  // jsdom's File has no arrayBuffer().
  result.arrayBuffer = () => Promise.resolve(new TextEncoder().encode(content).buffer);
  return result;
}

function drag(type: string, files: File[], target: EventTarget = window, types = ["Files"]) {
  const dataTransfer = { types, files, dropEffect: "unset" };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { dataTransfer, relatedTarget: null });
  target.dispatchEvent(event);
  return { cancelled: event.defaultPrevented, effect: dataTransfer.dropEffect };
}

function pressPaste(target: EventTarget = window, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", {
    key: "v",
    ctrlKey: true,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

// Recent has no reset, so earlier tests leave their captures at its end.
const titles = () => editor.recentCaptures.map((entry) => entry.title);

let wakeEditor: () => void;
const takeLaunch = vi.spyOn(commands, "takeLaunchDocument");

beforeEach(() => {
  takeLaunch.mockReset().mockResolvedValue(null);
  vi.spyOn(events.documentOpenRequested, "listen").mockImplementation(async (handler) => {
    wakeEditor = () => handler({ event: "document-open-requested", id: 1, payload: null });
    return () => {};
  });
  vi.spyOn(capture, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  vi.spyOn(commands, "createDocument").mockResolvedValue({ status: "error", error: "no disk" });
  importMock.mockReset();
  importMock.mockImplementation(async () => ({ status: "ok", data: savedImage("Imported image") }));
  clipboardMock.mockReset();
  vi.mocked(isFileDragActive).mockReturnValue(false);
  editor.document = null;
  editor.currentCapture = null;
  editor.annotations = [];
  editor.regionClipboard = null;
  statusLine.set("");
  render(Page);
});

afterEach(cleanup);

it("registers editable documents with the installer and Finder", () => {
  const conf: unknown = JSON.parse(
    readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"),
  );
  expect(conf).toMatchObject({
    bundle: {
      fileAssociations: [
        {
          ext: ["screenpick"],
          role: "Editor",
          contentTypes: ["com.tstone1.screenpick.document"],
          exportedType: { identifier: "com.tstone1.screenpick.document" },
        },
      ],
    },
  });
});

it("leaves dropped files to the page, which the whole import depends on", () => {
  const conf = JSON.parse(
    readFileSync(join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"),
  ) as { app: { windows: { dragDropEnabled?: boolean }[] } };
  expect(conf.app.windows.map((window) => window.dragDropEnabled)).toEqual([false]);
});

it("opens a dropped image under its file name and sends its content", async () => {
  expect(drag("dragover", [])).toEqual({ cancelled: true, effect: "copy" });
  await tick();
  expect(document.querySelector(".drop-hint")).not.toBeNull();

  expect(drag("drop", [file("photo.jpg", "pixels")]).cancelled).toBe(true);
  await vi.waitFor(() => expect(statusLine.message).toBe("photo.jpg opened at 40 × 30."));

  expect(new TextDecoder().decode(importMock.mock.calls[0][0])).toBe("pixels");
  expect(editor.document?.capture.title).toBe("photo.jpg");
  expect(editor.document?.capture.mode).toBe("import");
  expect(document.querySelector(".drop-hint")).toBeNull();
});

it("keeps the annotations of the document that was open", async () => {
  const first = editor.ingestCompleted(savedImage("First"));
  editor.annotations = [
    {
      kind: "highlight",
      id: 1,
      rect: { x: 1, y: 1, width: 5, height: 5 },
      color: "#ff0",
      opacity: 0.5,
    },
  ];
  await imageImport.openFiles([file("second.png")]);
  expect(editor.document?.capture.title).toBe("second.png");
  expect(editor.annotations).toEqual([]);
  editor.openCapture(first);
  expect(editor.annotations).toHaveLength(1);
});

it("opens the first of several files, keeps the rest in Recent and names a refused one", async () => {
  importMock.mockImplementation(async (bytes) =>
    new TextDecoder().decode(bytes) === "notes.txt"
      ? { status: "error", error: "it is not an image" }
      : { status: "ok", data: savedImage("Imported image") },
  );
  await imageImport.openFiles([file("notes.txt"), file("a.png"), file("b.png")]);
  expect(editor.document?.capture.title).toBe("a.png");
  expect(titles().slice(0, 2)).toEqual(["b.png", "a.png"]);
  expect(statusLine.message).toBe("2 files opened. notes.txt was not opened: it is not an image.");
});

it("takes no more files than Recent keeps", async () => {
  const files = Array.from({ length: CLEAN_DOCUMENT_RETENTION + 3 }, (_, i) => file(`${i}.png`));
  await imageImport.openFiles(files);
  expect(importMock).toHaveBeenCalledTimes(CLEAN_DOCUMENT_RETENTION);
  expect(statusLine.message).toContain(`Only the first ${CLEAN_DOCUMENT_RETENTION} files`);
});

it("refuses an oversized file before reading it, and survives an unreadable one", async () => {
  const huge = file("huge.png");
  Object.defineProperty(huge, "size", { value: 256 * 1024 * 1024 + 1 });
  const read = vi.fn<() => Promise<ArrayBuffer>>();
  huge.arrayBuffer = read;
  const folder = file("folder");
  folder.arrayBuffer = () => Promise.reject(new DOMException("gone", "NotFoundError"));
  await imageImport.openFiles([huge, folder]);
  expect(read).not.toHaveBeenCalled();
  expect(statusLine.message).toBe(
    "huge.png was not opened: the file is larger than 256 MB. 1 more could not be opened.",
  );
  // The next drop still works.
  await imageImport.openFiles([file("ok.png")]);
  expect(editor.document?.capture.title).toBe("ok.png");
});

it("cancels a dragged link but leaves text dragged into a text field alone", () => {
  expect(drag("dragover", [], window, ["text/uri-list"])).toEqual({
    cancelled: true,
    effect: "none",
  });
  expect(drag("drop", [], window, ["text/uri-list"]).cancelled).toBe(true);

  const field = document.body.appendChild(document.createElement("input"));
  expect(drag("dragover", [], field, ["text/plain"]).cancelled).toBe(false);
  expect(drag("drop", [], field, ["text/plain"]).cancelled).toBe(false);
  // A file is never the field's business: the webview would open it.
  expect(drag("dragover", [file("a.png")], field).cancelled).toBe(true);
  expect(drag("drop", [file("a.png")], field).cancelled).toBe(true);
  field.remove();
});

it("does not take back a Recent card that is being dragged out", async () => {
  vi.mocked(isFileDragActive).mockReturnValue(true);
  expect(drag("dragover", []).effect).toBe("none");
  expect(drag("drop", [file("current.png")]).cancelled).toBe(true);
  await tick();
  expect(importMock).not.toHaveBeenCalled();
});

it("opens a clipboard image with no document open", async () => {
  clipboardMock.mockResolvedValue({ status: "ok", data: savedImage("Pasted image") });
  expect(pressPaste()).toBe(true);
  await vi.waitFor(() => expect(editor.document?.capture.title).toBe("Pasted image"));
  // Nothing copied inside the app competes, so its own copies count too.
  expect(clipboardMock).toHaveBeenCalledExactlyOnceWith(false);
});

it("pastes a copied selection until another program supplies an image", async () => {
  editor.ingestCompleted(savedImage("First"));
  editor.regionClipboard = { rect: { x: 0, y: 0, width: 4, height: 4 }, dataUrl: "data:," };

  clipboardMock.mockResolvedValue({ status: "ok", data: null });
  pressPaste();
  await vi.waitFor(() => expect(statusLine.message).toBe("Pasted section. Drag it to move."));
  await tick();
  expect(editor.annotations).toHaveLength(1);
  expect(clipboardMock).toHaveBeenLastCalledWith(true);
  expect(editor.document?.capture.title).toBe("First");

  clipboardMock.mockResolvedValue({ status: "ok", data: savedImage("Pasted image") });
  pressPaste();
  await vi.waitFor(() => expect(editor.document?.capture.title).toBe("Pasted image"));
});

it("says when there is nothing to paste, and leaves text fields and held keys alone", async () => {
  clipboardMock.mockResolvedValue({ status: "ok", data: null });
  const field = document.body.appendChild(document.createElement("input"));
  expect(pressPaste(field)).toBe(false);
  expect(pressPaste(window, { shiftKey: true })).toBe(false);
  pressPaste(window, { repeat: true });
  field.remove();
  expect(clipboardMock).not.toHaveBeenCalled();

  pressPaste();
  await vi.waitFor(() => expect(statusLine.message).toBe("There is no image on the clipboard."));
  expect(editor.document).toBeNull();
});

it("collects a cold document, then opens another from the running app", async () => {
  cleanup();
  const blur = { kind: "blur", id: 1, rect: { x: 1, y: 1, width: 9, height: 9 }, radius: 8 };
  takeLaunch.mockResolvedValueOnce({
    Opened: { capture: savedImage("Startup"), annotations: JSON.stringify([blur]) },
  });
  render(Page);
  await vi.waitFor(() => expect(editor.document?.capture.title).toBe("Startup"));
  expect(editor.annotations).toEqual([blur]);
  takeLaunch.mockResolvedValueOnce({
    Opened: { capture: savedImage("Second"), annotations: "[]" },
  });
  wakeEditor();
  await vi.waitFor(() => expect(editor.document?.capture.title).toBe("Second"));
  expect(titles()).toContain("Startup");
});

it("checks a launched document's layer before replacing the open image", async () => {
  await vi.waitFor(() => expect(takeLaunch).toHaveBeenCalled());
  editor.ingestCompleted(savedImage("Keep me"));
  takeLaunch.mockResolvedValueOnce({
    Opened: { capture: savedImage("Broken"), annotations: "[{}]" },
  });
  wakeEditor();
  await vi.waitFor(() => expect(statusLine.message).toContain("annotations are damaged"));
  expect(editor.document?.capture.title).toBe("Keep me");
  expect(titles()).not.toContain("Broken");
});

it("takes a launch that arrives while the empty queue reply is in flight", async () => {
  await vi.waitFor(() => expect(takeLaunch).toHaveBeenCalled());
  const empty = Promise.withResolvers<null>();
  takeLaunch
    .mockReturnValueOnce(empty.promise)
    .mockResolvedValueOnce({ Refused: "Unreadable document" })
    .mockResolvedValueOnce({ Opened: { capture: savedImage("Arrived"), annotations: "[]" } });
  wakeEditor();
  wakeEditor();
  expect(takeLaunch).toHaveBeenCalledTimes(2);
  empty.resolve(null);
  await vi.waitFor(() => expect(editor.document?.capture.title).toBe("Arrived"));
  expect(takeLaunch).toHaveBeenCalledTimes(5);
});
