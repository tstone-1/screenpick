// @vitest-environment jsdom
//
// The delayed capture's part of the capture list on the real main page.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import Page from "../routes/+page.svelte";
import { commands } from "./bindings";
import { capture, settingsStore } from "./captureOrchestration.svelte";
import { editor } from "./editor.svelte";
import { CAPTURE_DELAYS } from "./settingsState.svelte";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>(".capture-list button")].find(
    (entry) => entry.querySelector("span")?.textContent === label,
  );
const radios = () => [...document.querySelectorAll<HTMLInputElement>(".delay-choice input")];

beforeEach(() => {
  vi.spyOn(capture, "setup").mockReturnValue(() => {});
  vi.spyOn(editor, "loadPersistedDocuments").mockResolvedValue(undefined);
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
  capture.captureModes = [
    { id: "screen", label: "Screen", accelerators: ["CommandOrControl+Shift+S"] },
    { id: "screen-delay", label: "Delayed screen", accelerators: [] },
  ];
  render(Page);
});

afterEach(() => {
  cleanup();
  capture.captureModes = [];
});

it("offers exactly the delays Rust accepts and stores the chosen one", () => {
  const rust = readFileSync(join(process.cwd(), "src-tauri", "src", "capture_delay.rs"), "utf8");
  const accepted = /CAPTURE_DELAYS: \[u32; \d\] = \[([\d, ]+)\]/.exec(rust)?.[1];
  expect(accepted?.split(", ").map(Number)).toEqual(CAPTURE_DELAYS);

  expect(radios().map((entry) => [entry.value, entry.checked])).toEqual([
    ["3", false],
    ["5", true],
    ["10", false],
  ]);
  const store = vi.spyOn(settingsStore, "setCaptureDelay").mockResolvedValue(undefined);
  radios()[2].click();
  expect(store).toHaveBeenCalledExactlyOnceWith(10);
});

it("shows no missing shortcut for a mode that has none by default", () => {
  expect(button("Screen")?.querySelector("kbd")).not.toBeNull();
  expect(button("Delayed screen")?.querySelector("kbd")).toBeNull();
});

it("keeps the button usable during the countdown, to cancel it", async () => {
  vi.spyOn(commands, "startDelayedScreenCapture").mockResolvedValue({ status: "ok", data: null });
  const cancel = vi
    .spyOn(commands, "cancelDelayedCapture")
    .mockResolvedValue({ status: "ok", data: null });
  button("Delayed screen")?.click();
  await tick();
  expect(button("Screen")?.disabled).toBe(true);
  expect(radios().every((entry) => entry.disabled)).toBe(true);
  expect(button("Cancel countdown")?.disabled).toBe(false);
  button("Cancel countdown")?.click();
  expect(cancel).toHaveBeenCalledOnce();
});
