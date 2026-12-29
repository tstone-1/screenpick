// @vitest-environment jsdom
//
// The loupe on the real region overlay, with the pixels from a mocked command.
import { cleanup, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { logWarn } from "./diagnosticsLog";

const commandsMock = vi.hoisted(() => ({
  finishRegionSelection: vi.fn(),
  cancelRegionSelection: vi.fn(),
  loupePixels: vi.fn(),
}));
vi.mock("./bindings", () => ({ commands: commandsMock }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));

import RegionSelectorPage from "../routes/region-selector/+page.svelte";

type Drawn = { data: Uint8ClampedArray; width: number };
let drawn: Drawn[];

// A square whose bytes say which pixel was asked for.
const square = (x: number, y: number, radius: number) => ({
  x,
  y,
  rgba: Array.from({ length: (2 * radius + 1) ** 2 * 4 }, (_, i) => [x, y, 0, 255][i % 4]),
});

beforeEach(() => {
  vi.clearAllMocks();
  drawn = [];
  HTMLElement.prototype.setPointerCapture = vi.fn();
  HTMLElement.prototype.releasePointerCapture = vi.fn();
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
      ) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData: (image: Drawn) => drawn.push(image),
  } as unknown as null);
  commandsMock.finishRegionSelection.mockReturnValue(new Promise(() => {}));
  commandsMock.loupePixels.mockImplementation((x: number, y: number, radius: number) =>
    Promise.resolve(square(x, y, radius)),
  );
  render(RegionSelectorPage);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function send(type: string, x: number, y: number, pointerId = 1) {
  const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  document.querySelector("main")!.dispatchEvent(event);
}

const settled = async () => {
  await tick();
  await new Promise((resolve) => setTimeout(resolve));
  await tick();
};
const loupe = () => document.querySelector<HTMLElement>(".loupe");
const caption = () => loupe()?.querySelector("span")?.textContent;

it("shows the pixels under the pointer before and during a drag", async () => {
  expect(loupe()).toBeNull();
  send("pointermove", 40, 30);
  await settled();
  expect(commandsMock.loupePixels).toHaveBeenLastCalledWith(40, 30, 8);
  expect(caption()).toBe("40, 30");
  expect(drawn.at(-1)?.width).toBe(17);
  expect([...drawn.at(-1)!.data.slice(0, 4)]).toEqual([40, 30, 0, 255]);

  send("pointerdown", 40, 30);
  send("pointermove", 200, 150);
  await settled();
  expect(caption()).toBe("200, 150");
  // The size of the selection keeps its own label.
  expect(document.querySelector(".selection span")?.textContent.trim()).toMatch(/^160 × 120$/);
});

it("asks for the latest point only while an answer is on its way", async () => {
  const answers: (() => void)[] = [];
  commandsMock.loupePixels.mockImplementation(
    (x: number, y: number, radius: number) =>
      new Promise((resolve) => answers.push(() => resolve(square(x, y, radius)))),
  );
  for (const x of [10, 20, 30, 40]) {
    send("pointermove", x, 5);
    await tick();
  }
  expect(commandsMock.loupePixels.mock.calls.map(([x]) => x as number)).toEqual([10]);
  answers.shift()!();
  await settled();
  expect(commandsMock.loupePixels.mock.calls.map(([x]) => x as number)).toEqual([10, 40]);
  answers.shift()!();
  await settled();
  expect(caption()).toBe("40, 5");
});

it("is gone once the region is chosen, and when the pointer leaves", async () => {
  send("pointermove", 40, 30);
  await settled();
  send("pointerleave", 40, 30);
  await settled();
  expect(loupe()).toBeNull();

  send("pointerdown", 40, 30);
  send("pointermove", 200, 150);
  await settled();
  // A drag holds its pointer beyond the edge.
  send("pointerleave", 200, 150);
  await settled();
  expect(loupe()).not.toBeNull();
  send("pointerup", 200, 150);
  await settled();
  expect(commandsMock.finishRegionSelection).toHaveBeenCalledTimes(1);
  expect(loupe()).toBeNull();
});

it.each([
  ["no picture", () => Promise.resolve(null), 0],
  ["a failed call", () => Promise.reject(new Error("ipc down")), 1],
])("does without after %s, and the selection still works", async (_name, answer, warnings) => {
  commandsMock.loupePixels.mockImplementation(answer);
  send("pointerdown", 10, 10);
  await settled();
  send("pointermove", 60, 70);
  await settled();
  send("pointermove", 90, 90);
  await settled();
  expect(commandsMock.loupePixels).toHaveBeenCalledTimes(1);
  expect(loupe()).toBeNull();
  expect(logWarn).toHaveBeenCalledTimes(warnings);
  send("pointerup", 90, 90);
  await settled();
  expect(commandsMock.finishRegionSelection).toHaveBeenCalledWith(
    expect.objectContaining({ x: 10, y: 10, width: 80, height: 80 }),
  );
});
