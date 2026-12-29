// Loaded by blur-export-probe.swift through Vite in a disposable webview.
import { mount, tick } from "svelte";
import Stage from "./lib/EditorStage.svelte";
import { editor } from "./lib/editor.svelte.ts";
import { cropAnnotations, type Annotation } from "./lib/annotations.ts";
import { renderFlattenedPng } from "./lib/annotationRendering.ts";

// Pixelate must leave no original pixel in the PNG, over an erased area either,
// where a block is partly transparent.
async function checkPixelate() {
  const canvas = document.createElement("canvas");
  canvas.width = 120;
  canvas.height = 90;
  const ctx = canvas.getContext("2d")!;
  const noise = ctx.createImageData(120, 90);
  let seed = 1;
  for (let i = 0; i < noise.data.length; i += 4) {
    seed = (seed * 48271) % 2147483647;
    noise.data.fill(seed % 2 ? 255 : 0, i, i + 3);
    noise.data[i + 3] = 255;
  }
  ctx.putImageData(noise, 0, 0);
  const base = {
    width: 120,
    height: 90,
    assetUrl: canvas.toDataURL(),
    path: "pixelate-probe.png",
    title: "Probe",
    mode: "region",
  };
  const erase: Annotation = {
    kind: "erase",
    id: 1,
    points: [
      { x: 20, y: 22 },
      { x: 60, y: 22 },
    ],
    width: 14,
    color: null,
  };
  const pixelate: Annotation = {
    kind: "pixelate",
    id: 2,
    rect: { x: 10, y: 10, width: 70, height: 50 },
    blockSize: 16,
  };
  async function originals(layer: Annotation[]) {
    const png = await renderFlattenedPng(base, layer);
    const image = new Image();
    image.src = URL.createObjectURL(new Blob([png.slice()], { type: "image/png" }));
    await image.decode();
    URL.revokeObjectURL(image.src);
    ctx.clearRect(0, 0, 120, 90);
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(10, 10, 70, 50);
    return data.filter((v, i) => i % 4 === 0 && (v < 16 || v > 239)).length;
  }
  if ((await originals([])) !== 3500) throw new Error("Pixelate control failed");
  for (const layer of [[pixelate], [erase, pixelate]]) {
    const count = await originals(layer);
    if (count > 0) throw new Error(`${count} original pixels under a pixelate`);
  }
}

// On real canvases: stripes under a blur that covers the whole image, with an
// erased line through it. Nothing may come out close to black or white.
async function checkBlur() {
  const size = 80;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "black";
  for (let x = 0; x < size; x += 8) ctx.fillRect(x, 0, 4, size);
  const base = {
    width: size,
    height: size,
    assetUrl: canvas.toDataURL(),
    path: "blur-probe.png",
    title: "Probe",
    mode: "region",
  };
  const erase: Annotation = {
    kind: "erase",
    id: 1,
    points: [
      { x: 40, y: 20 },
      { x: 40, y: 60 },
    ],
    width: 20,
    color: null,
  };
  const blur: Annotation = {
    kind: "blur",
    id: 2,
    rect: { x: 0, y: 0, width: size, height: size },
    radius: 4,
  };
  for (const layer of [[blur], [erase, blur]]) {
    const png = await renderFlattenedPng(base, layer);
    const image = await createImageBitmap(new Blob([png.slice()], { type: "image/png" }));
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, size, size);
    for (let i = 0; i < data.length; i += 4) {
      // The canvas rounds the color of an almost transparent pixel.
      if (data[i + 3] >= 32 && (data[i] < 90 || data[i] > 165))
        throw new Error(`Gray ${data[i]} under a blur at ${(i / 4) % size}`);
    }
  }
}

export async function checkPaint() {
  await checkPixelate();
  await checkBlur();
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
