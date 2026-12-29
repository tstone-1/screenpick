import { beforeEach, expect, it, vi } from "vitest";

const commandsMock = vi.hoisted(() => ({ canReadText: vi.fn(), copyText: vi.fn() }));
const readTextInImage = vi.hoisted(() => vi.fn());
const logError = vi.hoisted(() => vi.fn());
vi.mock("./bindings", () => ({ commands: commandsMock }));
vi.mock("./editorCommands", () => ({ readTextInImage }));
vi.mock("./diagnosticsLog", () => ({ logError }));

const { TextReader } = await import("./textReader.svelte");
const { statusLine } = await import("./statusLine.svelte");

const bytes = new Uint8Array([1, 2, 3]);
const picture = (isCurrent = () => true) => vi.fn().mockResolvedValue({ bytes, isCurrent });

beforeEach(() => {
  vi.resetAllMocks();
  statusLine.set("");
  readTextInImage.mockResolvedValue({ status: "ok", data: "one\ntwo" });
  commandsMock.copyText.mockResolvedValue({ status: "ok", data: null });
});

it("shows the text, copies it and says so", async () => {
  const reader = new TextReader();
  const reading = reader.read(picture());
  expect(reader.pending).toBe(true);
  await reading;
  expect(readTextInImage).toHaveBeenCalledExactlyOnceWith(bytes);
  expect(commandsMock.copyText).toHaveBeenCalledExactlyOnceWith("one\ntwo");
  expect(reader.result).toBe("one\ntwo");
  expect(statusLine.message).toBe("Text copied to the clipboard.");
  expect(reader.pending).toBe(false);
  reader.dismiss();
  expect(reader.result).toBeNull();
});

it("drops the text of a picture that was changed or closed meanwhile", async () => {
  const reader = new TextReader();
  let current = true;
  readTextInImage.mockImplementation(() => {
    current = false;
    return Promise.resolve({ status: "ok", data: "old" });
  });
  await reader.read(picture(() => current));
  expect(commandsMock.copyText).not.toHaveBeenCalled();
  expect(reader.result).toBeNull();
  expect(statusLine.message).toContain("changed or closed");
});

it("leaves the clipboard alone when there is no text", async () => {
  readTextInImage.mockResolvedValue({ status: "ok", data: "" });
  const reader = new TextReader();
  await reader.read(picture());
  expect(commandsMock.copyText).not.toHaveBeenCalled();
  expect(reader.result).toBe("");
  expect(statusLine.message).toBe("No text found.");
});

it("passes on why the text could not be read", async () => {
  const reader = new TextReader();
  await reader.read(vi.fn().mockResolvedValue("No screenshot to read."));
  expect(statusLine.message).toBe("No screenshot to read.");
  expect(readTextInImage).not.toHaveBeenCalled();

  readTextInImage.mockResolvedValue({ status: "error", error: "Add a language." });
  await reader.read(picture());
  expect(statusLine.message).toBe("Add a language.");

  readTextInImage.mockRejectedValue(new Error("no app"));
  await reader.read(picture());
  expect(statusLine.message).toBe("Could not read the text.");
  expect(reader.pending).toBe(false);
  expect(reader.result).toBeNull();
});

it("keeps the text when only the copy failed, and never logs it", async () => {
  commandsMock.copyText.mockResolvedValue({ status: "error", error: "Could not copy." });
  const reader = new TextReader();
  await reader.read(picture());
  expect(reader.result).toBe("one\ntwo");
  expect(statusLine.message).toBe("Text read. Could not copy.");
  commandsMock.copyText.mockRejectedValue(new Error("no app"));
  await reader.copy();
  expect(statusLine.message).toBe("Could not copy the text to the clipboard.");
  expect(JSON.stringify(logError.mock.calls)).not.toContain("two");
});

it("reads one picture at a time", async () => {
  const reader = new TextReader();
  const second = picture();
  await Promise.all([reader.read(picture()), reader.read(second)]);
  expect(second).not.toHaveBeenCalled();
});

it("is not offered where the system has no text recognition", async () => {
  const reader = new TextReader();
  commandsMock.canReadText.mockRejectedValueOnce(new Error("no app"));
  await reader.checkAvailable();
  expect(reader.available).toBe(false);
  commandsMock.canReadText.mockResolvedValueOnce(false);
  await reader.checkAvailable();
  expect(reader.available).toBe(false);
  commandsMock.canReadText.mockResolvedValueOnce(true);
  await reader.checkAvailable();
  expect(reader.available).toBe(true);
});
