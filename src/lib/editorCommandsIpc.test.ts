import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
const startDrag = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, convertFileSrc: (path: string) => path }));
vi.mock("@crabnebula/tauri-plugin-drag", () => ({ startDrag }));

const { importImage, isFileDragActive, openDocumentFile, readTextInImage, startFileDrag } =
  await import("./editorCommands");

beforeEach(() => vi.resetAllMocks());

it("sends an image file as the request body, not inside an arguments object", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const capture = { mode: "import", title: "x", path: "/x.png", width: 1, height: 1 };
  invoke.mockResolvedValue(capture);
  expect(await importImage(bytes)).toEqual({ status: "ok", data: capture });
  expect(invoke.mock.calls[0]).toEqual(["import_image", bytes]);
  expect(invoke.mock.calls[0][1]).toBe(bytes);
});

it("sends the picture to read and a document in the same way", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  invoke.mockResolvedValue("text");
  expect(await readTextInImage(bytes)).toEqual({ status: "ok", data: "text" });
  await openDocumentFile(bytes);
  expect(invoke.mock.calls).toEqual([
    ["read_text_in_image", bytes],
    ["open_document_file", bytes],
  ]);
  for (const [, body] of invoke.mock.calls) expect(body).toBe(bytes);
});

it("returns a refusal and throws a transport failure", async () => {
  invoke.mockRejectedValueOnce("the image is damaged");
  expect(await importImage(new Uint8Array())).toEqual({
    status: "error",
    error: "the image is damaged",
  });
  invoke.mockRejectedValueOnce(new Error("no app"));
  await expect(importImage(new Uint8Array())).rejects.toThrow("no app");
});

it("knows a drag of its own from its start until it was dropped or cancelled", async () => {
  let end = () => {};
  startDrag.mockImplementation((_options, onEvent: () => void) => {
    end = onEvent;
    return Promise.resolve();
  });
  expect(isFileDragActive()).toBe(false);
  await startFileDrag(["/a.png"], "icon");
  // On macOS the call returns while the drag goes on.
  expect(isFileDragActive()).toBe(true);
  end();
  expect(isFileDragActive()).toBe(false);

  startDrag.mockRejectedValue(new Error("refused"));
  await expect(startFileDrag(["/a.png"], "icon")).rejects.toThrow("refused");
  expect(isFileDragActive()).toBe(false);
});
