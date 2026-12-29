// @vitest-environment jsdom
//
// The switch for the mouse pointer in captures, on the real settings panel.
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, expect, it, vi } from "vitest";

import { settingsStore } from "./captureOrchestration.svelte";
import SettingsPanel from "./SettingsPanel.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

const pointerSwitch = () =>
  document.querySelector<HTMLButtonElement>('[role="switch"][aria-label*="mouse pointer"]');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const onPlatform = (platform: string) => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  render(SettingsPanel);
};

it.each(["Win32", "MacIntel"])("is off until it is switched on, on %s", async (platform) => {
  settingsStore.settings = { ...settingsStore.settings, includeCursor: false };
  onPlatform(platform);
  const toggle = vi.spyOn(settingsStore, "toggleSetting").mockResolvedValue(undefined);
  expect(pointerSwitch()?.getAttribute("aria-checked")).toBe("false");

  pointerSwitch()!.click();
  expect(toggle).toHaveBeenCalledExactlyOnceWith("includeCursor");

  settingsStore.settings = { ...settingsStore.settings, includeCursor: true };
  await tick();
  expect(pointerSwitch()?.getAttribute("aria-checked")).toBe("true");
});

it("is not offered on Linux, where the pointer cannot be read", () => {
  onPlatform("Linux x86_64");
  expect(document.querySelectorAll('[role="switch"]').length).toBeGreaterThan(3);
  expect(pointerSwitch()).toBeNull();
});
