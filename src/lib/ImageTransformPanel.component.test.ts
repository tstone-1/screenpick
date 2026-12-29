// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";

import ImageTransformPanel from "./ImageTransformPanel.svelte";
import { editor, type RecentCapture } from "./editor.svelte";
import { statusLine } from "./statusLine.svelte";

const capture = (path: string, width = 1600, height = 900): RecentCapture => ({
  mode: "region",
  title: path,
  path,
  width,
  height,
  assetUrl: `asset://${path}`,
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent.trim()) === name,
  )!;
const [WIDTH, HEIGHT] = [0, 1];
const field = (index: number) =>
  document.querySelectorAll<HTMLInputElement>('input[type="number"]')[index];
async function type(index: number, value: string) {
  field(index).value = value;
  field(index).dispatchEvent(new Event("input", { bubbles: true }));
  await tick();
}
async function click(name: string) {
  button(name).click();
  await tick();
}

let test = 0;
const transform = vi.spyOn(editor, "transformImage");
beforeEach(() => {
  transform.mockReset().mockResolvedValue("Done.");
  editor.openCapture(capture(`/panel-${++test}.png`));
  render(ImageTransformPanel);
});
afterEach(cleanup);

describe("ImageTransformPanel", () => {
  it.each([
    ["Rotate left", "rotate-left"],
    ["Rotate right", "rotate-right"],
    ["Flip horizontally", "flip-horizontal"],
    ["Flip vertically", "flip-vertical"],
  ])("%s", async (name, kind) => {
    expect(button(name).title).toBe(name);
    await click(name);
    expect(transform.mock.calls).toEqual([[{ kind }]]);
    await vi.waitFor(() => expect(statusLine.message).toBe("Done."));
  });

  it("keeps the proportions until told otherwise", async () => {
    expect(field(WIDTH)).toBeUndefined();
    await click("Resize");
    expect([field(WIDTH).value, field(HEIGHT).value]).toEqual(["1600", "900"]);
    expect(button("Apply size").disabled).toBe(true);
    await type(WIDTH, "800");
    expect(field(HEIGHT).value).toBe("450");
    await type(HEIGHT, "90");
    expect(field(WIDTH).value).toBe("160");

    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await tick();
    await type(WIDTH, "500");
    expect(field(HEIGHT).value).toBe("90");
    await click("Apply size");
    expect(transform.mock.calls).toEqual([[{ kind: "resize", width: 500, height: 90 }]]);
  });

  it.each(["", "0", "-5", "12.5", "99999"])("does not take the width %j", async (value) => {
    await click("Resize");
    await type(WIDTH, value);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("whole numbers");
    expect(button("Apply size").disabled).toBe(true);
    document.querySelector("form")!.requestSubmit();
    expect(transform).not.toHaveBeenCalled();
  });

  it("starts again from the size of the next image", async () => {
    await click("Resize");
    await type(WIDTH, "800");
    editor.openCapture(capture(`/panel-next-${test}.png`, 300, 200));
    await tick();
    expect([field(WIDTH).value, field(HEIGHT).value]).toEqual(["300", "200"]);
  });

  it("waits while another change of the image runs", async () => {
    editor.cropPending = true;
    try {
      await tick();
      expect(button("Rotate left").disabled).toBe(true);
    } finally {
      editor.cropPending = false;
    }
  });
});
