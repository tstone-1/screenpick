// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import Page from "../routes/+page.svelte";
import { capture } from "./captureOrchestration.svelte";
import { editor } from "./editor.svelte";
import { qrReader } from "./qrReader.svelte";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("leaves native copy enabled for part of a QR payload and copies the screenshot with a collapsed selection", () => {
  vi.spyOn(capture, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  const copy = vi.spyOn(editor, "copyToClipboard").mockResolvedValue(null);
  editor.openCapture({
    mode: "region",
    title: "Test",
    path: "/test.png",
    width: 10,
    height: 10,
    assetUrl: "/test.png",
  });
  qrReader.show({ codes: [{ text: "Sample QR text", isUrl: false }], copied: false });
  const { getByText } = render(Page);
  const node = getByText("Sample QR text").firstChild!;
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(node, 7);
  range.setEnd(node, 9);
  selection.removeAllRanges();
  selection.addRange(range);
  expect(selection.toString()).toBe("QR");
  const pressCopy = () =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "c",
        ctrlKey: true,
        cancelable: true,
        bubbles: true,
      }),
    );
  expect(pressCopy()).toBe(true);
  expect(copy).not.toHaveBeenCalled();
  selection.collapseToEnd();
  expect(pressCopy()).toBe(false);
  expect(copy).toHaveBeenCalledTimes(1);
});
