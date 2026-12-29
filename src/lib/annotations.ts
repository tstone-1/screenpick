// Pure annotation data types and geometry/hit-test/color helpers.
//
// This module is deliberately free of Svelte runes and Tauri imports so it can
// be unit-tested in a plain Node environment. The stateful editor
// (`editor.svelte.ts`) imports from here and re-exports the public types.

import {
  arrowControlPoint,
  arrowGeometry,
  distanceToSegment,
  quadraticPoint,
  strokeCurve,
} from "./strokeGeometry";
export { arrowControlPoint, distanceToSegment, quadraticPoint } from "./strokeGeometry";

export type CropRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type Point = {
  x: number;
  y: number;
};

export type SampledColor = {
  point: Point;
  color: string;
};

export type PenStroke = {
  kind: "pen";
  id: number;
  points: Point[];
  color: string;
  width: number;
};

export type ArrowAnnotation = {
  kind: "arrow";
  id: number;
  start: Point;
  end: Point;
  // The point the shaft passes through at its middle. Absent on a straight
  // arrow, which is every arrow drawn before bent arrows existed.
  bend?: Point;
  color: string;
  width: number;
};

export type ShapeKind = "rectangle" | "ellipse" | "triangle" | "diamond";
export type TriangleApex = "up" | "right" | "down" | "left";
export type PolygonShapeKind = Exclude<ShapeKind, "rectangle" | "ellipse">;

export type ShapeAnnotation = {
  kind: "shape";
  id: number;
  shape: ShapeKind;
  rect: CropRect;
  // Where the point of a triangle is after the image was turned; absent means up.
  apex?: TriangleApex;
  color: string;
  width: number;
  fill: boolean;
  fillOpacity: number;
};

export type TextAnnotation = {
  kind: "text";
  id: number;
  position: Point;
  text: string;
  color: string;
  fontSize: number;
  background: boolean;
  backgroundOpacity: number;
  // Real measured glyph width (px, unscaled), stamped at commit time via canvas
  // `measureText`. The renderer always uses `measureText`; bounds/hit-testing
  // read this so the selection box and drag-clamp match the rendered text for
  // wide and non-Latin glyphs instead of the rough per-char estimate.
  measuredWidth?: number;
};

export type HighlightAnnotation = {
  kind: "highlight";
  id: number;
  rect: CropRect;
  color: string;
  opacity: number;
};

export type BlurAnnotation = {
  kind: "blur";
  id: number;
  rect: CropRect;
  radius: number;
};

// Averages the pixels under it into blocks (see canvasPixelate.ts). `blockSize`
// is in image pixels.
export type PixelateAnnotation = {
  kind: "pixelate";
  id: number;
  rect: CropRect;
  blockSize: number;
};

// A numbered circle. `position` is its center.
export type StepAnnotation = {
  kind: "step";
  id: number;
  position: Point;
  number: number;
  radius: number;
  color: string;
};

export const STEP_NUMBER_MAX = 999;

// The number of the next step: one more than the highest on the page. There is
// no counter to keep: undo, redo, delete, crop, an edited number and another
// document all change the annotations, and with them this answer. A gap in the
// middle is not filled, because the numbers after it are already in use.
export function nextStepNumber(annotations: Annotation[]): number {
  const highest = annotations.reduce(
    (max, annotation) => (annotation.kind === "step" ? Math.max(max, annotation.number) : max),
    0,
  );
  return Math.min(STEP_NUMBER_MAX, highest + 1);
}

// A freehand brush that removes screenshot content (NOT a placed object like a
// filled shape, and NOT the object eraser which deletes annotations). At export
// it is composited at the very bottom of the stack, directly over the base
// image: `color === null` punches a true transparent hole (alpha 0 in the PNG);
// a hex `color` paints an opaque swath. Annotations drawn afterwards sit on top,
// so this only ever affects the picture, never the user's marks.
export type EraseStroke = {
  kind: "erase";
  id: number;
  points: Point[];
  width: number;
  color: string | null;
};

export type CutSeamAnnotation = {
  kind: "cut";
  id: number;
  orientation: "horizontal" | "vertical";
  position: number;
  start: number;
  span: number;
  color: string;
  width: number;
  amplitude: number;
  period: number;
};

// The cut seam's dark casing (a thin outline drawn under the seam's own
// zigzag stroke, both in EditorStage's live SVG and in the flattened canvas
// export) so the seam reads against light AND dark screenshot backgrounds.
// Lives here — not in editor.svelte.ts — so annotationRendering.ts (which
// needs both for the canvas export) doesn't have to import back from the
// editor state module: that was the one module cycle in the codebase, and it only existed because these two constants
// lived on the wrong side of it. Both prior importers (annotationRendering.ts,
// EditorStage.svelte) now import from here instead.
export const CUT_SEAM_CASING_COLOR = "#20242a";
export const CUT_SEAM_CASING_EXTRA_WIDTH = 2;

export type ImageAnnotation = {
  kind: "image";
  id: number;
  rect: CropRect;
  // Embedded PNG; null is the fixed white source area left by a rectangular cut.
  dataUrl: string | null;
};

type Mark =
  | ImageAnnotation
  | PenStroke
  | ArrowAnnotation
  | ShapeAnnotation
  | TextAnnotation
  | HighlightAnnotation
  | BlurAnnotation
  | PixelateAnnotation
  | StepAnnotation
  | EraseStroke
  | CutSeamAnnotation;

// Only needed where a removed paste used to separate two paint groups.
export type Annotation = Mark & { startsGroup?: true };

export type AnnotationBounds = CropRect;

// A persisted annotation layer as it sits in `annotations.json`: the layer
// itself plus the identity of the base raster it was drawn against.
//
// `baseFile` is the file NAME of the document's base raster (`base.png`, or
// `base-<ms>-<seq>.png` after a re-base), never a full path. Rust's manifest
// stores exactly that name (`DocumentMeta::base_file` in document_store.rs) and
// derives every record's `basePath` from it, so the name is the one identity
// both ends can compare byte-for-byte: a full path carries the platform's
// separator and the user's app-data directory, neither of which is stable
// across machines or a moved data folder, while the name is ASCII generated by
// Rust and never rewritten.
//
// `null` means an un-stamped layer — every document written before the stamp
// existed, plus anything saved for a document whose base file the store does
// not know. Such a layer is applied as-is; see `annotationLayerForBase`.
export type StoredAnnotationLayer = {
  annotations: Annotation[];
  baseFile: string | null;
};

// Serialize an annotation layer for persistence (`annotations.json`), stamped
// with the base raster it was rendered against when the caller knows it.
//
// The stamp is what makes the crop/cut save survivable. Re-basing
// (`replace_document_base`) and writing the layer (`save_document`) are two
// separate IPC calls, and the first one commits the new base to the manifest —
// so a crash, a full disk, or a forced quit between them leaves the cropped
// base beside the pre-crop layer. Restoring that pair re-applies every
// annotation over an image it was never drawn on, offset by the crop origin,
// silently and permanently. A stamped layer lets the restore path notice the
// pairing is wrong and drop the layer instead of misplacing it.
//
// With no stamp this writes the bare array it always wrote, so a caller with no
// base identity in hand changes nothing about the on-disk format. The envelope
// adds ~50 bytes against document_store.rs's 8 MiB `annotations_within_limit`
// ceiling. Pasted PNGs count toward it; the editor reserves envelope headroom.
export function serializeAnnotations(
  annotations: Annotation[],
  baseFile: string | null = null,
): string {
  if (baseFile === null) return JSON.stringify(annotations);
  return JSON.stringify({ baseFile, annotations });
}

// Resolve a restored layer against the base raster the document actually holds
// now. A stamp naming a different base file means the two halves of a crop/cut
// save did not both land: the layer belongs to the pre-crop image, and applying
// it would offset every annotation. Dropping it keeps the base image and loses
// the overlay — recoverable-looking damage the user can see, rather than
// annotations sitting confidently in the wrong places.
//
// `droppedFrom` carries the stamp that was refused so the caller can name both
// identities in the diagnostics log; `null` means the layer was applied.
export function annotationLayerForBase(
  stored: StoredAnnotationLayer,
  baseFile: string,
): { annotations: Annotation[]; droppedFrom: string | null } {
  if (stored.baseFile !== null && stored.baseFile !== baseFile) {
    return { annotations: [], droppedFrom: stored.baseFile };
  }
  return { annotations: stored.annotations, droppedFrom: null };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isPoint(value: unknown): value is Point {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return isFiniteNumber(point.x) && isFiniteNumber(point.y);
}

// Stroke geometry must be non-empty, not merely an array: the renderer indexes
// `points[0]` directly for the move-to, and pointsBounds over an empty list
// returns a degenerate zero rect that hit-testing and crop then treat as a real
// annotation nobody can ever select or delete.
function isPointList(value: unknown): value is Point[] {
  return Array.isArray(value) && value.length > 0 && value.every(isPoint);
}

function isRect(value: unknown): value is CropRect {
  if (typeof value !== "object" || value === null) return false;
  const rect = value as Record<string, unknown>;
  return (
    isFiniteNumber(rect.x) &&
    isFiniteNumber(rect.y) &&
    isFiniteNumber(rect.width) &&
    isFiniteNumber(rect.height)
  );
}

const SHAPE_KINDS = new Set<ShapeKind>(["rectangle", "ellipse", "triangle", "diamond"]);
const APEXES = new Set<unknown>([undefined, "up", "right", "down", "left"]);

// Per-kind structural validation for `deserializeAnnotations`. A known `kind`
// alone is not enough to make an entry safe to hand downstream: nothing past
// this point re-checks the payload — `annotationBounds` reads `points`/`rect`
// unguarded, `cutSeamPoints` divides by `period`, EditorStage renders straight
// off the fields — so one incomplete entry throws during bounds computation or
// mid-render, and because it lives on disk it does so again on every reopen,
// leaving the document permanently unopenable. Validate what each kind's
// consumers actually dereference, and drop the entry when any of it is missing
// or the wrong type.
// A seam produced by the editor has one tooth per 16 image pixels. This
// budget covers a one-million-pixel-wide source at the normal spacing.
const MAX_CUT_SEAM_TEETH = 65_536;

function seamTeeth(span: number, period: number): number {
  return Math.max(1, Math.round(span / period));
}

type AnnotationValidator = (entry: Record<string, unknown>) => boolean;

const ANNOTATION_VALIDATORS: Record<AnnotationKind, AnnotationValidator> = {
  image: (entry) =>
    isRect(entry.rect) &&
    entry.rect.width > 0 &&
    entry.rect.height > 0 &&
    (entry.dataUrl === null ||
      (typeof entry.dataUrl === "string" &&
        /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(entry.dataUrl))),
  // At least two points: the pen tool discards a stroke that never moved, so
  // the editor cannot produce a single-point one, and a stroke with no segment
  // has nothing for hit-testing to select.
  pen: (entry) =>
    isPointList(entry.points) &&
    entry.points.length >= 2 &&
    typeof entry.color === "string" &&
    isFiniteNumber(entry.width),
  // `color: null` is the transparent-hole mode, not a missing field.
  erase: (entry) =>
    isPointList(entry.points) &&
    isFiniteNumber(entry.width) &&
    (entry.color === null || typeof entry.color === "string"),
  arrow: (entry) =>
    isPoint(entry.start) &&
    isPoint(entry.end) &&
    (entry.bend === undefined || isPoint(entry.bend)) &&
    typeof entry.color === "string" &&
    isFiniteNumber(entry.width),
  shape: (entry) =>
    SHAPE_KINDS.has(entry.shape as ShapeKind) &&
    isRect(entry.rect) &&
    // Drags are normalised to a positive-size rect before they commit, so a
    // negative extent only comes from a damaged file. It must not load:
    // `ctx.ellipse` throws on a negative radius, which would fail every export
    // and every current.png render for the document.
    entry.rect.width >= 0 &&
    entry.rect.height >= 0 &&
    APEXES.has(entry.apex) &&
    typeof entry.color === "string" &&
    isFiniteNumber(entry.width) &&
    typeof entry.fill === "boolean" &&
    isFiniteNumber(entry.fillOpacity),
  text: (entry) =>
    isPoint(entry.position) &&
    typeof entry.text === "string" &&
    typeof entry.color === "string" &&
    isFiniteNumber(entry.fontSize) &&
    typeof entry.background === "boolean" &&
    isFiniteNumber(entry.backgroundOpacity) &&
    // Optional — drafts and pre-measurement documents legitimately lack it.
    (entry.measuredWidth === undefined || isFiniteNumber(entry.measuredWidth)),
  highlight: (entry) =>
    isRect(entry.rect) && typeof entry.color === "string" && isFiniteNumber(entry.opacity),
  blur: (entry) =>
    isRect(entry.rect) &&
    entry.rect.width > 0 &&
    entry.rect.height > 0 &&
    isFiniteNumber(entry.radius) &&
    entry.radius > 0,
  // Any positive block size: the renderer raises one below its minimum. Dropping
  // the entry instead would drop a redaction.
  pixelate: (entry) =>
    isRect(entry.rect) &&
    entry.rect.width > 0 &&
    entry.rect.height > 0 &&
    isFiniteNumber(entry.blockSize) &&
    entry.blockSize > 0,
  step: (entry) =>
    isPoint(entry.position) &&
    Number.isInteger(entry.number) &&
    (entry.number as number) >= 1 &&
    (entry.number as number) <= STEP_NUMBER_MAX &&
    isFiniteNumber(entry.radius) &&
    entry.radius > 0 &&
    typeof entry.color === "string" &&
    normalizeHexColor(entry.color) === entry.color,
  cut: (entry) =>
    (entry.orientation === "horizontal" || entry.orientation === "vertical") &&
    isFiniteNumber(entry.position) &&
    isFiniteNumber(entry.start) &&
    isFiniteNumber(entry.span) &&
    typeof entry.color === "string" &&
    isFiniteNumber(entry.width) &&
    isFiniteNumber(entry.amplitude) &&
    // Strictly positive, not merely finite: cutSeamPoints derives its tooth
    // count as span/period, so a zero period yields an infinite loop rather
    // than a bad drawing.
    isFiniteNumber(entry.period) &&
    entry.period > 0 &&
    entry.span >= 0 &&
    seamTeeth(entry.span, entry.period) <= MAX_CUT_SEAM_TEETH,
};

// Parse a persisted annotation layer back into `Annotation[]`, defensively:
// disk data is untrusted (could be hand-edited or written by an older/newer
// build), so a malformed payload yields an empty layer rather than throwing,
// and any entry that isn't a structurally complete annotation of a known kind
// is dropped (see ANNOTATION_VALIDATORS above for what "complete" means per
// kind). Dropping is deliberate over repairing: a partial entry has no
// defensible default geometry, and a silently invented one would be indis-
// tinguishable from work the user actually did.
export function deserializeAnnotations(json: string): Annotation[] {
  return deserializeAnnotationLayer(json).annotations;
}

// The full persisted layer, stamp included (see `StoredAnnotationLayer`). Both
// on-disk shapes are accepted, and must stay accepted: the bare array every
// existing document holds, and the stamped envelope written since. An upgrade
// must not turn a legacy layer into a mismatch and drop the user's work, so a
// missing stamp reads as "unknown", never as "does not match".
export function deserializeAnnotationLayer(json: string): StoredAnnotationLayer {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { annotations: [], baseFile: null };
  }
  if (Array.isArray(parsed)) {
    return { annotations: validAnnotationsIn(parsed), baseFile: null };
  }
  if (typeof parsed === "object" && parsed !== null) {
    const envelope = parsed as Record<string, unknown>;
    if (Array.isArray(envelope.annotations)) {
      return {
        annotations: validAnnotationsIn(envelope.annotations),
        // A non-string stamp is read as no stamp. The layer is data we do not
        // control, and of the two readings of a damaged field, applying the
        // layer is the one that matches what an un-stamped layer already does;
        // dropping work over a malformed key would be the harsher call.
        baseFile: typeof envelope.baseFile === "string" ? envelope.baseFile : null,
      };
    }
  }
  return { annotations: [], baseFile: null };
}

// How many entries the stored layer holds before validation, or null when the
// text is not a layer at all (invalid JSON, or neither on-disk shape).
// `deserializeAnnotationLayer` answers both cases, and a layer whose entries
// all failed validation, with the same empty result as a layer that really is
// empty; the caller compares this count with what survived so that it can log
// the difference.
export function storedAnnotationEntryCount(json: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) return parsed.length;
  if (typeof parsed === "object" && parsed !== null) {
    const entries = (parsed as Record<string, unknown>).annotations;
    if (Array.isArray(entries)) return entries.length;
  }
  return null;
}

// More marks than anybody draws, but few enough to draw and to hit-test.
const MAX_DOCUMENT_ANNOTATIONS = 10_000;

// The layer of a `.screenpick` file, or null. Such a file comes from somewhere
// else, so unlike a layer from our own store it is taken as a whole or not at all:
// a dropped entry could be the one that covers something. The colors go into style
// attributes on the stage, and the limits of a single seam would allow any number
// of them.
export function readDocumentLayer(json: string): Annotation[] | null {
  let entries: unknown;
  try {
    entries = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(entries) || entries.length > MAX_DOCUMENT_ANNOTATIONS) return null;
  const layer = validAnnotationsIn(entries);
  if (layer.length !== entries.length) return null;
  let teeth = 0;
  for (const annotation of layer) {
    if (
      "color" in annotation &&
      annotation.color !== null &&
      normalizeHexColor(annotation.color) === null
    )
      return null;
    if (annotation.kind === "cut") teeth += seamTeeth(annotation.span, annotation.period);
  }
  return teeth <= MAX_CUT_SEAM_TEETH ? layer : null;
}

function validAnnotationsIn(entries: unknown[]): Annotation[] {
  const valid = entries.filter((entry): entry is Annotation => {
    if (typeof entry !== "object" || entry === null) return false;
    const candidate = entry as Record<string, unknown>;
    // Reject missing and non-finite IDs. Repair finite ID collisions below.
    if (!isFiniteNumber(candidate.id)) return false;
    if (candidate.startsGroup !== undefined && candidate.startsGroup !== true) return false;
    const kind = candidate.kind;
    if (typeof kind !== "string" || !Object.hasOwn(ANNOTATION_VALIDATORS, kind)) return false;
    return ANNOTATION_VALIDATORS[kind as AnnotationKind](candidate);
  });
  // IDs link the live selection and undo state to individual marks. Neither
  // is persisted. Re-key the layer in array order if a damaged ID collides
  // or exceeds 32 bits, reserving exact integer headroom for new marks.
  const seen = new Set<number>();
  for (const { id } of valid) {
    if (!Number.isInteger(id) || id < 1 || id > 0xffff_ffff || seen.has(id)) {
      return valid.map((annotation, index) => ({ ...annotation, id: index + 1 }));
    }
    seen.add(id);
  }
  return valid;
}

// Next free annotation id for a layer, so ids stay unique after restoring a
// persisted document (the in-process counter resets each session).
export function nextAnnotationIdFor(annotations: Annotation[]): number {
  return annotations.reduce((max, annotation) => Math.max(max, annotation.id), 0) + 1;
}

// Text geometry constants shared by the bounds math here and the renderer in
// editor.svelte.ts, so the on-screen DOM, the hit box, and the exported canvas
// all agree.
export const TEXT_BACKGROUND_PADDING_X = 6;
export const TEXT_BACKGROUND_PADDING_Y = 2;
export const TEXT_LINE_HEIGHT = 1.2;

type AnnotationKind = Annotation["kind"];
export type AnnotationLayer = "erase" | "cut" | "blur" | "highlight" | "middle" | "text" | "image";

const ANNOTATION_LAYER: Record<AnnotationKind, AnnotationLayer> = {
  image: "image",
  erase: "erase",
  cut: "cut",
  blur: "blur",
  // The same layer as blur, so whichever of the two was added last is on top
  // and reads the result of the other.
  pixelate: "blur",
  highlight: "highlight",
  pen: "middle",
  arrow: "middle",
  shape: "middle",
  step: "middle",
  text: "text",
};

export function annotationLayer(annotation: Annotation): AnnotationLayer {
  return ANNOTATION_LAYER[annotation.kind];
}

// Orders annotations top-to-bottom in the same visual stack the renderer and
// export use: text above pen/arrow/shape, those above highlights, highlights
// above blur. Within each layer the most-recently-added is on top (reverse of
// array order). Select and Erase both hit-test in this order so they target the
// same visible annotation when several overlap.
export function annotationsInVisualHitOrder(annotations: Annotation[]): Annotation[] {
  return annotationsInPaintOrder(annotations).reverse();
}

// A pasted image or cut source is a compositing boundary: it covers earlier
// marks, while annotations made afterwards can still be drawn over it.
export function annotationGroups(annotations: Annotation[]): Annotation[][] {
  const groups: Annotation[][] = [[]];
  for (const annotation of annotations) {
    if (annotation.kind === "image") groups.push([annotation], []);
    else if (annotation.startsGroup && groups[groups.length - 1].length) groups.push([annotation]);
    else groups[groups.length - 1].push(annotation);
  }
  return groups;
}

// Filtering can remove a group separator, and reordering can move its
// first mark. Transfer the boundary to the first survivor in the new order.
// Keep no image bytes or invisible annotations for a deleted paste.
export function preservePaintGroups(before: Annotation[], after: Annotation[]): Annotation[] {
  if (!before.some((a) => a.kind === "image" || a.startsGroup)) return after;
  const groupById = new Map<number, number>();
  annotationGroups(before).forEach((group, index) => {
    for (const mark of group) groupById.set(mark.id, index);
  });
  return after.map((mark, index) => {
    const previous = after[index - 1];
    const boundary =
      previous &&
      previous.kind !== "image" &&
      mark.kind !== "image" &&
      groupById.get(previous.id) !== groupById.get(mark.id);
    if (boundary) return { ...mark, startsGroup: true };
    if (!mark.startsGroup) return mark;
    const { startsGroup: _removed, ...rest } = mark;
    return rest;
  });
}

export function annotationsInPaintOrder(annotations: Annotation[]): Annotation[] {
  return annotationGroups(annotations).flatMap(paintGroup);
}

function paintGroup(annotations: Annotation[]): Annotation[] {
  if (annotations[0]?.kind === "image") return annotations;
  const erases = annotations.filter((annotation) => ANNOTATION_LAYER[annotation.kind] === "erase");
  const cuts = annotations.filter((annotation) => ANNOTATION_LAYER[annotation.kind] === "cut");
  const blurs = annotations.filter((annotation) => ANNOTATION_LAYER[annotation.kind] === "blur");
  const highlights = annotations.filter(
    (annotation) => ANNOTATION_LAYER[annotation.kind] === "highlight",
  );
  const middle = annotations.filter((annotation) => ANNOTATION_LAYER[annotation.kind] === "middle");
  const text = annotations.filter((annotation) => ANNOTATION_LAYER[annotation.kind] === "text");
  return [...erases, ...cuts, ...blurs, ...highlights, ...middle, ...text];
}

export function annotationBounds(annotation: Annotation): AnnotationBounds {
  switch (annotation.kind) {
    case "image":
      return annotation.rect;
    case "pen":
      return pointsBounds(annotation.points, annotation.width / 2);
    case "erase":
      return pointsBounds(annotation.points, annotation.width / 2);
    case "arrow":
      return pointsBounds(arrowOutlinePoints(annotation), annotation.width / 2);
    case "shape":
      return annotation.rect;
    case "highlight":
      return annotation.rect;
    case "blur":
    case "pixelate":
      return annotation.rect;
    case "step":
      return pointsBounds([annotation.position], annotation.radius);
    case "cut":
      return annotation.orientation === "horizontal"
        ? {
            x: annotation.start,
            y: annotation.position - annotation.amplitude,
            width: annotation.span,
            height: annotation.amplitude * 2,
          }
        : {
            x: annotation.position - annotation.amplitude,
            y: annotation.start,
            width: annotation.amplitude * 2,
            height: annotation.span,
          };
    case "text":
      return {
        x: annotation.position.x,
        y: annotation.position.y,
        width: estimatedTextWidth(annotation),
        height:
          annotation.fontSize * TEXT_LINE_HEIGHT +
          (annotation.background ? TEXT_BACKGROUND_PADDING_Y * 2 : 0),
      };
  }
}

// Crop tests painted pixels, while the selection rectangle describes the
// editable geometry. A wide outline or an arrowhead can be the only part
// that remains inside the crop.
function paintedBounds(annotation: Annotation): CropRect {
  const bounds = annotationBounds(annotation);
  if (annotation.kind === "shape") return expandRect(bounds, annotation.width / 2);
  if (annotation.kind === "cut") {
    return expandRect(bounds, (annotation.width + CUT_SEAM_CASING_EXTRA_WIDTH) / 2);
  }
  if (annotation.kind !== "arrow") return bounds;

  const geometry = arrowGeometry(annotation);
  if (!geometry.headPoints) return bounds;
  const points: Point[] = [...geometry.headPoints];
  if (geometry.hasLine) {
    const start = annotation.start;
    const end = geometry.base;
    const control = geometry.control;
    const shaft = [start, end];
    if (control) {
      // The exact extrema of a quadratic can fall between its sampled points.
      for (const axis of ["x", "y"] as const) {
        const t = (start[axis] - control[axis]) / (start[axis] - 2 * control[axis] + end[axis]);
        if (t > 0 && t < 1) shaft.push(quadraticPoint(start, control, end, t));
      }
    }
    const box = pointsBounds(shaft, annotation.width / 2);
    points.push({ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y + box.height });
  }
  return pointsBounds(points);
}

export function rectsIntersect(a: CropRect, b: CropRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

export function cropAnnotations(
  annotations: Annotation[],
  cropX: number,
  cropY: number,
  croppedWidth: number,
  croppedHeight: number,
): Annotation[] {
  const cropBounds = { x: 0, y: 0, width: croppedWidth, height: croppedHeight };
  return preservePaintGroups(
    annotations,
    annotations
      .map((annotation) => translateAnnotation(annotation, -cropX, -cropY))
      .filter((annotation) => rectsIntersect(paintedBounds(annotation), cropBounds)),
  );
}

export function cutoutAnnotations(
  annotations: Annotation[],
  axis: "horizontal" | "vertical",
  start: number,
  length: number,
  newWidth: number,
  newHeight: number,
): Annotation[] {
  const end = start + length;
  const newBounds = { x: 0, y: 0, width: newWidth, height: newHeight };
  return preservePaintGroups(
    annotations,
    annotations
      .flatMap((annotation) => {
        const bounds = paintedBounds(annotation);
        const boundsStart = axis === "horizontal" ? bounds.y : bounds.x;
        const boundsEnd =
          axis === "horizontal" ? bounds.y + bounds.height : bounds.x + bounds.width;

        if (boundsEnd <= start) return [annotation];
        if (boundsStart >= end) {
          return [
            translateAnnotation(
              annotation,
              axis === "horizontal" ? 0 : -length,
              axis === "horizontal" ? -length : 0,
            ),
          ];
        }
        if (boundsStart >= start && boundsEnd <= end) return [];
        if (boundsStart < start) return [annotation];
        return [
          translateAnnotation(
            annotation,
            axis === "horizontal" ? 0 : -length,
            axis === "horizontal" ? -length : 0,
          ),
        ];
      })
      .filter((annotation) => rectsIntersect(paintedBounds(annotation), newBounds)),
  );
}

// Shift-drag constraints (the Photoshop / PowerPoint / Figma convention). Both
// take the drag start, the pointer, and the image size, and keep the result
// inside the image: `start` is already clamped, so shortening along the locked
// direction always fits without bending it off the angle or the square.

// Locks a line to the nearest multiple of 45 degrees. The length is the
// pointer's projection onto that direction, so sliding along it feels the same
// as an unconstrained drag. A diagonal moves the same whole number of pixels on
// both axes, which keeps it exactly at 45 degrees after rounding.
export function snapToAngleStep(
  start: Point,
  end: Point,
  size: { width: number; height: number },
): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) return { ...start };
  const step = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  const ux = Math.round(Math.cos((step * Math.PI) / 4));
  const uy = Math.round(Math.sin((step * Math.PI) / 4));
  const projection = dx * ux + dy * uy;
  let distance = Math.max(0, Math.round(ux !== 0 && uy !== 0 ? projection / 2 : projection));
  if (ux !== 0) distance = Math.min(distance, ux > 0 ? size.width - start.x : start.x);
  if (uy !== 0) distance = Math.min(distance, uy > 0 ? size.height - start.y : start.y);
  return { x: start.x + ux * distance, y: start.y + uy * distance };
}

// The square (or circle, for an ellipse) from `start` toward the pointer, sized
// by the longer of the two drag distances.
export function squareFromPoints(
  start: Point,
  end: Point,
  size: { width: number; height: number },
): CropRect {
  const sx = end.x < start.x ? -1 : 1;
  const sy = end.y < start.y ? -1 : 1;
  const side = Math.min(
    Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)),
    sx > 0 ? size.width - start.x : start.x,
    sy > 0 ? size.height - start.y : start.y,
  );
  return {
    x: sx > 0 ? start.x : start.x - side,
    y: sy > 0 ? start.y : start.y - side,
    width: side,
    height: side,
  };
}

export function pointsBounds(points: Point[], padding = 0): AnnotationBounds {
  if (points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs) - padding;
  const minY = Math.min(...ys) - padding;
  const maxX = Math.max(...xs) + padding;
  const maxY = Math.max(...ys) + padding;
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function estimatedTextWidth(annotation: TextAnnotation): number {
  const padding = annotation.background ? TEXT_BACKGROUND_PADDING_X * 2 : 0;
  // Prefer the real measured glyph width when present; fall back to the rough
  // per-character estimate for drafts/legacy annotations that were never stamped.
  const glyphWidth =
    annotation.measuredWidth ?? annotation.text.length * annotation.fontSize * 0.58;
  return Math.max(annotation.fontSize, glyphWidth + padding);
}

export function annotationHitTest(
  annotation: Annotation,
  point: Point,
  tolerance: number,
): boolean {
  switch (annotation.kind) {
    case "image":
      return rectContains(annotation.rect, point);
    case "pen": {
      const curve = strokeCurve(annotation.points);
      if (!curve) return false;
      const radius = Math.max(tolerance, annotation.width / 2);
      let start = curve.start;
      for (const { control, end } of curve.curves) {
        if (quadraticHitTest(start, control, end, point, radius)) return true;
        start = end;
      }
      return distanceToSegment(point, start, curve.end) <= radius;
    }
    case "erase":
      return polylineHitTest(annotation.points, point, Math.max(tolerance, annotation.width / 2));
    case "arrow": {
      const { headPoints, hasLine, base, control } = arrowGeometry(annotation);
      if (!headPoints) return false;
      if (
        pointInPolygon(point, headPoints) ||
        headPoints.some(
          (vertex, i) =>
            distanceToSegment(point, vertex, headPoints[(i + 1) % headPoints.length]) <= tolerance,
        )
      )
        return true;
      if (!hasLine) return false;
      const radius = Math.max(tolerance, annotation.width / 2);
      return control
        ? quadraticHitTest(annotation.start, control, base, point, radius)
        : distanceToSegment(point, annotation.start, base) <= radius;
    }
    case "shape":
      return shapeHitTest(annotation, point, Math.max(tolerance, annotation.width / 2));
    case "step":
      return (
        Math.hypot(point.x - annotation.position.x, point.y - annotation.position.y) <=
        annotation.radius + tolerance
      );
    case "highlight":
      return rectContains(expandRect(annotation.rect, tolerance), point);
    case "blur":
    case "pixelate":
      return rectContains(expandRect(annotation.rect, tolerance), point);
    case "cut":
      return rectContains(expandRect(annotationBounds(annotation), tolerance), point);
    case "text":
      return rectContains(expandRect(annotationBounds(annotation), tolerance), point);
  }
}

export function cutSeamPoints(seam: CutSeamAnnotation): Point[] {
  const points: Point[] = [];
  const teeth = seamTeeth(seam.span, seam.period);
  if (!Number.isFinite(teeth) || teeth > MAX_CUT_SEAM_TEETH) return points;
  for (let i = 0; i <= teeth; i += 1) {
    const along = seam.start + (seam.span * i) / teeth;
    const off = seam.position + (i % 2 === 0 ? -seam.amplitude : seam.amplitude);
    points.push(seam.orientation === "horizontal" ? { x: along, y: off } : { x: off, y: along });
  }
  return points;
}

// Where the bend handle sits: on the shaft's middle, bent or straight.
export function arrowBendHandle(arrow: ArrowAnnotation): Point {
  return (
    arrow.bend ?? {
      x: (arrow.start.x + arrow.end.x) / 2,
      y: (arrow.start.y + arrow.end.y) / 2,
    }
  );
}

const ARROW_OUTLINE_SEGMENTS = 16;

// The shaft as a polyline for the selection bounds. Using the control point
// instead would make the selection box of a bent arrow twice as deep as the
// curve, because the control point lies as far beyond `bend` as `bend` lies
// from the straight line.
export function arrowOutlinePoints(arrow: ArrowAnnotation): Point[] {
  const control = arrowControlPoint(arrow);
  if (!control) return [arrow.start, arrow.end];
  const points: Point[] = [];
  for (let i = 0; i <= ARROW_OUTLINE_SEGMENTS; i += 1) {
    points.push(quadraticPoint(arrow.start, control, arrow.end, i / ARROW_OUTLINE_SEGMENTS));
  }
  return points;
}

function quadraticHitTest(
  start: Point,
  control: Point,
  end: Point,
  point: Point,
  radius: number,
): boolean {
  if (
    point.x < Math.min(start.x, control.x, end.x) - radius ||
    point.x > Math.max(start.x, control.x, end.x) + radius ||
    point.y < Math.min(start.y, control.y, end.y) - radius ||
    point.y > Math.max(start.y, control.y, end.y) + radius
  )
    return false;
  // With n equal parameter steps the maximum deviation from a chord is
  // |start - 2*control + end| / (4*n*n). Aim for 0.25 image pixels.
  const curvature = Math.hypot(start.x - 2 * control.x + end.x, start.y - 2 * control.y + end.y);
  const steps = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(curvature))));
  let previous = start;
  for (let i = 1; i <= steps; i++) {
    const next = quadraticPoint(start, control, end, i / steps);
    if (distanceToSegment(point, previous, next) <= radius) return true;
    previous = next;
  }
  return false;
}

function polylineHitTest(points: Point[], point: Point, tolerance: number): boolean {
  // Callers only pass committed pen strokes, which always have >= 2 points
  // (finishPenStroke rejects shorter drafts).
  for (let index = 1; index < points.length; index += 1) {
    if (distanceToSegment(point, points[index - 1], points[index]) <= tolerance) return true;
  }
  return false;
}

// Vertices for the polygon-based shapes (triangle, diamond) inscribed in the
// shape's bounding rect, in draw order. Rectangle and ellipse have their own
// dedicated geometry and return null here. Shared by the SVG renderer
// (EditorStage), the canvas export (annotationRendering), and hit testing so
// all three agree on the exact outline.
export function shapeOutlinePoints(
  shape: ShapeKind,
  rect: CropRect,
  apex?: TriangleApex,
): Point[] | null {
  if (shape === "triangle" || shape === "diamond") return polygonShapePoints(shape, rect, apex);
  return null;
}

export function polygonShapePoints(
  shape: PolygonShapeKind,
  rect: CropRect,
  apex: TriangleApex = "up",
): Point[] {
  const { x, y, width, height } = rect;
  const middle = { x: x + width / 2, y: y + height / 2 };
  const right = x + width;
  const bottom = y + height;
  if (shape === "diamond") {
    return [
      { x: middle.x, y },
      { x: right, y: middle.y },
      { x: middle.x, y: bottom },
      { x, y: middle.y },
    ];
  }
  const corners = [
    { x, y },
    { x: right, y },
    { x: right, y: bottom },
    { x, y: bottom },
  ];
  switch (apex) {
    case "up":
      return [{ x: middle.x, y }, corners[2], corners[3]];
    case "right":
      return [{ x: right, y: middle.y }, corners[3], corners[0]];
    case "down":
      return [{ x: middle.x, y: bottom }, corners[0], corners[1]];
    case "left":
      return [{ x, y: middle.y }, corners[1], corners[2]];
  }
}

export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  // Ray-casting (even-odd rule). Counts edge crossings of a ray cast to +x.
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const intersects =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function shapeHitTest(shape: ShapeAnnotation, point: Point, tolerance: number): boolean {
  const rect = shape.rect;
  if (!rectContains(expandRect(rect, tolerance), point)) return false;
  if (shape.shape === "rectangle") {
    if (shape.fill && rectContains(rect, point)) return true;
    const nearX =
      Math.abs(point.x - rect.x) <= tolerance ||
      Math.abs(point.x - (rect.x + rect.width)) <= tolerance;
    const nearY =
      Math.abs(point.y - rect.y) <= tolerance ||
      Math.abs(point.y - (rect.y + rect.height)) <= tolerance;
    return (
      (nearX && point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance) ||
      (nearY && point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance)
    );
  }

  const polygon = shapeOutlinePoints(shape.shape, rect, shape.apex);
  if (polygon) {
    if (shape.fill && pointInPolygon(point, polygon)) return true;
    for (let i = 0; i < polygon.length; i += 1) {
      const next = polygon[(i + 1) % polygon.length];
      if (distanceToSegment(point, polygon[i], next) <= tolerance) return true;
    }
    return false;
  }

  const rx = rect.width / 2;
  const ry = rect.height / 2;
  if (rx <= 0 || ry <= 0) return false;
  const nx = (point.x - (rect.x + rx)) / rx;
  const ny = (point.y - (rect.y + ry)) / ry;
  const value = nx * nx + ny * ny;
  if (shape.fill && value <= 1) return true;
  // The stroke has constant normal width. Adding tolerance to the radii
  // underestimates that width on a flat ellipse. Reflect into one quadrant
  // and bisect the derivative of squared distance divided by 2 sin(t) cos(t).
  // This expression increases throughout the quadrant, including axis cases
  // where the minimum is at an endpoint.
  const x = Math.abs(point.x - rect.x - rx);
  const y = Math.abs(point.y - rect.y - ry);
  let lo = 0,
    hi = Math.PI / 2;
  for (let i = 0; i < 40; i++) {
    const t = (lo + hi) / 2;
    if (ry * ry - rx * rx + (rx * x) / Math.cos(t) - (ry * y) / Math.sin(t) < 0) lo = t;
    else hi = t;
  }
  return Math.hypot(rx * Math.cos(lo) - x, ry * Math.sin(lo) - y) <= tolerance + 1e-8;
}

function rectContains(rect: CropRect, point: Point): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

// The whole image pixels a rectangle touches. A resized image gives rectangles
// with fractions, and a cover or a blur drawn with a fraction of a pixel lets
// that pixel shine through at its edge. The tolerance is for sums such as
// 100.00000000000001.
export function wholePixels(rect: CropRect): CropRect {
  const x = Math.floor(rect.x + 1e-6);
  const y = Math.floor(rect.y + 1e-6);
  return {
    x,
    y,
    width: Math.ceil(rect.x + rect.width - 1e-6) - x,
    height: Math.ceil(rect.y + rect.height - 1e-6) - y,
  };
}

function expandRect(rect: CropRect, amount: number): CropRect {
  return {
    x: rect.x - amount,
    y: rect.y - amount,
    width: rect.width + amount * 2,
    height: rect.height + amount * 2,
  };
}

export function translateAnnotation(annotation: Annotation, dx: number, dy: number): Annotation {
  switch (annotation.kind) {
    case "image":
      return {
        ...annotation,
        rect: { ...annotation.rect, x: annotation.rect.x + dx, y: annotation.rect.y + dy },
      };
    case "pen":
      return {
        ...annotation,
        points: annotation.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      };
    case "erase":
      return {
        ...annotation,
        points: annotation.points.map((point) => ({ x: point.x + dx, y: point.y + dy })),
      };
    case "arrow":
      return {
        ...annotation,
        start: { x: annotation.start.x + dx, y: annotation.start.y + dy },
        end: { x: annotation.end.x + dx, y: annotation.end.y + dy },
        ...(annotation.bend
          ? { bend: { x: annotation.bend.x + dx, y: annotation.bend.y + dy } }
          : {}),
      };
    case "shape":
      return {
        ...annotation,
        rect: { ...annotation.rect, x: annotation.rect.x + dx, y: annotation.rect.y + dy },
      };
    case "highlight":
      return {
        ...annotation,
        rect: { ...annotation.rect, x: annotation.rect.x + dx, y: annotation.rect.y + dy },
      };
    case "blur":
    case "pixelate":
      return {
        ...annotation,
        rect: { ...annotation.rect, x: annotation.rect.x + dx, y: annotation.rect.y + dy },
      };
    case "text":
    case "step":
      return {
        ...annotation,
        position: { x: annotation.position.x + dx, y: annotation.position.y + dy },
      };
    case "cut":
      return annotation.orientation === "horizontal"
        ? { ...annotation, position: annotation.position + dy, start: annotation.start + dx }
        : { ...annotation, position: annotation.position + dx, start: annotation.start + dy };
  }
}

// Accepts user/picker input in `#rgb`, `rgb`, `#rrggbb`, or `rrggbb` form and
// returns a canonical lowercase `#rrggbb`, or null if it is not a valid hex
// color. Used to validate the custom hex field before applying it.
export function normalizeHexColor(input: string): string | null {
  const hex = input.trim().replace(/^#/, "").toLowerCase();
  if (!/^([\da-f]{3}|[\da-f]{6})$/.test(hex)) return null;
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((part) => `${part}${part}`)
          .join("")
      : hex;
  return `#${full}`;
}

export function rgbToHex(red: number, green: number, blue: number): string {
  return `#${[red, green, blue]
    .map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function colorWithAlpha(color: string, alpha: number): string | null {
  const hex = color.trim().replace(/^#/, "");
  const normalized =
    hex.length === 3
      ? hex
          .split("")
          .map((part) => `${part}${part}`)
          .join("")
      : hex;
  if (!/^[\da-f]{6}$/i.test(normalized)) return null;
  const value = Number.parseInt(normalized, 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(1, alpha))})`;
}
