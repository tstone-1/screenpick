import { arrowGeometry, strokeCurve } from "./strokeGeometry";
import { blurPixels } from "./canvasBlur";
import { pixelatePixels, pixelatePlan } from "./canvasPixelate";
import { placeStepLabel, stepTextColor, type LabelInk, type StepLabel } from "./stepMarker";
import {
  annotationsInPaintOrder,
  colorWithAlpha,
  cutSeamPoints,
  polygonShapePoints,
  wholePixels,
  CUT_SEAM_CASING_COLOR,
  CUT_SEAM_CASING_EXTRA_WIDTH,
  TEXT_BACKGROUND_PADDING_X,
  TEXT_BACKGROUND_PADDING_Y,
  TEXT_LINE_HEIGHT,
  type Annotation,
  type CropRect,
  type ArrowAnnotation,
  type BlurAnnotation,
  type CutSeamAnnotation,
  type EraseStroke,
  type HighlightAnnotation,
  type PenStroke,
  type PixelateAnnotation,
  type ShapeAnnotation,
  type StepAnnotation,
  type TextAnnotation,
} from "./annotations";
import { loadImage } from "./editorCommands";
// Type-only: erased at compile time, so this adds no runtime import and cannot
// form a cycle with the editor. The type is declared in the document store.
import type { RecentCapture } from "./documentStore.svelte";

export { arrowGeometry, smoothedStrokePoints, type ArrowGeometry } from "./strokeGeometry";

const TEXT_BACKGROUND_RADIUS = 4;
const TEXT_FONT_FAMILY =
  'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const TEXT_BACKGROUND_BASE_COLOR = "#ffffff";

// Per-char fallback used when no real canvas is available (e.g. a Node test
// environment). Matches the heuristic in `estimatedTextWidth`.
const TEXT_WIDTH_FALLBACK_RATIO = 0.58;

let sharedMeasureCanvas: HTMLCanvasElement | null = null;

function measureContext(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  sharedMeasureCanvas ??= document.createElement("canvas");
  return sharedMeasureCanvas.getContext("2d");
}

// Measure the real rendered width of `text` at `fontSize` in the same font the
// canvas exporter uses, so committed text annotations can store an accurate
// width for bounds/hit-testing. Falls back to the per-char estimate when no
// canvas 2D context is available.
export function measureTextWidth(text: string, fontSize: number): number {
  const ctx = measureContext();
  if (!ctx) return text.length * fontSize * TEXT_WIDTH_FALLBACK_RATIO;
  ctx.font = `${fontSize}px ${TEXT_FONT_FAMILY}`;
  return ctx.measureText(text).width;
}

const STEP_MEASURE_PX = 100;

export const stepFont = (fontSize: number) => `700 ${fontSize}px ${TEXT_FONT_FAMILY}`;

// The number of a step marker, placed in its circle, for the stage and the
// export. Without a canvas (tests) the ink is that of an average digit.
export function stepLabel(step: StepAnnotation): StepLabel & { color: string } {
  const text = String(step.number);
  const ctx = measureContext();
  let ink: LabelInk = { left: 0, right: 0.58 * text.length, ascent: 0.72, descent: 0 };
  if (ctx) {
    ctx.font = stepFont(STEP_MEASURE_PX);
    const metrics = ctx.measureText(text);
    ink = {
      left: metrics.actualBoundingBoxLeft / STEP_MEASURE_PX,
      right: metrics.actualBoundingBoxRight / STEP_MEASURE_PX,
      ascent: metrics.actualBoundingBoxAscent / STEP_MEASURE_PX,
      descent: metrics.actualBoundingBoxDescent / STEP_MEASURE_PX,
    };
  }
  return { ...placeStepLabel(step, ink), color: stepTextColor(step.color) };
}

export function textStyle(text: TextAnnotation, zoom: number): string {
  const fontPx = text.fontSize * zoom;
  const base = `left: ${text.position.x * zoom}px; top: ${text.position.y * zoom}px; font-size: ${fontPx}px; color: ${text.color};`;
  if (!text.background) return base;

  const paddingY = TEXT_BACKGROUND_PADDING_Y * zoom;
  const paddingX = TEXT_BACKGROUND_PADDING_X * zoom;
  const radius = TEXT_BACKGROUND_RADIUS * zoom;
  const boxStyle = `padding: ${paddingY}px ${paddingX}px; border-radius: ${radius}px;`;
  const background = colorWithAlpha(TEXT_BACKGROUND_BASE_COLOR, text.backgroundOpacity);
  return background
    ? `${base} ${boxStyle} background-color: ${background};`
    : `${base} ${boxStyle}`;
}

export function strokePath(stroke: PenStroke): string {
  const curve = strokeCurve(stroke.points);
  if (!curve) return "";
  let path = `M ${curve.start.x} ${curve.start.y}`;
  for (const { control, end } of curve.curves) {
    path += ` Q ${control.x} ${control.y} ${end.x} ${end.y}`;
  }
  if (stroke.points.length > 1) path += ` L ${curve.end.x} ${curve.end.y}`;
  return path;
}

export async function renderFlattenedPng(
  capture: RecentCapture,
  annotations: Annotation[],
): Promise<Uint8Array> {
  return canvasToPngBytes(await renderFlattenedCanvas(capture, annotations));
}

export async function renderSelectionPng(
  capture: RecentCapture,
  annotations: Annotation[],
  rect: CropRect,
): Promise<string> {
  const source = await renderFlattenedCanvas(capture, annotations);
  const canvas = document.createElement("canvas");
  canvas.width = rect.width;
  canvas.height = rect.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, rect.width, rect.height);
  return canvas.toDataURL("image/png");
}

async function renderFlattenedCanvas(
  capture: RecentCapture,
  annotations: Annotation[],
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  await paintFlattened(ctx, capture, annotations, loadImage);
  return canvas;
}

async function paintFlattened(
  ctx: CanvasRenderingContext2D,
  capture: RecentCapture,
  annotations: Annotation[],
  load: typeof loadImage,
  painted?: (annotation: Annotation) => void,
) {
  const image = await load(capture.assetUrl);

  await ensureTextFontsReady(annotations);

  ctx.canvas.width = capture.width;
  ctx.canvas.height = capture.height;
  ctx.drawImage(image, 0, 0, capture.width, capture.height);

  for (const annotation of annotationsInPaintOrder(annotations)) {
    if (annotation.kind === "image" && annotation.dataUrl !== null) {
      const image = await load(annotation.dataUrl);
      const { x, y, width, height } = wholePixels(annotation.rect);
      ctx.drawImage(image, x, y, width, height);
    } else {
      drawAnnotation(ctx, annotation);
    }
    painted?.(annotation);
  }
}

// One pixelate annotation's blocks as the export has them, for the stage.
export type PixelateTile = { rect: CropRect; canvas: HTMLCanvasElement };

export async function renderPixelateTiles(
  canvas: HTMLCanvasElement,
  capture: RecentCapture,
  annotations: Annotation[],
  load: typeof loadImage,
): Promise<Map<number, PixelateTile>> {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  const tiles = new Map<number, PixelateTile>();
  await paintFlattened(ctx, capture, annotations, load, (annotation) => {
    if (annotation.kind !== "pixelate") return;
    const plan = pixelatePlan(annotation.rect, annotation.blockSize, canvas);
    if (!plan) return;
    const { left, top, right, bottom } = plan.area;
    const rect = { x: left, y: top, width: right - left, height: bottom - top };
    const tile = document.createElement("canvas");
    tile.width = rect.width;
    tile.height = rect.height;
    const tctx = tile.getContext("2d");
    if (!tctx) throw new Error("Canvas 2D context unavailable.");
    tctx.drawImage(canvas, left, top, rect.width, rect.height, 0, 0, rect.width, rect.height);
    tiles.set(annotation.id, { rect, canvas: tile });
  });
  return tiles;
}

export function drawAnnotation(ctx: CanvasRenderingContext2D, annotation: Annotation) {
  switch (annotation.kind) {
    case "image": {
      if (annotation.dataUrl !== null) throw new Error("Image must be decoded before drawing.");
      ctx.save();
      ctx.fillStyle = "#ffffff";
      const { x, y, width, height } = wholePixels(annotation.rect);
      ctx.fillRect(x, y, width, height);
      ctx.restore();
      break;
    }
    case "pen":
      drawPenStroke(ctx, annotation);
      break;
    case "arrow":
      drawArrow(ctx, annotation);
      break;
    case "shape":
      drawShape(ctx, annotation);
      break;
    case "text":
      drawText(ctx, annotation);
      break;
    case "highlight":
      drawHighlight(ctx, annotation);
      break;
    case "blur":
      drawBlur(ctx, annotation);
      break;
    case "pixelate":
      drawPixelate(ctx, annotation);
      break;
    case "step":
      drawStep(ctx, annotation);
      break;
    case "erase":
      drawErase(ctx, annotation);
      break;
    case "cut":
      drawCutSeam(ctx, annotation);
      break;
    default: {
      const _exhaustive: never = annotation;
      throw new Error(
        `Unknown annotation kind: ${(_exhaustive as { kind?: string }).kind ?? "unknown"}`,
      );
    }
  }
}

function drawCutSeam(ctx: CanvasRenderingContext2D, seam: CutSeamAnnotation) {
  const [first, ...rest] = cutSeamPoints(seam);
  if (!first) return;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(first.x, first.y);
  for (const point of rest) ctx.lineTo(point.x, point.y);
  ctx.strokeStyle = CUT_SEAM_CASING_COLOR;
  ctx.lineWidth = seam.width + CUT_SEAM_CASING_EXTRA_WIDTH;
  ctx.stroke();
  ctx.strokeStyle = seam.color;
  ctx.lineWidth = seam.width;
  ctx.stroke();
  ctx.restore();
}

function drawPenStroke(ctx: CanvasRenderingContext2D, stroke: PenStroke) {
  const curve = strokeCurve(stroke.points);
  if (!curve) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.beginPath();
  ctx.moveTo(curve.start.x, curve.start.y);
  for (const { control, end } of curve.curves) {
    ctx.quadraticCurveTo(control.x, control.y, end.x, end.y);
  }
  ctx.lineTo(curve.end.x, curve.end.y);
  ctx.stroke();
  ctx.restore();
}

// The image eraser. `color === null` punches a true transparent hole via
// `destination-out` (the PNG ends up with alpha 0 there); a hex color paints an
// opaque swath. Because `erase` sorts first in paint order it runs directly over
// the base image — `destination-out` therefore only clears the screenshot, and
// the save/restore returns the context to source-over for every later draw.
function drawErase(ctx: CanvasRenderingContext2D, erase: EraseStroke) {
  const [first, ...rest] = erase.points;
  if (!first) return;
  const paint = erase.color ?? "#000000";
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = erase.width;
  ctx.strokeStyle = paint;
  ctx.fillStyle = paint;
  if (erase.color === null) ctx.globalCompositeOperation = "destination-out";
  if (rest.length === 0) {
    ctx.beginPath();
    ctx.arc(first.x, first.y, erase.width / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    for (const point of rest) ctx.lineTo(point.x, point.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawArrow(ctx: CanvasRenderingContext2D, arrow: ArrowAnnotation) {
  const geometry = arrowGeometry(arrow);
  ctx.save();
  ctx.strokeStyle = arrow.color;
  ctx.fillStyle = arrow.color;
  ctx.lineWidth = arrow.width;
  if (geometry.hasLine) {
    ctx.beginPath();
    ctx.moveTo(arrow.start.x, arrow.start.y);
    if (geometry.control) {
      ctx.quadraticCurveTo(
        geometry.control.x,
        geometry.control.y,
        geometry.base.x,
        geometry.base.y,
      );
    } else {
      ctx.lineTo(geometry.base.x, geometry.base.y);
    }
    ctx.stroke();
  }
  if (geometry.headPoints) {
    const [tip, left, right] = geometry.headPoints;
    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(left.x, left.y);
    ctx.lineTo(right.x, right.y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawText(ctx: CanvasRenderingContext2D, text: TextAnnotation) {
  if (text.text.length === 0) return;
  ctx.save();
  ctx.font = `${text.fontSize}px ${TEXT_FONT_FAMILY}`;
  ctx.textBaseline = "top";

  const paddingX = text.background ? TEXT_BACKGROUND_PADDING_X : 0;
  const paddingY = text.background ? TEXT_BACKGROUND_PADDING_Y : 0;
  if (text.background) {
    const metrics = ctx.measureText(text.text);
    const lineBoxHeight = text.fontSize * TEXT_LINE_HEIGHT;
    const rectWidth = metrics.width + TEXT_BACKGROUND_PADDING_X * 2;
    const rectHeight = lineBoxHeight + TEXT_BACKGROUND_PADDING_Y * 2;
    const background = colorWithAlpha(TEXT_BACKGROUND_BASE_COLOR, text.backgroundOpacity);
    if (background) {
      ctx.fillStyle = background;
      roundedRect(
        ctx,
        text.position.x,
        text.position.y,
        rectWidth,
        rectHeight,
        TEXT_BACKGROUND_RADIUS,
      );
      ctx.fill();
    }
  }

  const halfLeading = (text.fontSize * (TEXT_LINE_HEIGHT - 1)) / 2;
  ctx.fillStyle = text.color;
  ctx.fillText(text.text, text.position.x + paddingX, text.position.y + paddingY + halfLeading);
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, shape: ShapeAnnotation) {
  const { x, y, width, height } = shape.rect;
  ctx.save();
  ctx.strokeStyle = shape.color;
  ctx.lineWidth = shape.width;
  if (shape.fill) {
    ctx.fillStyle = colorWithAlpha(shape.color, shape.fillOpacity) ?? shape.color;
  }

  if (shape.shape === "rectangle") {
    if (shape.fill) ctx.fillRect(x, y, width, height);
    ctx.strokeRect(x, y, width, height);
  } else if (shape.shape === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
    if (shape.fill) ctx.fill();
    ctx.stroke();
  } else {
    const polygon = polygonShapePoints(shape.shape, shape.rect, shape.apex);
    ctx.lineJoin = "round";
    ctx.beginPath();
    polygon.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
    if (shape.fill) ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function drawStep(ctx: CanvasRenderingContext2D, step: StepAnnotation) {
  const label = stepLabel(step);
  ctx.save();
  ctx.fillStyle = step.color;
  ctx.beginPath();
  ctx.arc(step.position.x, step.position.y, step.radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = label.color;
  ctx.font = stepFont(label.fontSize);
  ctx.fillText(label.text, label.x, label.y);
  ctx.restore();
}

function drawHighlight(ctx: CanvasRenderingContext2D, highlight: HighlightAnnotation) {
  const { x, y, width, height } = highlight.rect;
  ctx.save();
  ctx.fillStyle = colorWithAlpha(highlight.color, highlight.opacity) ?? highlight.color;
  ctx.fillRect(x, y, width, height);
  ctx.restore();
}

function drawBlur(ctx: CanvasRenderingContext2D, blur: BlurAnnotation) {
  if (blur.rect.width <= 0 || blur.rect.height <= 0) return;
  const { x, y, width, height } = wholePixels(blur.rect);
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(ctx.canvas.width, x + width);
  const bottom = Math.min(ctx.canvas.height, y + height);
  if (right <= left || bottom <= top || blur.radius <= 0) return;

  const pad = 3 * Math.ceil(blur.radius);
  const sx = Math.max(0, left - pad);
  const sy = Math.max(0, top - pad);
  const sw = Math.min(ctx.canvas.width, right + pad) - sx;
  const sh = Math.min(ctx.canvas.height, bottom + pad) - sy;
  if (!("filter" in Object.getPrototypeOf(ctx))) {
    // WKWebView accepts assigning a JS property named filter even when its
    // renderer ignores it. Export actual blurred pixels on those runtimes.
    const pixels = ctx.getImageData(sx, sy, sw, sh);
    blurPixels(pixels, blur.radius);
    ctx.putImageData(pixels, sx, sy, left - sx, top - sy, right - left, bottom - top);
    return;
  }

  const temp = document.createElement("canvas");
  temp.width = sw;
  temp.height = sh;
  const tctx = temp.getContext("2d");
  if (!tctx) throw new Error("Could not allocate a canvas for the blur.");
  tctx.filter = `blur(${blur.radius}px)`;
  tctx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, right - left, bottom - top);
  ctx.clip();
  ctx.drawImage(temp, sx, sy);
  ctx.restore();
}

// Redaction: nothing of the original may remain in the exported file. The blocks
// are written with putImageData because it replaces pixels. Drawing them would
// blend, and a block that is partly transparent (over an erased area) would let
// the original through.
function drawPixelate(ctx: CanvasRenderingContext2D, pixelate: PixelateAnnotation) {
  const plan = pixelatePlan(pixelate.rect, pixelate.blockSize, ctx.canvas);
  if (!plan) return;
  const { area, source } = plan;
  const pixels = ctx.getImageData(
    source.left,
    source.top,
    source.right - source.left,
    source.bottom - source.top,
  );
  pixelatePixels(pixels, plan);
  ctx.putImageData(
    pixels,
    source.left,
    source.top,
    area.left - source.left,
    area.top - source.top,
    area.right - area.left,
    area.bottom - area.top,
  );
}

async function ensureTextFontsReady(annotations: Annotation[]) {
  if (!("fonts" in document)) return;
  const fonts = document.fonts;
  await fonts.ready;
  const sizes = new Set(
    annotations
      .filter((annotation): annotation is TextAnnotation => annotation.kind === "text")
      .map((annotation) => annotation.fontSize),
  );
  await Promise.all([...sizes].map((size) => fonts.load(`${size}px ${TEXT_FONT_FAMILY}`)));
}

export function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Canvas PNG export failed."));
        return;
      }
      blob.arrayBuffer().then(
        (buffer) => resolve(new Uint8Array(buffer)),
        (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
      );
    }, "image/png");
  });
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const limitedRadius = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + limitedRadius, y);
  ctx.lineTo(x + width - limitedRadius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + limitedRadius);
  ctx.lineTo(x + width, y + height - limitedRadius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - limitedRadius, y + height);
  ctx.lineTo(x + limitedRadius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - limitedRadius);
  ctx.lineTo(x, y + limitedRadius);
  ctx.quadraticCurveTo(x, y, x + limitedRadius, y);
  ctx.closePath();
}
