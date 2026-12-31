// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, expect, it, vi } from "vitest";
import Page from "../routes/+page.svelte";
import { capture } from "./captureOrchestration.svelte";
import { editor } from "./editor.svelte";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));

afterEach(() => {
  cleanup();
  capture.showRecordingIntro = false;
  capture.screenRecordingGranted = true;
  update.justUpdated = false;
  vi.restoreAllMocks();
});

it("explains the permission before capture and allows editing instead", async () => {
  vi.spyOn(capture, "isMac", "get").mockReturnValue(true);
  vi.spyOn(capture, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  const finish = vi.spyOn(capture, "finishRecordingIntro").mockImplementation(() => {
    capture.showRecordingIntro = false;
  });
  // jsdom has the element but does not implement showModal.
  const proto = HTMLDialogElement.prototype;
  const previous = Object.getOwnPropertyDescriptor(proto, "showModal");
  const modal = vi.fn(function (this: HTMLDialogElement) {
    this.open = true;
  });
  Object.defineProperty(proto, "showModal", { configurable: true, value: modal });
  try {
    capture.showRecordingIntro = true;
    const { getByRole, queryByRole } = render(Page);
    expect(modal).toHaveBeenCalledOnce();
    expect(getByRole("dialog").textContent).toContain("Before your first screenshot");
    getByRole("button", { name: "Later" }).click();
    expect(finish).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(queryByRole("dialog")).toBeNull());
  } finally {
    if (previous) Object.defineProperty(proto, "showModal", previous);
    else Reflect.deleteProperty(proto, "showModal");
  }
});

it.each([false, true])(
  "gives enable instructions when permission is denied (updated=%s)",
  (updated) => {
    vi.spyOn(capture, "isMac", "get").mockReturnValue(true);
    vi.spyOn(capture, "setup").mockReturnValue(() => {});
    vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
    vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
    vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
    vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
    capture.screenRecordingGranted = false;
    update.justUpdated = updated;
    const { getByRole } = render(Page);
    const notice = getByRole("alert").textContent;
    expect(notice).toContain("Enable ScreenPick under Privacy & Security");
    expect(notice?.includes("If ScreenPick is already enabled")).toBe(updated);
  },
);
