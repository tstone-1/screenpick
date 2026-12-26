// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const commandsMock = vi.hoisted(() => ({ cancelDelayedCapture: vi.fn() }));
vi.mock("./bindings", () => ({ commands: commandsMock }));

const { default: CountdownPage } = await import("../routes/countdown/+page.svelte");

const shown = () => document.querySelector("strong")?.textContent;
const badge = () => document.querySelector("button")!;

beforeEach(() => {
  vi.useFakeTimers();
  commandsMock.cancelDelayedCapture.mockReset();
  history.replaceState(null, "", "/countdown?seconds=3");
  render(CountdownPage);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("counts the requested seconds down and never shows zero", async () => {
  expect(shown()).toBe("3");
  await vi.advanceTimersByTimeAsync(900);
  expect(shown()).toBe("3");
  await vi.advanceTimersByTimeAsync(200);
  expect(shown()).toBe("2");
  await vi.advanceTimersByTimeAsync(1000);
  expect(shown()).toBe("1");
  // Rust hides the badge when the picture is due; until then a late page
  // must not say that it already happened.
  await vi.advanceTimersByTimeAsync(2000);
  expect(shown()).toBe("1");
});

it("follows the clock when its timer was held up", async () => {
  vi.setSystemTime(Date.now() + 2000);
  await vi.advanceTimersByTimeAsync(100);
  expect(shown()).toBe("1");
});

it("cancels with one click, once, and lets a failed cancel be repeated", async () => {
  commandsMock.cancelDelayedCapture.mockRejectedValueOnce(new Error("gone"));
  badge().click();
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().disabled).toBe(false);

  commandsMock.cancelDelayedCapture.mockResolvedValue({ status: "ok", data: null });
  badge().click();
  await vi.advanceTimersByTimeAsync(0);
  badge().click();
  expect(commandsMock.cancelDelayedCapture).toHaveBeenCalledTimes(2);
  expect(badge().disabled).toBe(true);
});
