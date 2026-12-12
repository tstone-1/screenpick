// Loaded by blur-export-probe.swift through Vite in a disposable webview.
import { mount, tick } from "svelte";
import Stage from "./lib/EditorStage.svelte";
import { editor } from "./lib/editor.svelte.ts";
import { cropAnnotations, type Annotation } from "./lib/annotations.ts";
import { renderFlattenedPng } from "./lib/annotationRendering.ts";

export async function checkPaint() {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const image = new Image();
  // Removing a paste outside the crop must not expose covered text.
  canvas.width = 200;
  canvas.height = 100;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const base = {
    width: 200,
    height: 100,
    assetUrl: canvas.toDataURL(),
    path: "probe.png",
    title: "Probe",
    mode: "region",
  };
  const text: Annotation = {
    kind: "text",
    id: 1,
    position: { x: 10, y: 10 },
    text: "TEST",
    fontSize: 18,
    color: "#000000",
    background: false,
    backgroundOpacity: 0,
  };
  const paste: Annotation = {
    kind: "image",
    id: 2,
    rect: { x: 170, y: 1, width: 20, height: 30 },
    dataUrl: null,
  };
  const cover: Annotation = {
    kind: "shape",
    id: 3,
    shape: "rectangle",
    color: "#ffffff",
    fill: true,
    fillOpacity: 1,
    width: 2,
    rect: { x: 0, y: 0, width: 140, height: 70 },
  };
  async function ink(layer: Annotation[]) {
    const png = await renderFlattenedPng(base, layer);
    image.src = URL.createObjectURL(new Blob([png.slice()], { type: "image/png" }));
    await image.decode();
    ctx.drawImage(image, 0, 0);
    URL.revokeObjectURL(image.src);
    return ctx.getImageData(5, 5, 120, 60).data.filter((v, i) => i % 4 === 0 && v < 128).length;
  }
  const layer = [text, paste, cover];
  const cropped = cropAnnotations(layer, 0, 0, 150, 100);
  if (!(await ink([text])) || cropped.length !== 2 || !cropped.some((a) => a.id === text.id))
    throw new Error("Crop or text control failed");
  if ((await ink(layer)) || (await ink(cropped))) throw new Error("Covered text is visible");

  // Sample the real stacking order at a point inside both elements.
  editor.openCapture(base);
  editor.annotations = [{ ...paste, rect: { x: 0, y: 0, width: 200, height: 100 } }];
  const target = document.createElement("div");
  target.style.cssText = "position:fixed;inset:0;z-index:9999";
  document.body.prepend(target);
  mount(Stage, { target });
  for (const tool of ["crop", "cut"] as const) {
    editor.activeTool = tool;
    editor.cropRect = editor.cutBand = { x: 10, y: 10, width: 60, height: 50 };
    await tick();
    const selection = target.querySelector<HTMLElement>("." + tool + "-selection");
    const source = target.querySelector<HTMLElement>(".cut-source");
    if (!selection || !source) throw new Error("No stage for " + tool);
    for (const node of [selection, source]) node.style.pointerEvents = "auto";
    const bounds = selection.getBoundingClientRect();
    const stack = document.elementsFromPoint(bounds.x + 5, bounds.y + 5);
    if (stack.indexOf(selection) < 0 || stack.indexOf(selection) >= stack.indexOf(source))
      throw new Error("Incorrect stacking for " + tool);
  }
}
