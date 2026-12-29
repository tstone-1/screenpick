// @vitest-environment jsdom
//
// The saved colors: the real component on the real settings store, with a
// backend that stores what it gets, as Rust does.
import { cleanup, render } from "@testing-library/svelte";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { commands, type CaptureSettings } from "./bindings";
import { settingsStore } from "./captureOrchestration.svelte";
import ColorPicker from "./ColorPicker.svelte";
import SavedColors from "./SavedColors.svelte";
import { SAVED_COLORS_MAX } from "./settingsState.svelte";
import { statusLine } from "./statusLine.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

const store = (settings: CaptureSettings) =>
  Promise.resolve({ status: "ok" as const, data: settings as never });
const update = vi.spyOn(commands, "updateSettings");

function start(savedColors?: string[]) {
  settingsStore.adoptStoredSettings({ shortcutOverrides: {}, savedColors });
  statusLine.set("");
}

const labels = () =>
  [...document.querySelectorAll('[aria-label="Saved colors"] button')].map((button) =>
    button.getAttribute("aria-label"),
  );
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const settled = async () => {
  await vi.waitFor(() => expect(statusLine.message).not.toBe(""));
  await tick();
  await tick();
};

beforeEach(() => {
  update.mockReset().mockImplementation(store);
  vi.spyOn(commands, "shortcutStatus").mockResolvedValue([]);
  vi.spyOn(commands, "effectiveShortcutAccelerators").mockResolvedValue({});
});

afterEach(cleanup);

it("keeps the current color in the settings", async () => {
  start(undefined);
  render(SavedColors, { current: "#d73535", onpick: vi.fn() });
  expect(labels()).toEqual(["Save color #d73535"]);
  button("Save color #d73535").click();
  await settled();
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ savedColors: ["#d73535"] }),
  );
  expect(labels()).toEqual([
    "Save color #d73535",
    "Saved color #d73535",
    "Remove saved color #d73535",
  ]);
  expect(statusLine.message).toBe("#d73535 saved.");
});

it.each(["#aabbcc", "#AABBCC", "abc", " #ABC "])("refuses %s when it is there", async (color) => {
  start(["#aabbcc"]);
  await settingsStore.saveColor(color);
  expect(update).not.toHaveBeenCalled();
  expect(statusLine.message).toBe("#aabbcc is already saved.");
});

it("refuses the second of two quick presses", async () => {
  start([]);
  await Promise.all([settingsStore.saveColor("#112233"), settingsStore.saveColor("#112233")]);
  expect(settingsStore.savedColors).toEqual(["#112233"]);
  expect(update).toHaveBeenCalledOnce();
});

it("ignores what is no color", async () => {
  start([]);
  await settingsStore.saveColor("red");
  expect(update).not.toHaveBeenCalled();
});

it("stops at the number that Rust keeps", async () => {
  const rust = readFileSync(join(import.meta.dirname, "../../src-tauri/src/settings.rs"), "utf8");
  expect(rust).toContain(`const SAVED_COLORS_MAX: usize = ${SAVED_COLORS_MAX};`);
  const full = Array.from({ length: SAVED_COLORS_MAX }, (_, n) => `#0000${10 + n}`);
  start(full.slice(1));
  await settingsStore.saveColor("#ffffff");
  expect(settingsStore.savedColors).toHaveLength(SAVED_COLORS_MAX);
  await settingsStore.saveColor("#eeeeee");
  expect(settingsStore.savedColors).not.toContain("#eeeeee");
  expect(statusLine.message).toBe("Up to 12 colors can be saved. Remove one first.");
});

it("goes back when the settings cannot be written", async () => {
  start(["#aabbcc"]);
  update.mockResolvedValue({ status: "error", error: "disk full" });
  await settingsStore.saveColor("#112233");
  expect(settingsStore.savedColors).toEqual(["#aabbcc"]);
  await settingsStore.removeSavedColor("#aabbcc");
  expect(settingsStore.savedColors).toEqual(["#aabbcc"]);
  expect(statusLine.message).toBe("disk full");
});

it("removes a color without choosing it, and keeps the focus in the row", async () => {
  start(["#111111", "#222222", "#333333"]);
  const onpick = vi.fn();
  render(SavedColors, { current: "#d73535", onpick });
  const remove = async (press: () => void) => {
    statusLine.set("");
    press();
    await settled();
    return document.activeElement?.getAttribute("aria-label");
  };
  expect(await remove(() => button("Remove saved color #222222").click())).toBe(
    "Saved color #333333",
  );
  expect(statusLine.message).toBe("#222222 removed from the saved colors.");
  expect(await remove(() => button("Remove saved color #333333").click())).toBe(
    "Saved color #111111",
  );

  // The page deletes the selected annotation with the same key.
  const onWindow = vi.fn();
  window.addEventListener("keydown", onWindow);
  const press = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true });
  expect(await remove(() => button("Saved color #111111").dispatchEvent(press))).toBe(
    "Save color #d73535",
  );
  window.removeEventListener("keydown", onWindow);
  expect(onWindow).not.toHaveBeenCalled();
  expect(settingsStore.savedColors).toEqual([]);
  expect(onpick).not.toHaveBeenCalled();
});

it("keeps the focus where it is when the removal fails", async () => {
  start(["#111111", "#222222"]);
  render(SavedColors, { current: "#d73535", onpick: vi.fn() });
  update.mockResolvedValue({ status: "error", error: "disk full" });
  button("Remove saved color #111111").focus();
  button("Remove saved color #111111").click();
  await settled();
  expect(document.activeElement).toBe(button("Saved color #111111"));
});

it("gives a saved color to the control it belongs to, and marks the current one", () => {
  start(["#111111", "#d73535"]);
  const onchange = vi.fn();
  render(ColorPicker, { label: "Marker color", value: "#d73535", onchange });
  expect(button("Saved color #d73535").classList).toContain("active");
  expect(button("Saved color #111111").classList).not.toContain("active");
  button("Saved color #111111").click();
  expect(onchange).toHaveBeenCalledExactlyOnceWith("#111111", true);
});
