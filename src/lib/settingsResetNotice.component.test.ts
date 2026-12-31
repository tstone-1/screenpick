// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import SettingsResetNotice from "./SettingsResetNotice.svelte";

const read = vi.hoisted(() => vi.fn());
vi.mock("./bindings", () => ({ commands: { settingsResetNotice: read } }));
afterEach(() => {
  cleanup();
  read.mockReset();
});

it("shows the startup reason and backup path until dismissed", async () => {
  const message = "Settings were unreadable. The previous file was kept at /tmp/old.json.";
  read.mockResolvedValueOnce(message);
  const view = render(SettingsResetNotice);
  expect((await view.findByRole("status")).textContent).toContain(message);
  await fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
  expect(view.queryByRole("status")).toBeNull();
});

it("stays quiet on a normal launch", async () => {
  read.mockResolvedValueOnce(null);
  const view = render(SettingsResetNotice);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  expect(view.queryByRole("status")).toBeNull();
});
