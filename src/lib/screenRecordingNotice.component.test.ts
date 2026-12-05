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
  capture.screenRecordingGranted = true;
  update.justUpdated = false;
  vi.restoreAllMocks();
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
