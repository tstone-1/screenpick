// @vitest-environment jsdom
//
// Search and pages of the Recent list, on the real page with captures that come
// from the store of the last session. What must never happen: an action on
// several captures that takes one the list does not show.
import { clearMocks, mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import Page from "../routes/+page.svelte";
import { capture as orchestration } from "./captureOrchestration.svelte";
import { captureFileName, rebasedCapture, type RecentCapture } from "./documentStore.svelte";
import { editor } from "./editor.svelte";
import { findCaptures, RECENT_PAGE, SEARCH_FROM } from "./recentList.svelte";
import { update } from "./updateState.svelte";

vi.mock("./shutdown", () => ({ listenForExit: () => () => {} }));
vi.mock("./diagnosticsLog", () => ({ logError: vi.fn(), logWarn: vi.fn() }));
vi.mock("./dragPreview", () => ({ dragPreviewDataUrl: () => "data:image/png;base64," }));

const record = (n: number, title: string, sourceName: string | null = `shot-${n}.png`) => ({
  id: `doc-${n}`,
  mode: "region",
  title,
  width: 100,
  height: 80,
  createdAt: 1,
  updatedAt: 1000 - n,
  // Clean documents are kept only up to a number.
  dirty: true,
  basePath: `/docs/doc-${n}/base.png`,
  currentPath: `/docs/doc-${n}/current.png`,
  sourceName,
  annotations: "[]",
});
const many = (count: number) =>
  Array.from({ length: count }, (_, n) => record(n, n % 2 ? `Window ${n}` : `Region ${n}`));

let created = 0;

async function start(records: ReturnType<typeof record>[]) {
  mockIPC((command, args) => {
    if (command === "list_documents") return records;
    if (command === "create_document") {
      const { sourcePath, title } = args as { sourcePath: string; title: string };
      created += 1;
      return record(5000 + created, title, sourcePath.split("/").at(-1));
    }
    if (command === "crop_capture")
      return { mode: "region", title: "Window 3", path: "/tmp/crop.png", width: 50, height: 40 };
    return null;
  });
  render(Page);
  await vi.waitFor(() => expect(editor.recentCaptures).toHaveLength(records.length));
  await tick();
}

beforeAll(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
});

beforeEach(() => {
  mockConvertFileSrc("windows");
  vi.spyOn(orchestration, "setup").mockReturnValue(() => {});
  vi.spyOn(update, "loadTransition").mockResolvedValue(undefined);
  vi.spyOn(update, "scheduleStartupCheck").mockReturnValue(() => {});
  vi.spyOn(update, "listenForTrayChecks").mockReturnValue(() => {});
});

afterEach(() => {
  cleanup();
  for (const recent of [...editor.recentCaptures]) editor.closeDocument(recent);
  vi.restoreAllMocks();
  clearMocks();
});

const cards = () => [...document.querySelectorAll<HTMLButtonElement>(".recent-item")];
const titles = () => cards().map((card) => card.querySelector("strong")!.textContent);
const card = (title: string) => cards()[titles().indexOf(title)];
const field = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
const search = (value: string) => fireEvent.input(field(), { target: { value } });
const text = (selector: string) => document.querySelector(selector)?.textContent.trim();
const more = () => document.querySelector<HTMLButtonElement>(".more-recents");
const menu = async (title: string) => {
  await fireEvent.contextMenu(card(title));
  await tick();
  return [...document.querySelectorAll<HTMLButtonElement>(".recent-menu button")];
};

describe("the words of a search", () => {
  const capture = (title: string, rest: Partial<RecentCapture> = {}) =>
    ({ title, path: "/tmp/x.png", ...rest }) as RecentCapture;
  const list = [
    capture("Region - Display", { path: "/tmp/screenpick-region-17-1.png" }),
    capture("Window - Über uns", { documentId: "a", sourceName: "Bericht.png" }),
    capture("base", { documentId: "b", path: "/docs/b/base.png" }),
  ];
  const found = (query: string) => findCaptures(list, query).map((entry) => list.indexOf(entry));

  it.each([
    ["", [0, 1, 2]],
    ["   ", [0, 1, 2]],
    ["REGION", [0]],
    ["region-17", [0]],
    ["display region", [0]],
    ["region uns", []],
    ["über", [1]],
    ["u\u0308ber", [1]],
    ["bericht window", [1]],
    ["tmp", []],
    // The name of every restored document in its folder.
    ["base", [2]],
    [".png", [0, 1]],
    [".*", []],
  ])("finds %j", (query, expected) => {
    expect(found(query)).toEqual(expected);
  });

  it("keeps the file name through a crop", () => {
    const cropped = rebasedCapture(list[1], {
      mode: "region",
      title: "Cropped",
      path: "/tmp/crop-1.png",
      width: 5,
      height: 5,
    });
    expect(captureFileName(cropped)).toBe("Bericht.png");
  });
});

describe("searching the Recent list", () => {
  it("is offered from a number of captures on", async () => {
    await start(many(SEARCH_FROM));
    expect(field()).toBeNull();
    cleanup();
    await start(many(SEARCH_FROM + 1));
    expect(field()).not.toBeNull();
  });

  it("shows what is found by title or file name, and how many", async () => {
    await start(many(12));
    expect(text('.recents [role="status"]')).toBe("");
    await search("shot-7");
    expect(titles()).toEqual(["Window 7"]);
    expect(text('.recents [role="status"]')).toBe("1 of 12");
    expect(card("Window 7").title).toBe("Window 7\nshot-7.png");
    await search("nothing like it");
    expect(text(".empty-recents")).toBe("No capture found");
    await fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("");
    expect(cards()).toHaveLength(12);
  });

  it("leaves the open capture open when it is filtered out", async () => {
    await start(many(12));
    await fireEvent.click(card("Region 2"));
    await search("window");
    expect(editor.currentCapture?.title).toBe("Region 2");
    expect(document.querySelector(".recent-item.active")).toBeNull();
    await search("");
    expect(document.querySelector(".recent-item.active strong")?.textContent).toBe("Region 2");
  });

  it("acts only on the selected captures it shows, and tells of the others", async () => {
    await start(many(12));
    const save = vi.spyOn(editor, "exportRecentCaptures").mockResolvedValue(null);
    const drag = vi.spyOn(editor, "dragCaptures").mockResolvedValue(null);
    for (const title of ["Region 0", "Window 1", "Window 3", "Region 4"])
      await fireEvent.click(card(title), { ctrlKey: true });
    expect(text(".hidden-selected")).toBeUndefined();

    await search("window");
    expect(text(".hidden-selected")).toBe("2 selected, not shown");
    const [item] = await menu("Window 1");
    expect(item.textContent.trim()).toBe("Save 2 images as...");
    await fireEvent.click(item);
    expect(save.mock.calls[0][0].map((entry) => entry.title)).toEqual(["Window 1", "Window 3"]);

    const pointer = (type: string, x: number) =>
      card("Window 3").dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, buttons: 1 }), {
          pointerId: 1,
          isPrimary: true,
        }),
      );
    pointer("pointerdown", 0);
    pointer("pointermove", 30);
    expect(drag.mock.calls[0][0].map((entry) => entry.title)).toEqual(["Window 1", "Window 3"]);

    // One of them alone on the screen is one capture, not a selection of four.
    await search("window 3");
    expect(await menu("Window 3")).toHaveLength(4);

    await search("");
    expect(text(".hidden-selected")).toBeUndefined();
    expect((await menu("Window 1"))[0].textContent.trim()).toBe("Save 4 images as...");
  });

  it("takes a range from what it shows", async () => {
    await start(many(12));
    await search("region");
    await fireEvent.click(card("Region 0"), { ctrlKey: true });
    await fireEvent.click(card("Region 4"), { shiftKey: true });
    await search("");
    expect(
      [...document.querySelectorAll(".recent-item.selected strong")].map((e) => e.textContent),
    ).toEqual(["Region 0", "Region 2", "Region 4"]);
  });

  it("ends when a new capture comes in, but not with a crop", async () => {
    await start(many(12));
    await search("window 3");
    editor.openCapture(editor.recentCaptures[3]);
    editor.cropRect = { x: 0, y: 0, width: 50, height: 40 };
    await editor.applyCrop();
    await tick();
    expect(editor.recentCaptures[0]).toMatchObject({ documentId: "doc-3", width: 50 });
    expect(field().value).toBe("window 3");

    editor.ingestWithoutOpening({
      mode: "region",
      title: "New one",
      path: "/tmp/new.png",
      width: 10,
      height: 10,
    });
    await tick();
    expect(field().value).toBe("");
    expect(titles()[0]).toBe("New one");

    // Its document comes later, under another key.
    await search("new.png");
    await vi.waitFor(() => expect(editor.recentCaptures[0].documentId).toBeDefined());
    await tick();
    expect(field().value).toBe("new.png");
    expect(titles()).toEqual(["New one"]);
  });
});

describe("the pages of the Recent list", () => {
  it("shows one page, and the next one with the focus on its first card", async () => {
    await start(many(RECENT_PAGE + 20));
    expect(cards()).toHaveLength(RECENT_PAGE);
    expect(more()?.textContent.trim()).toBe("Show 20 more");
    await fireEvent.click(more()!);
    await tick();
    expect(cards()).toHaveLength(RECENT_PAGE + 20);
    expect(document.activeElement).toBe(cards()[RECENT_PAGE]);
    expect(more()).toBeNull();
  });

  it("searches all pages, and starts with one again", async () => {
    await start(many(2 * RECENT_PAGE + 20));
    await fireEvent.click(more()!);
    await fireEvent.click(card("Region 98"), { ctrlKey: true });
    await search(`window ${2 * RECENT_PAGE + 1}`);
    expect(titles()).toEqual([`Window ${2 * RECENT_PAGE + 1}`]);
    await search("");
    expect(cards()).toHaveLength(RECENT_PAGE);
    expect(text(".hidden-selected")).toBe("1 selected, not shown");
  });

  it("loads a thumbnail only when its card comes near", async () => {
    await start(many(3));
    for (const image of document.querySelectorAll(".recent-item img"))
      expect(image.getAttribute("loading")).toBe("lazy");
  });
});
