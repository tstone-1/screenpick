import { commands, type CaptureResult, type DocumentRecord } from "./bindings";
import { logWarn } from "./diagnosticsLog";
import { copyPngBytesToClipboard, loadImage, startFileDrag, toAssetUrl } from "./editorCommands";

// Pure one-line pass-throughs called directly on `commands` (see the N9 note
// in editorCommands.ts) — locally re-aliased to the `*Ipc` naming this module
// uses for every IPC call, so call sites don't need to know which of the two
// modules a given command came from. Only the crop/cut commands live here now
// — the document-record commands moved to documentStore.svelte.ts, and the
// clipboard/reveal commands moved to editorExport.ts, alongside the rest of
// their respective responsibilities (see the module-split seam comment below
// class EditorState).
const { cropCapture: cropCaptureIpc, cutoutCapture: cutoutCaptureIpc } = commands;
import {
  annotationBounds,
  annotationGroups,
  preservePaintGroups,
  annotationHitTest,
  annotationLayer,
  annotationsInVisualHitOrder,
  arrowBendHandle,
  cropAnnotations,
  cutoutAnnotations,
  distanceToSegment,
  cutSeamPoints,
  nextAnnotationIdFor,
  nextStepNumber,
  normalizeHexColor,
  rgbToHex,
  snapToAngleStep,
  squareFromPoints,
  translateAnnotation,
  type Annotation,
  type ArrowAnnotation,
  type BlurAnnotation,
  type CropRect,
  type CutSeamAnnotation,
  type EraseStroke,
  type HighlightAnnotation,
  type ImageAnnotation,
  type PenStroke,
  type PixelateAnnotation,
  type Point,
  type SampledColor,
  type ShapeAnnotation,
  type ShapeKind,
  type StepAnnotation,
  type TextAnnotation,
} from "./annotations";
import {
  arrowGeometry as buildArrowGeometry,
  measureTextWidth,
  renderFlattenedPng,
  renderSelectionPng,
  strokePath as buildStrokePath,
  textStyle as buildTextStyle,
  type ArrowGeometry,
} from "./annotationRendering";
import {
  DocumentStore,
  rebasedCapture,
  recentCapturePatchForRecord,
  recentThumbnailUrl,
  workspaceKeyFor,
  type CaptureWorkspaceState,
  type EditorSnapshot,
  type EditorView,
  type RecentCapture,
} from "./documentStore.svelte";
import {
  copyCapturePath as copyCapturePathOp,
  copyToClipboard as copyToClipboardOp,
  exportRecentCaptures as exportRecentCapturesOp,
  revealCapture as revealCaptureOp,
  saveEditableCopy as saveEditableCopyOp,
  saveFlattenedPng,
  slugifyCaptureTitle,
} from "./editorExport";
import { errorText } from "./errorText";
import { BLUR_RADIUS_MIN } from "./canvasBlur";
import { PIXELATE_BLOCK_MIN } from "./canvasPixelate";
import { cropRatio, fitRatio, ratioRect, type CropPreset } from "./cropPresets";
import {
  orientedSize,
  resizeProblem,
  transformAnnotations,
  type ImageTransform,
  type Size,
} from "./imageTransform";
import { orientPastedSections, transformedImage } from "./imageTransformRendering";

export type { CaptureResult };
export type { RecentCapture, EditorView };
export type {
  Annotation,
  ArrowAnnotation,
  BlurAnnotation,
  CropRect,
  CutSeamAnnotation,
  EraseStroke,
  HighlightAnnotation,
  PenStroke,
  PixelateAnnotation,
  Point,
  ShapeAnnotation,
  ShapeKind,
  StepAnnotation,
  TextAnnotation,
};
// Re-exported (like slugifyCaptureTitle) so +page.svelte keeps taking its
// editor surface from this one module rather than reaching into the store.
export { slugifyCaptureTitle, recentThumbnailUrl, BLUR_RADIUS_MIN, PIXELATE_BLOCK_MIN };

// A picture as an export would hand it out, and whether the editor still shows it.
export type ExportedPicture = { bytes: Uint8Array; isCurrent: () => boolean };

export type AnnotationStylePatch =
  | Partial<Pick<PenStroke, "color" | "width">>
  | Partial<Pick<ArrowAnnotation, "color" | "width">>
  | Partial<Pick<ShapeAnnotation, "color" | "width" | "fill" | "fillOpacity">>
  | Partial<Pick<TextAnnotation, "color" | "fontSize" | "background" | "backgroundOpacity">>
  | Partial<Pick<HighlightAnnotation, "color" | "opacity">>
  | Partial<Pick<BlurAnnotation, "radius">>
  | Partial<Pick<PixelateAnnotation, "blockSize">>
  | Partial<Pick<StepAnnotation, "color" | "radius" | "number">>;

type SelectionDrag = {
  id: number;
  last: Point;
  historyRecorded: boolean;
  // Set when the drag started on a selected arrow's bend handle: the drag then
  // bends the arrow and does not move it.
  bend?: true;
};

type EraserDrag = {
  erasedIds: Set<number>;
  historyRecorded: boolean;
};

const RECENT_COLOR_LIMIT = 8;

// How long after the last annotation change to persist the document (annotations
// JSON + a freshly flattened current.png). Coalesces rapid edits into one write.
const DOCUMENT_SAVE_DEBOUNCE_MS = 500;

// How many snapshots each undo/redo stack retains, so a long session can't grow
// history without bound (a snapshot holds a whole annotation layer). Both
// directions share the cap: `historyPast` keeps the newest via `slice(-N)`,
// `historyFuture` keeps the newest via `slice(0, N)` — it is ordered
// nearest-first. Every push site must use this, or undo and redo drift apart.
const HISTORY_LIMIT = 50;

export const ERASER_RADIUS_MIN = 4;
export const ERASER_RADIUS_MAX = 48;
const ERASER_RADIUS_DEFAULT = 16;

// Image-eraser brush diameter (the "Erase area" tool that removes screenshot
// pixels), distinct from the object eraser's hit-test radius above.
export const ERASE_AREA_WIDTH_MIN = 6;
export const ERASE_AREA_WIDTH_MAX = 120;
const ERASE_AREA_WIDTH_DEFAULT = 28;
// Default solid color offered when the user switches the image eraser out of
// transparent mode. Black is the conventional redaction fill.
const ERASE_AREA_COLOR_DEFAULT = "#000000";

type SampleCanvas = {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
};

export const PEN_COLORS = ["#d73535", "#f0b429", "#1c7c6d", "#2f6fed", "#222831"] as const;
export const PEN_WIDTH_MIN = 1;
export const PEN_WIDTH_MAX = 20;

// Shared misclick threshold: drags smaller than this on the relevant axis are
// discarded instead of committed to history.
const MIN_COMMITTED_ANNOTATION_PX = 4;

// The bend handle of a selected arrow, in screen pixels: how near a press must
// be to grab it, and how near the straight line a bend becomes straight again.
// Both are divided by the zoom where they are used. They are editor chrome and
// never exported.
const BEND_HANDLE_GRAB_PX = 9;
const BEND_STRAIGHTEN_PX = 5;

// The annotations placed by a rectangle drag. `arrow` is excluded on purpose —
// it is a two-point drag, not a rect (see the rectangle-tools section below).
type RectDragAnnotation =
  ShapeAnnotation | HighlightAnnotation | BlurAnnotation | PixelateAnnotation;

// What one rectangle tool has to supply to share the drag implementation: where
// its draft lives, how to build one, and whether placing it selects it. The
// accessors are closures rather than field names so the `$state` fields stay
// directly reactive and the whole thing stays type-safe per annotation kind.
type RectDragSpec<A extends RectDragAnnotation> = {
  tool: Tool;
  getDraft: () => A | null;
  setDraft: (draft: A | null) => void;
  getStart: () => Point | null;
  setStart: (start: Point | null) => void;
  makeDraft: (start: Point, id: number) => A;
  selectOnPlace: boolean;
  // Shift draws equal width and height. Only the shape tool: a square
  // highlight, blur or pixelate has no use the free drag lacks.
  squareWithShift: boolean;
};

function bytesOfDataUrl(dataUrl: string): Uint8Array {
  return Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
}

// The document store takes 8 MiB of annotation JSON; the rest is for its envelope.
function annotationsFit(annotations: Annotation[]): boolean {
  return new TextEncoder().encode(JSON.stringify(annotations)).length < 8 * 1024 * 1024 - 1024;
}

export const SHAPE_FILL_OPACITY_MIN = 0;
export const SHAPE_FILL_OPACITY_MAX = 1;
export const SHAPE_FILL_OPACITY_STEP = 0.05;
const SHAPE_FILL_OPACITY_DEFAULT = 0.2;

// Single source of truth for the selectable shapes: drives the picker buttons
// (order shown), the selection-panel label, and keeps the union exhaustive.
export const SHAPE_LABELS: Record<ShapeKind, string> = {
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  triangle: "Triangle",
  diamond: "Diamond",
};
export const SHAPE_KINDS = Object.keys(SHAPE_LABELS) as ShapeKind[];

export const HIGHLIGHT_OPACITY_MIN = 0.1;
export const HIGHLIGHT_OPACITY_MAX = 0.8;
export const HIGHLIGHT_OPACITY_STEP = 0.05;
const HIGHLIGHT_OPACITY_DEFAULT = 0.35;

export const BLUR_RADIUS_MAX = 32;
const BLUR_RADIUS_DEFAULT = 10;

export const PIXELATE_BLOCK_MAX = 96;
const PIXELATE_BLOCK_DEFAULT = 24;

export const STEP_RADIUS_MIN = 10;
export const STEP_RADIUS_MAX = 64;
const STEP_RADIUS_DEFAULT = 20;

export const TEXT_FONT_SIZE_MIN = 12;
export const TEXT_FONT_SIZE_MAX = 72;
export const TEXT_BACKGROUND_OPACITY_MIN = 0.1;
export const TEXT_BACKGROUND_OPACITY_MAX = 1;
export const TEXT_BACKGROUND_OPACITY_STEP = 0.05;

const CUT_SEAM_AMPLITUDE_DEFAULT = 6;
const CUT_SEAM_PERIOD_DEFAULT = 16;
const CUT_SEAM_WIDTH_DEFAULT = 2;
const CUT_SEAM_COLOR_DEFAULT = "#ffffff";
// CUT_SEAM_CASING_COLOR / CUT_SEAM_CASING_EXTRA_WIDTH moved to annotations.ts
// (they were the one thing making annotationRendering.ts import back from
// this module). Import them from
// "./annotations" directly.

export type Tool =
  | "region"
  | "select"
  | "crop"
  | "cut"
  | "pen"
  | "arrow"
  | "shape"
  | "highlight"
  | "blur"
  | "pixelate"
  | "step"
  | "text"
  | "erase"
  | "erase-area"
  | "color"
  | "hand";

// How far past the centered position the frame may be dragged. Keeps a comfort
// margin so the user can pull a frame edge clear of the rulers / window border
// to draw on it, without letting the frame be flung entirely out of view.
const PAN_EDGE_OVERSCROLL = 80;
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 4;

// Per-tool pointer-event lifecycle. Each tool owns its drag handlers; the
// editor exposes a `tools` registry keyed by `Tool` so call sites
// (`EditorStage.svelte`) can dispatch with a single map lookup instead of
// maintaining parallel pointerDown/Move/Up/Cancel tables that drift each
// time a tool is added.
export interface ToolHandlers {
  onPointerDown?(event: PointerEvent): void | Promise<void>;
  onPointerMove?(event: PointerEvent): void | Promise<void>;
  onPointerUp?(event: PointerEvent): void;
  onPointerCancel?(): void;
}

// --- Module split ---
//
// `EditorState` used to own eight distinct responsibilities in one ~2450-line
// class. Two of them are now separate modules that `EditorState` composes:
//
//   - documentStore.svelte.ts: the recents strip, workspace caching, seeded
//     (restored-from-disk) annotations, retention/eviction, and the actual
//     document-record I/O (create/persist/load/delete).
//   - editorExport.ts: export/clipboard/reveal/drag-out — plain functions,
//     no state of their own, taking the capture/annotations they need as
//     parameters.
//
// Per-tool gesture code (crop, cut, pen, arrow, shape, ...) is explicitly OUT
// of scope for this pass and stays below, unchanged.
//
// THE SEAM: `document`, `currentCapture`, `annotations`, `cropRect`,
// `historyPast`/`historyFuture`, and the undo/redo snapshot contract
// (#snapshot/#restore/#recordHistory/undo/redo) all stay right here on
// EditorState, rather than moving into DocumentStore. Every per-tool gesture
// method reads and writes these directly (`this.annotations = [...]`, `this.
// cropRect`, ...), and per-tool gesture modules are out of scope this pass —
// moving this state out from under them would mean rewriting nearly every
// gesture method just to reach through an extra layer. DocumentStore instead
// receives the values it needs to persist/cache as plain parameters (see
// #persistCurrentDocument, #pushRecent, openCapture, ... below) and hands
// back plain values (a DocumentRecord, a cached CaptureWorkspaceState) for
// EditorState to fold back onto its own fields. `recentCaptures` and
// `persistError` DO live on DocumentStore (nothing here mutates document
// identity/persistence-status data directly), so EditorState exposes them via
// thin delegating getters below — preserving `editor.recentCaptures` /
// `editor.persistError` as before for every consumer.
export class EditorState {
  document = $state<EditorView | null>(null);
  currentCapture = $state<RecentCapture | null>(null);
  activeTool = $state<Tool>("select");
  cropRect = $state<CropRect | null>(null);
  cropDraft = $state<CropRect | null>(null);
  cropDragStart = $state<{ x: number; y: number } | null>(null);
  // A setting for the next frame, not part of the document or its history.
  cropPreset = $state<CropPreset>("free");
  cropPending = $state(false);
  regionRect = $state<CropRect | null>(null);
  regionDraft = $state<CropRect | null>(null);
  regionDragStart = $state<Point | null>(null);
  regionPending = $state(false);
  regionClipboard = $state<Omit<ImageAnnotation, "id" | "kind"> | null>(null);
  #regionGeneration = 0;
  cutAxis = $state<"horizontal" | "vertical">("horizontal");
  cutBand = $state<CropRect | null>(null);
  cutDraft = $state<CropRect | null>(null);
  cutDragStart = $state<Point | null>(null);
  cutPending = $state(false);
  transformPending = $state(false);
  // Each of these replaces the image when it finishes, so one at a time.
  rebasePending = $derived(this.cropPending || this.cutPending || this.transformPending);
  exportPending = $state(false);
  copyPending = $state(false);
  clipboardBusy = $derived(this.copyPending || this.regionPending);
  annotations = $state<Annotation[]>([]);
  penDraft = $state<PenStroke | null>(null);
  arrowDraft = $state<ArrowAnnotation | null>(null);
  shapeDraft = $state<ShapeAnnotation | null>(null);
  shapeKind = $state<ShapeKind>("rectangle");
  shapeDragStart = $state<Point | null>(null);
  // Shift held during an arrow or shape drag: the arrow locks to 45-degree
  // steps, the shape to equal width and height. `#drawPointer` is the last
  // pointer position of that drag, so pressing or releasing Shift without
  // moving the mouse redraws the draft at once (setConstrainModifier).
  #constrainHeld = false;
  #drawPointer: Point | null = null;
  shapeFill = $state(false);
  shapeFillOpacity = $state(SHAPE_FILL_OPACITY_DEFAULT);
  highlightDraft = $state<HighlightAnnotation | null>(null);
  highlightOpacity = $state(HIGHLIGHT_OPACITY_DEFAULT);
  highlightDragStart = $state<Point | null>(null);
  blurDraft = $state<BlurAnnotation | null>(null);
  blurRadius = $state(BLUR_RADIUS_DEFAULT);
  blurDragStart = $state<Point | null>(null);
  pixelateDraft = $state<PixelateAnnotation | null>(null);
  pixelateBlockSize = $state(PIXELATE_BLOCK_DEFAULT);
  pixelateDragStart = $state<Point | null>(null);
  stepDraft = $state<StepAnnotation | null>(null);
  stepRadius = $state(STEP_RADIUS_DEFAULT);
  nextStep = $derived(nextStepNumber(this.annotations));
  textDraft = $state<TextAnnotation | null>(null);
  textFontSize = $state(24);
  textBackground = $state(true);
  textBackgroundOpacity = $state(0.72);
  selectedAnnotationId = $state<number | null>(null);
  selectionDrag = $state<SelectionDrag | null>(null);
  eraserRadius = $state(ERASER_RADIUS_DEFAULT);
  eraserPointer = $state<Point | null>(null);
  eraserDrag = $state<EraserDrag | null>(null);
  // Image eraser ("Erase area"): a brush that removes screenshot pixels.
  // `eraseAreaTransparent` toggles between punching a transparent hole (default)
  // and painting `eraseAreaColor`. The in-flight stroke is `eraseAreaDraft`;
  // `eraseAreaPointer` drives the brush-size cursor preview.
  eraseAreaWidth = $state(ERASE_AREA_WIDTH_DEFAULT);
  eraseAreaTransparent = $state(true);
  eraseAreaColor = $state<string>(ERASE_AREA_COLOR_DEFAULT);
  eraseAreaDraft = $state<EraseStroke | null>(null);
  eraseAreaPointer = $state<Point | null>(null);
  penColor = $state<string>(PEN_COLORS[0]);
  penWidth = $state(4);
  colorSample = $state<SampledColor | null>(null);
  recentColors = $state<string[]>([]);
  historyPast = $state<EditorSnapshot[]>([]);
  historyFuture = $state<EditorSnapshot[]>([]);
  canUndo = $derived(this.historyPast.length > 0);
  canRedo = $derived(this.historyFuture.length > 0);
  selectedAnnotation = $derived(
    this.annotations.find((annotation) => annotation.id === this.selectedAnnotationId) ?? null,
  );
  selectedAnnotationBounds = $derived(
    this.selectedAnnotation ? annotationBounds(this.selectedAnnotation) : null,
  );
  // Where the stage draws the bend handle; null unless an arrow is selected.
  selectedArrowBendHandle = $derived(
    this.selectedAnnotation?.kind === "arrow" ? arrowBendHandle(this.selectedAnnotation) : null,
  );
  selectionCanBringForward = $derived.by(() => this.#selectionLayerIndex().forward);
  selectionCanSendBackward = $derived.by(() => this.#selectionLayerIndex().backward);
  canvasStage = $state<HTMLDivElement | null>(null);
  imageFrame = $state<HTMLDivElement | null>(null);
  // True while a pan drag is in flight; drives the grab/grabbing cursor.
  panning = $state(false);

  // The document/session store — recents, workspace cache, seeded
  // annotations, retention, and persistence I/O. See the seam comment above.
  #documentStore = new DocumentStore();

  get recentCaptures(): RecentCapture[] {
    return this.#documentStore.recentCaptures;
  }

  // User-visible signal that the most recent document-persistence attempt
  // (create, autosave, or crop/cut re-base) failed — sanitized message; full
  // detail always goes to the diagnostics log (console + on-disk log file)
  // alongside it. Rendered as a status-bar badge (+page.svelte) next to
  // the status line, which plays the same role for capture-side failures.
  // Cleared on the next successful persist. Lives on DocumentStore (every
  // write that can set it happens there); this getter preserves
  // `editor.persistError` for existing consumers.
  get persistError(): string | null {
    return this.#documentStore.persistError;
  }

  #panLast: { x: number; y: number } | null = null;
  #panPointerId: number | null = null;
  #resizeObserver: ResizeObserver | null = null;
  #toolHandlers: Record<Tool, ToolHandlers> | null = null;
  #nextAnnotationId = 1;
  #sampleCanvas: HTMLCanvasElement | null = null;
  #sampleContext: CanvasRenderingContext2D | null = null;
  #sampleCanvasCapturePath: string | null = null;
  #sampleRequestId = 0;
  #selectionEditDirty = false;
  // Debounce handle for persisting the current document's annotations + render.
  // Stays here (not on DocumentStore) because scheduling needs to re-read the
  // LIVE `this.document`/`this.annotations` at fire time, not a value snapshot
  // taken when the timer was armed — see #scheduleDocumentSave.
  #saveTimer: ReturnType<typeof setTimeout> | null = null;
  // create_document round trips still in flight, keyed by the capture path they
  // were started for. A capture is unsaveable until its create resolves — every
  // write path checks `documentId` and returns without it — so anything that
  // must not silently no-op waits here first (#settlePendingCreate). Keyed by
  // path rather than holding a single promise because rapid captures overlap:
  // the second create must not make a caller waiting on the first think it has
  // landed. Entries remove themselves when the round trip settles.
  #pendingCreates = new Map<string, Promise<void>>();
  // Persistence identity is not undoable. Early snapshots resolve it here.
  #createdIdentities = new Map<
    string,
    Pick<RecentCapture, "documentId" | "currentPath" | "sourceName">
  >();
  #pendingFlushes = new Set<Promise<unknown>>();
  #documentGeneration = 0;

  setupResize() {
    if (typeof ResizeObserver === "undefined") return;
    this.#resizeObserver = new ResizeObserver(() => this.refreshFitZoom());
    if (this.canvasStage) this.#resizeObserver.observe(this.canvasStage);
  }

  teardownResize() {
    this.#resizeObserver?.disconnect();
    this.#resizeObserver = null;
  }

  openCapture(capture: RecentCapture) {
    // A capture from a global shortcut can arrive while a text is being typed.
    this.commitTextDraft();
    this.#documentGeneration += 1;
    this.#saveCurrentWorkspace();
    const saved = this.#documentStore.getWorkspace(capture);
    if (saved) {
      this.#restoreWorkspace(saved);
      return;
    }
    this.historyPast = [];
    this.historyFuture = [];
    this.#nextAnnotationId = 1;
    this.#installCapture(capture);
    // First open of a persisted document restored from disk: seed its saved
    // annotation layer (history starts fresh — undo stacks are session-only).
    const seeded = capture.documentId
      ? this.#documentStore.takeSeededAnnotations(capture.documentId)
      : undefined;
    if (seeded) {
      this.annotations = seeded;
      this.#nextAnnotationId = nextAnnotationIdFor(seeded);
    }
  }

  // Null every mid-gesture / transient field. Shared by #installCapture (new
  // capture) and #restore (undo/redo) so the two can't drift as tools are added
  // — a new tool's draft field only needs adding here, in one place.
  //
  // This is the TRANSIENT half; #snapshot is the COMMITTED half, and the two
  // deliberately enumerate different fields. Committed tool output lives in
  // `annotations` (which #snapshot persists), so a new tool needs a #snapshot
  // entry ONLY if it commits state outside `annotations` — otherwise adding it
  // here is enough.
  #resetTransientState() {
    this.cancelRegion();
    this.cropDraft = null;
    this.cropDragStart = null;
    this.cutBand = null;
    this.cutDraft = null;
    this.cutDragStart = null;
    this.penDraft = null;
    this.arrowDraft = null;
    this.shapeDraft = null;
    this.shapeDragStart = null;
    this.highlightDraft = null;
    this.highlightDragStart = null;
    this.blurDraft = null;
    this.blurDragStart = null;
    this.pixelateDraft = null;
    this.pixelateDragStart = null;
    this.stepDraft = null;
    this.textDraft = null;
    this.selectedAnnotationId = null;
    this.selectionDrag = null;
    this.eraserPointer = null;
    this.eraserDrag = null;
    this.eraseAreaDraft = null;
    this.eraseAreaPointer = null;
    this.colorSample = null;
    this.#selectionEditDirty = false;
  }

  #installCapture(capture: RecentCapture) {
    this.currentCapture = capture;
    this.cropRect = null;
    this.cutBand = null;
    this.annotations = [];
    this.#resetTransientState();
    // New capture path: the cached sample canvas belongs to the old image.
    this.#sampleCanvas = null;
    this.#sampleContext = null;
    this.#sampleCanvasCapturePath = null;
    this.#sampleRequestId += 1;
    const fitZoom = this.#fitZoomFor(capture);
    this.document = {
      capture,
      zoom: fitZoom,
      fitZoom,
      mode: "fit",
      panX: 0,
      panY: 0,
    };
  }

  ingestCompleted(payload: CaptureResult): RecentCapture {
    const capture = { ...payload, assetUrl: toAssetUrl(payload.path) };
    this.openCapture(capture);
    this.#pushRecent(capture);
    void this.#createDocumentFor(capture);
    return capture;
  }

  ingestWithoutOpening(payload: CaptureResult): RecentCapture {
    const capture = { ...payload, assetUrl: toAssetUrl(payload.path) };
    this.#pushRecent(capture);
    void this.#createDocumentFor(capture);
    return capture;
  }

  // A document from a `.screenpick` file: a new one, with its annotations. One that
  // is not opened gets a workspace first, so that no moment exists in which the
  // strip, an export or a drag has the image without what covers it.
  ingestDocument(payload: CaptureResult, annotations: Annotation[], open: boolean): RecentCapture {
    const capture = { ...payload, assetUrl: toAssetUrl(payload.path) };
    if (open) {
      this.openCapture(capture);
      this.annotations = annotations;
      this.#nextAnnotationId = nextAnnotationIdFor(annotations);
    } else {
      const fitZoom = this.#fitZoomFor(capture);
      this.#documentStore.saveWorkspace(capture, {
        document: { capture, zoom: fitZoom, fitZoom, mode: "fit", panX: 0, panY: 0 },
        currentCapture: capture,
        cropRect: null,
        annotations,
        nextAnnotationId: nextAnnotationIdFor(annotations),
        historyPast: [],
        historyFuture: [],
      });
    }
    this.#pushRecent(capture);
    void this.#createDocumentFor(capture);
    if (!open && annotations.length > 0) {
      // The open document is saved once it has its identity.
      const pending = this.#persistCapture(capture, annotations);
      this.#pendingFlushes.add(pending);
      void pending.finally(() => this.#pendingFlushes.delete(pending));
    }
    return capture;
  }

  // Create the persistent document backing a freshly captured image. Runs in the
  // background so capture stays instant: the capture is shown immediately as an
  // in-memory entry, then "upgraded" with its document identity once the store
  // write resolves (DocumentStore.createDocumentFor). A failure leaves the
  // capture usable but unpersisted (DocumentStore already recorded persistError).
  async #createDocumentFor(capture: RecentCapture): Promise<void> {
    const pending = (async () => {
      const record = await this.#documentStore.createDocumentFor(capture);
      if (record) this.#attachDocumentIdentity(capture, record);
    })();
    this.#pendingCreates.set(capture.path, pending);
    try {
      await pending;
    } finally {
      this.#pendingCreates.delete(capture.path);
    }
  }

  // Resolve creation for the operation's original capture. Awaiting this yields
  // even when creation already finished; callers must own their input snapshot
  // and recheck the document generation before touching live editor state.
  async #settlePendingCreate(capture: RecentCapture | null | undefined): Promise<void> {
    if (!capture || capture.documentId) return;
    const pending = this.#pendingCreates.get(capture.path);
    if (pending) await pending;
  }

  // Fold a newly-created document's identity onto the in-memory capture across
  // every place it is referenced (recents, the open document, current), and
  // migrate its session workspace from the path key to the document-id key so
  // subsequent saves/lookups line up. If annotations were drawn during the
  // create window, persist them now.
  #attachDocumentIdentity(original: RecentCapture, record: DocumentRecord) {
    // The capture may have been closed (or evicted from the strip) while the
    // create round trip was in flight. closeDocument could not delete anything
    // then, because the capture had no documentId yet, so the record that just
    // arrived belongs to nobody and would reappear at the next launch.
    const stillOpen = this.document?.capture.path === original.path;
    const inRecents = this.#documentStore.recentCaptures.some(
      (capture) => capture.path === original.path,
    );
    if (!stillOpen && !inRecents) {
      this.#documentStore.discardDocument({ ...original, documentId: record.id });
      return;
    }
    if (!this.#createdIdentities.has(original.path)) {
      this.#createdIdentities.set(original.path, {
        documentId: record.id,
        currentPath: record.currentPath,
        sourceName: record.sourceName ?? undefined,
      });
    }
    // Match by path, NOT by object identity (`capture === original`, which this
    // used to do and which can never be true in the running app). `original` is
    // the raw capture object; every candidate below is read back out of a
    // `$state` field, and Svelte's client runtime hands those back as proxies.
    // A proxy is never `===` to the object it wraps, and two `$state` fields
    // holding the same object hand out two DIFFERENT proxies — so the identity
    // check refused the open document every time, leaving the capture with no
    // documentId and turning every later save and crop re-base into a silent
    // no-op (26.9.0's log lines are what finally named it).
    //
    // The suite could not see this: `.svelte.ts` modules imported under
    // `environment: "node"` compile in SSR mode, where `$state` is a plain
    // value and identity holds. The regression test for this therefore runs
    // under jsdom — see editorDocumentIdentity.component.test.ts.
    //
    // Path is a safe key here: capture paths are unique per capture, and the
    // crop/cut case the identity check was written for installs a capture at a
    // NEW path (#installCapture), so it still cannot be re-matched. The
    // `!documentId` clause keeps an already-upgraded capture from being
    // re-stamped with a different record's id.
    const matches = (capture: RecentCapture) =>
      capture.path === original.path && !capture.documentId;
    const upgrade = (capture: RecentCapture): RecentCapture => ({
      ...capture,
      documentId: record.id,
      currentPath: record.currentPath,
      sourceName: record.sourceName ?? undefined,
      dirty: record.dirty,
    });

    this.#documentStore.upgradeRecentCapture(matches, upgrade);
    if (this.document && matches(this.document.capture)) {
      this.document = { ...this.document, capture: upgrade(this.document.capture) };
    }
    // Post-condition, not an else-branch: the open document is this record's
    // capture by path, so by now it must carry the identity. If it doesn't,
    // #persistCurrentDocument returns before every save and every crop re-base
    // for as long as it stays open, and nothing else reports it — no IPC
    // failed, so no persistError badge appears either. This is the line that
    // named the identity-match bug above; it stays as the tripwire for the
    // next way this can break.
    if (this.document?.capture.path === original.path && !this.document.capture.documentId) {
      logWarn(
        `document identity not attached to the open capture (id=${record.id}, path=${original.path})`,
      );
    }
    if (this.currentCapture && matches(this.currentCapture)) {
      this.currentCapture = upgrade(this.currentCapture);
    }

    this.#documentStore.migrateWorkspaceKey(original, record.id);

    // create_document copied `original.path` into base.png — the document's
    // base is already in sync with it, so record that as the last-persisted
    // base rather than leaving it untracked (which would force a redundant
    // re-base on the very first save).
    this.#documentStore.recordLastPersistedBasePath(record.id, original.path);

    // Capture the user may have annotated before the document existed.
    if (this.document?.capture.documentId === record.id && this.annotations.length > 0) {
      this.#scheduleDocumentSave();
    }
  }

  // Populate the strip from persisted documents at startup. The editor opens
  // empty; clicking a tab opens that document with its saved annotations (their
  // layers are seeded here, applied on first open). Delegates entirely to
  // DocumentStore.loadPersistedDocuments — this class only supplies the live
  // `document`/`currentCapture` retention needs (typically both null at
  // startup, but forwarded live for correctness regardless).
  async loadPersistedDocuments(): Promise<void> {
    await this.#documentStore.loadPersistedDocuments(
      this.document?.capture ?? null,
      this.currentCapture,
    );
  }

  // Queue a debounced persist of the current document. No-op when the current
  // capture isn't a persisted document (in-memory/test captures), so the editor's
  // core stays free of IPC in those paths.
  #scheduleDocumentSave() {
    if (!this.document?.capture.documentId) return;
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      void this.#persistCurrentDocument();
    }, DOCUMENT_SAVE_DEBOUNCE_MS);
  }

  // Persist any pending debounced save immediately. Called before switching away
  // from a document so a reschedule for the next document can't cancel the
  // outgoing one's write (run while `this.document` still points at the outgoing
  // document, inside `#saveCurrentWorkspace`).
  #flushDocumentSave() {
    const capture = this.document?.capture;
    const annotations = this.annotations;
    const pendingCreate = capture && this.#pendingCreates.has(capture.path);
    // A drag or erase still in progress has changed the annotations since its
    // one history entry, possibly after the debounce already fired, so it
    // counts as pending work even with no timer armed (a capture hotkey can
    // switch documents mid-gesture). So does a slider or colour edit still
    // held: it records history once at its start, later live updates arm
    // nothing, and the reset that follows the switch clears the flag, so the
    // change/blur that would have saved the final value never does.
    const gestureMoved =
      this.selectionDrag?.historyRecorded === true ||
      this.eraserDrag?.historyRecorded === true ||
      this.#selectionEditDirty;
    const needsSave = this.#saveTimer || gestureMoved || (pendingCreate && annotations.length > 0);
    if (this.#saveTimer) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    if (!capture || !needsSave) return;
    // Capture ownership and detach the timer synchronously, before a switch.
    const pending = this.#persistCapture(capture, annotations);
    this.#pendingFlushes.add(pending);
    void pending.finally(() => this.#pendingFlushes.delete(pending));
  }

  // Awaitable flush, for callers that must know the write landed rather than
  // merely that it was started — specifically the exit handshake, where the
  // process is about to end and a fire-and-forget write would lose the race.
  // Resolves immediately when nothing is pending.
  //
  // A null `#saveTimer` does NOT mean nothing is pending: #scheduleDocumentSave
  // nulls the timer the moment it FIRES, so a debounced persist that started
  // half a second ago is mid-write with no timer left to find. Returning there
  // is what let `confirm_exit` reach `app.exit(0)` while the webview was still
  // writing. The timer only answers "is there work not yet started"; the
  // store's per-document chains answer "is there work not yet finished", and
  // the exit path needs both drained — including work started by callers that
  // never went through the timer at all (crop/cut's re-base persist).
  async flushPendingSave(): Promise<void> {
    this.commitTextDraft();
    this.#flushDocumentSave();
    while (this.#pendingFlushes.size > 0) {
      await Promise.all(this.#pendingFlushes);
    }
    await this.#documentStore.settlePersists();
  }

  #withDocumentIdentity(capture: RecentCapture): RecentCapture {
    return capture.documentId
      ? capture
      : { ...capture, ...this.#createdIdentities.get(capture.path) };
  }

  // Write the current document's annotation layer + a freshly flattened
  // current.png to the store (DocumentStore.persistDocument does the actual
  // IPC/recents-patch work — see the rebase-tracking rationale there), and
  // reflect the returned dirty/currentPath back onto `document`/`currentCapture`
  // — the two fields DocumentStore can't reach itself (see the seam comment
  // above class EditorState).
  async #persistCurrentDocument(
    options: { replaceBase?: boolean } = {},
  ): Promise<DocumentRecord | null> {
    return this.#persistCapture(this.document?.capture, this.annotations, options);
  }

  async #persistCapture(
    original: RecentCapture | undefined,
    annotations: Annotation[],
    options: { replaceBase?: boolean; reuseRender?: boolean } = {},
  ): Promise<DocumentRecord | null> {
    if (original && !original.documentId) await this.#settlePendingCreate(original);
    const capture = original && this.#withDocumentIdentity(original);
    if (!capture?.documentId) {
      // Routine for in-memory/test captures that were never persisted as
      // documents. It is NOT routine when there is work to write: a document
      // that lost (or never received) its identity silently drops every save
      // and every crop re-base from here on, with nothing on screen and
      // nothing in the log to say so. Say so.
      if (capture && (annotations.length > 0 || options.replaceBase)) {
        logWarn(
          `save skipped: capture has no documentId (path=${capture.path}, annotations=${annotations.length}, replaceBase=${options.replaceBase === true})`,
        );
      }
      return null;
    }
    const saved = await this.#documentStore.persistDocument(capture, annotations, options);
    if (saved) {
      const patch = recentCapturePatchForRecord(saved);
      // Deliberately does NOT patch title/width/height from `saved` — the
      // live in-memory capture (already updated by #installCapture at
      // crop/cut time, or restored by undo/redo's #restore) is the source of
      // truth for the working raster's dimensions. `saved`'s title/width/
      // height were themselves derived from the live capture at the moment
      // persistDocument called replaceDocumentBase above, so on the happy
      // path they already agree; overwriting from `saved` only matters on a
      // race where a further crop/undo landed between that call and this one
      // resolving — and in that race the in-memory value is the newer,
      // correct one, not `saved`'s. (recentCapturePatchForRecord enforces
      // this by construction: it only ever touches currentPath/dirty.)
      if (this.document && this.document.capture.documentId === saved.id) {
        this.document = { ...this.document, capture: patch(this.document.capture) };
      }
      if (this.currentCapture?.documentId === saved.id) {
        this.currentCapture = patch(this.currentCapture);
      }
    }
    return saved;
  }

  setEditorZoom(zoom: number) {
    if (!this.document) return;
    this.cropDraft = null;
    this.cropDragStart = null;
    const rounded = this.#roundZoom(zoom);
    // Changing zoom changes the frame size, so the existing pan may now exceed
    // its allowed range — re-clamp against the new dimensions.
    const pan = this.#clampPan(this.document.panX, this.document.panY, rounded);
    this.document = {
      ...this.document,
      zoom: rounded,
      panX: pan.x,
      panY: pan.y,
      mode: "custom",
    };
  }

  // Wheel and pinch zoom: keep the image point under the pointer where it is.
  // The zoom is not rounded to whole percents as the buttons' is, because a
  // slow pinch arrives in steps smaller than one percent.
  zoomAt(zoom: number, clientX: number, clientY: number) {
    if (!this.document || !this.canvasStage) return;
    this.cropDraft = null;
    this.cropDragStart = null;
    const { capture, panX, panY, zoom: oldZoom } = this.document;
    const newZoom = this.#clamp(zoom, ZOOM_MIN, ZOOM_MAX);
    const bounds = this.canvasStage.getBoundingClientRect();
    const ratio = newZoom / oldZoom;
    const anchored = (pointer: number, start: number, stage: number, pan: number, size: number) => {
      const fromCenter = pointer - (start + stage / 2);
      // The edge overscroll grows with the overflow instead of starting at half
      // the stage, so zooming out glides to the center: once the image fits,
      // two-finger scroll no longer moves it and could not bring it back.
      const overflow = Math.max(0, size * newZoom - stage);
      const limit = overflow / 2 + Math.min(stage, overflow) / 2;
      return this.#clamp(fromCenter - (fromCenter - pan) * ratio, -limit, limit);
    };
    this.document = {
      ...this.document,
      zoom: newZoom,
      panX: anchored(clientX, bounds.left, bounds.width, panX, capture.width),
      panY: anchored(clientY, bounds.top, bounds.height, panY, capture.height),
      mode: "custom",
    };
  }

  // Two-finger scroll or mouse wheel. Moves only along an axis on which part of
  // the image is off-screen, so a stray swipe cannot push a fitting image away.
  scrollView(deltaX: number, deltaY: number) {
    if (!this.document) return;
    const overflows = this.#frameOverflow();
    const dx = overflows.x ? -deltaX : 0;
    const dy = overflows.y ? -deltaY : 0;
    if (dx !== 0 || dy !== 0) this.panBy(dx, dy);
  }

  setFitZoom() {
    if (!this.document) return;
    const fitZoom = this.#fitZoomFor(this.document.capture);
    this.document = {
      ...this.document,
      fitZoom,
      zoom: fitZoom,
      mode: "fit",
      panX: 0,
      panY: 0,
    };
  }

  // Translate the preview by a screen-space delta, clamped so the frame can't
  // be dragged fully out of view. View-only — deliberately not recorded in
  // undo history.
  panBy(dx: number, dy: number) {
    if (!this.document) return;
    const pan = this.#clampPan(
      this.document.panX + dx,
      this.document.panY + dy,
      this.document.zoom,
    );
    this.document = { ...this.document, panX: pan.x, panY: pan.y };
  }

  startPan(event: PointerEvent) {
    if (!this.document) return;
    this.#panLast = { x: event.clientX, y: event.clientY };
    this.#panPointerId = event.pointerId;
    this.panning = true;
    this.imageFrame?.setPointerCapture?.(event.pointerId);
  }

  updatePan(event: PointerEvent) {
    if (this.#panLast === null || !this.document) return;
    const dx = event.clientX - this.#panLast.x;
    const dy = event.clientY - this.#panLast.y;
    this.#panLast = { x: event.clientX, y: event.clientY };
    this.panBy(dx, dy);
  }

  finishPan() {
    if (this.#panPointerId !== null && this.imageFrame?.hasPointerCapture?.(this.#panPointerId)) {
      this.imageFrame.releasePointerCapture(this.#panPointerId);
    }
    this.#panLast = null;
    this.#panPointerId = null;
    this.panning = false;
  }

  undo() {
    const previous = this.historyPast.at(-1);
    if (!previous) return;
    this.historyPast = this.historyPast.slice(0, -1);
    this.historyFuture = [this.#snapshot(), ...this.historyFuture].slice(0, HISTORY_LIMIT);
    this.#restore(previous, "live");
    this.#scheduleDocumentSave();
  }

  redo() {
    const next = this.historyFuture[0];
    if (!next) return;
    this.historyFuture = this.historyFuture.slice(1);
    this.historyPast = [...this.historyPast, this.#snapshot()].slice(-HISTORY_LIMIT);
    this.#restore(next, "live");
    this.#scheduleDocumentSave();
  }

  refreshFitZoom() {
    if (!this.document) return;
    const fitZoom = this.#fitZoomFor(this.document.capture);
    const zoom = this.document.mode === "fit" ? fitZoom : this.document.zoom;
    // The stage was resized, so the centered position (and thus the pan clamp)
    // shifted. Fit mode stays centered; custom mode re-clamps its pan.
    const pan =
      this.document.mode === "fit"
        ? { x: 0, y: 0 }
        : this.#clampPan(this.document.panX, this.document.panY, zoom);
    this.document = {
      ...this.document,
      fitZoom,
      zoom,
      panX: pan.x,
      panY: pan.y,
    };
  }

  async exportCapture(openInEditor = false): Promise<string | null> {
    if (!this.document || this.exportPending) return null;
    const capture = this.document.capture;
    this.exportPending = true;
    try {
      return await this.exportRecentCapture(capture, openInEditor);
    } finally {
      this.exportPending = false;
    }
  }

  // Save the open document as a `.screenpick` file, with the image below the
  // annotations and the annotations next to it.
  async saveEditableCopy(): Promise<string | null> {
    if (!this.document) return "No screenshot to save.";
    const capture = this.#exportSourceFor(this.document.capture);
    const error = this.#handoffError(capture);
    if (error) return error;
    return saveEditableCopyOp(capture, this.annotations);
  }

  // Save a recent capture to a user-chosen PNG, flattening its annotations over
  // the base so "Save image as..." matches what the user sees (consistent with
  // copy-path). Annotations come from the live layer if it's the open document,
  // else its session workspace or restored layer. Returns an error, or null.
  async exportRecentCapture(capture: RecentCapture, openInEditor = false): Promise<string | null> {
    const source = this.#exportSourceFor(capture);
    const error = this.#handoffError(source);
    if (error) return error;
    return saveFlattenedPng(source, this.#annotationsForCapture(source), openInEditor);
  }

  // Batch "Save images as...": save several recent captures into a single
  // user-chosen folder in one go (used by the Recent list's multi-selection
  // context menu). See editorExport.ts's exportRecentCaptures for the naming/
  // de-dup/error-summary behavior. Pair every raster with its layer before
  // the dialog and writes, since the user can edit while earlier files save.
  async exportRecentCaptures(captures: RecentCapture[]): Promise<string | null> {
    const snapshots = this.#handoffSnapshots(captures);
    if (typeof snapshots === "string") return snapshots;
    return exportRecentCapturesOp(snapshots);
  }

  #handoffSnapshots(captures: RecentCapture[]) {
    const snapshots = [];
    for (const selected of captures) {
      const capture = this.#exportSourceFor(selected);
      const error = this.#handoffError(capture);
      if (error) return error;
      snapshots.push({ capture, annotations: this.#annotationsForCapture(capture) });
    }
    return snapshots;
  }

  // The capture to render for a strip entry. The annotation layer of the open
  // document is the live one, in the coordinates of the image the editor
  // shows, so that image is what it must be drawn on. An entry object can be
  // older than the last crop, cut, undo or redo (a context menu opened before
  // it), and its image would then not match the layer. A text that is still
  // being typed in the open document is committed first, so that the picture
  // handed out is the one on the stage.
  #exportSourceFor(capture: RecentCapture): RecentCapture {
    const selected = this.#withDocumentIdentity(capture);
    const open = this.document?.capture;
    if (open && workspaceKeyFor(open) === workspaceKeyFor(selected)) {
      this.commitTextDraft();
      return open;
    }
    const cached = this.#documentStore.getWorkspace(selected)?.document?.capture;
    return cached ? this.#withDocumentIdentity(cached) : selected;
  }

  // Best-known annotation layer for a capture: the live layer when it's the open
  // document, otherwise its cached session workspace or its restored-from-disk
  // seeded layer (empty if none is known). Lets export/flatten act on any strip
  // entry, not just the open one.
  #annotationsForCapture(capture: RecentCapture): Annotation[] {
    return this.#documentStore.annotationsForCapture(capture, this.document, this.annotations);
  }

  // Neither the reduced layer nor the previous current.png is a verified
  // rendition after an incomplete restore. A read action must preserve both.
  #handoffError(capture: RecentCapture): string | null {
    return this.#documentStore.hasIncompleteRestore(capture)
      ? `Cannot share "${capture.title}" because its saved annotations could not be fully restored.`
      : null;
  }

  // Persist the selected snapshot, including a switched-away workspace whose
  // save is still queued. A failed save must never hand out older pixels.
  async #recentArtifactPath(capture: RecentCapture): Promise<string> {
    const source = this.#exportSourceFor(capture);
    const error = this.#handoffError(source);
    if (error) throw new Error(error);
    return this.#artifactForSnapshot(source, this.#annotationsForCapture(source));
  }

  async #artifactForSnapshot(
    source: RecentCapture,
    annotations: Annotation[],
    reuseRender = false,
  ): Promise<string> {
    const saved = await this.#persistCapture(source, annotations, { reuseRender });
    if (saved) return saved.currentPath;
    // A clean in-memory capture already is its flattened PNG. Never substitute
    // it for an edited document, or a stale current.png after a failed save.
    if (
      !source.documentId &&
      !this.#withDocumentIdentity(source).documentId &&
      annotations.length === 0
    ) {
      return source.path;
    }
    throw new Error(
      this.#documentStore.errorFor(this.#withDocumentIdentity(source)) ||
        "Could not save the selected screenshot.",
    );
  }

  async revealCapture(capture: RecentCapture): Promise<string | null> {
    return revealCaptureOp(() => this.#recentArtifactPath(capture));
  }

  async copyCapturePath(capture: RecentCapture): Promise<string | null> {
    return copyCapturePathOp(() => this.#recentArtifactPath(capture));
  }

  async copyCaptureImage(capture: RecentCapture): Promise<string | null> {
    const source = this.#exportSourceFor(capture);
    const error = this.#handoffError(source);
    if (error) return error;
    return copyToClipboardOp(source, this.#annotationsForCapture(source));
  }

  async dragCaptures(
    captures: RecentCapture[],
    preview: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    if (!captures.length) return null;
    try {
      const snapshots = this.#handoffSnapshots(captures);
      if (typeof snapshots === "string") return snapshots;
      const paths: string[] = [];
      // Keep just one full-size render in flight. A later member's snapshot
      // must never enter its save queue after a newer edit has been submitted.
      const generation = this.#documentGeneration;
      if (signal.aborted) return "Drag again to share.";
      for (const { capture, annotations } of snapshots) {
        paths.push(await this.#artifactForSnapshot(capture, annotations, true));
        if (signal.aborted || generation !== this.#documentGeneration)
          return "Drag again to share.";
      }
      await startFileDrag(paths, preview);
      return null;
    } catch (error) {
      return errorText(error, "Could not drag the selected screenshot.");
    }
  }

  // Copy the flattened capture (crop + annotations, exactly as shown) to the
  // OS clipboard. Returns an error message on failure, or null on success.
  async copyToClipboard(): Promise<string | null> {
    if (this.activeTool === "region" && this.regionRect) return this.copyRegion();
    if (this.clipboardBusy) return "Clipboard operation in progress.";
    if (!this.document) return "No screenshot to copy.";
    const capture = this.document.capture;
    this.copyPending = true;
    try {
      return await this.copyCaptureImage(capture);
    } finally {
      this.copyPending = false;
    }
  }

  // The picture for reading its text: the selection if there is one, else all of
  // it, as an export would hand it out, so a redaction holds here too. A string
  // says why there is none.
  async exportedPicture(): Promise<ExportedPicture | string> {
    if (!this.document) return "No screenshot to read.";
    const capture = this.#exportSourceFor(this.document.capture);
    const error = this.#handoffError(capture);
    if (error) return error;
    const annotations = [...this.annotations];
    const before = JSON.stringify(annotations);
    const rect = this.activeTool === "region" && this.regionRect ? { ...this.regionRect } : null;
    const bytes = rect
      ? bytesOfDataUrl(await renderSelectionPng(capture, annotations, rect))
      : await renderFlattenedPng(capture, annotations);
    return {
      bytes,
      isCurrent: () =>
        this.document?.capture.path === capture.path && JSON.stringify(this.annotations) === before,
    };
  }

  startRegionDrag(event: PointerEvent) {
    if (!this.document || this.activeTool !== "region" || event.button !== 0 || this.regionPending)
      return;
    const start = this.#pointInImage(event);
    if (!start) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.regionDragStart = start;
    this.regionRect = null;
    this.regionDraft = { ...start, width: 0, height: 0 };
  }

  updateRegionDrag(event: PointerEvent) {
    const point = this.#pointInImage(event);
    if (this.regionDragStart && point)
      this.regionDraft = this.#rectFromPoints(this.regionDragStart, point);
  }

  finishRegionDrag(event: PointerEvent) {
    if (!this.regionDragStart) return;
    this.updateRegionDrag(event);
    this.imageFrame?.releasePointerCapture(event.pointerId);
    const rect = this.regionDraft;
    if (rect) {
      const x = Math.round(rect.x);
      const y = Math.round(rect.y);
      const width = Math.round(rect.x + rect.width) - x;
      const height = Math.round(rect.y + rect.height) - y;
      this.regionRect = width > 0 && height > 0 ? { x, y, width, height } : null;
    }
    this.regionDraft = null;
    this.regionDragStart = null;
  }

  cancelRegion() {
    this.#regionGeneration++;
    this.regionRect = this.regionDraft = this.regionDragStart = null;
  }

  async copyRegion(cut = false): Promise<string | null> {
    if (this.clipboardBusy) return "Clipboard operation in progress.";
    if (!this.document || !this.regionRect) return "No selection to copy.";
    const capture = this.document.capture;
    const error = this.#handoffError(capture);
    if (error) return error;
    const rect = { ...this.regionRect };
    const annotations = [...this.annotations];
    const before = JSON.stringify(annotations);
    const generation = this.#regionGeneration;
    this.regionPending = true;
    try {
      const dataUrl = await renderSelectionPng(capture, annotations, rect);
      const result = await copyPngBytesToClipboard(bytesOfDataUrl(dataUrl));
      if (result.status === "error") return result.error || "Could not copy selection.";
      this.regionClipboard = { rect, dataUrl };
      // Embedded pixels count toward the document store's 8 MiB JSON limit.
      // That limits pasting into the screenshot (pasteRegion refuses there),
      // not copying out, so the check comes after the clipboard write. A cut
      // would remove pixels that could then not be pasted back, so it asks the
      // same whole-document question pasteRegion does (#imageFits), not just
      // whether the selection alone is small. The paste-back lands next to the
      // cover this cut adds, so the cover counts too.
      const id = this.#nextAnnotationId;
      if (
        cut &&
        !this.#imageFits(
          { kind: "image", id, rect, dataUrl: null },
          { kind: "image", id: id + 1, rect, dataUrl },
        )
      ) {
        return "Selection copied; it is too large to cut. Select a smaller area.";
      }
      if (cut) {
        if (
          generation !== this.#regionGeneration ||
          this.document?.capture.path !== capture.path ||
          JSON.stringify(this.annotations) !== before
        )
          return "Selection copied; image changed, so the cut was cancelled.";
        const cover: ImageAnnotation = {
          kind: "image",
          id: this.#nextAnnotationId,
          rect,
          dataUrl: null,
        };
        if (!this.#imageFits(cover)) return "Selection copied; document is too large to cut.";
        this.#recordHistory();
        this.#nextAnnotationId++;
        this.annotations = [...this.annotations, cover];
        this.cancelRegion();
      }
      return null;
    } catch (error) {
      return errorText(error, "Could not copy selection.");
    } finally {
      this.regionPending = false;
    }
  }

  #imageFits(...images: ImageAnnotation[]): boolean {
    return annotationsFit([...this.annotations, ...images]);
  }

  pasteRegion(): string | null {
    if (this.clipboardBusy) return "Clipboard operation in progress.";
    if (!this.document || !this.regionClipboard) return "No selection to paste.";
    const { rect, dataUrl } = this.regionClipboard;
    const capture = this.document.capture;
    if (rect.width > capture.width || rect.height > capture.height)
      return "Selection is larger than this screenshot.";
    const image: ImageAnnotation = {
      kind: "image",
      id: this.#nextAnnotationId,
      dataUrl,
      rect: {
        ...rect,
        x: Math.min(rect.x + 16, capture.width - rect.width),
        y: Math.min(rect.y + 16, capture.height - rect.height),
      },
    };
    if (!this.#imageFits(image))
      return "Document is too large to paste this selection. Select a smaller area.";
    this.#recordHistory();
    this.#nextAnnotationId++;
    this.annotations = [...this.annotations, image];
    this.cancelRegion();
    this.#selectPlacedAnnotation(image.id);
    return null;
  }

  startCropDrag(event: PointerEvent) {
    if (!this.document || this.activeTool !== "crop") return;
    if (event.button !== 0) return;
    const start = this.#pointInImage(event);
    if (!start) return;
    this.#documentGeneration += 1;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.cropDragStart = start;
    this.cropDraft = { x: start.x, y: start.y, width: 0, height: 0 };
    this.cropRect = null;
  }

  updateCropDrag(event: PointerEvent) {
    if (!this.cropDragStart || this.activeTool !== "crop") return;
    const point = this.#pointInImage(event);
    if (!point) return;
    this.cropDraft = this.#cropFromPoints(this.cropDragStart, point);
  }

  finishCropDrag(event: PointerEvent) {
    if (!this.cropDragStart || this.activeTool !== "crop") return;
    const start = this.cropDragStart;
    const point = this.#pointInImage(event);
    this.imageFrame?.releasePointerCapture(event.pointerId);
    this.cropDragStart = null;
    if (!point) {
      this.cropDraft = null;
      return;
    }
    const rect = this.#cropFromPoints(start, point);
    this.cropRect = rect.width >= 2 && rect.height >= 2 ? rect : null;
    this.cropDraft = null;
  }

  #cropFromPoints(start: Point, end: Point): CropRect {
    const ratio = cropRatio(this.cropPreset);
    return ratio === null || !this.document
      ? this.#rectFromPoints(start, end)
      : ratioRect(start, end, this.document.capture, ratio);
  }

  // A frame on the image is fitted at once; "free" leaves it as it is.
  setCropPreset(preset: CropPreset) {
    if (this.rebasePending) return;
    this.cropPreset = preset;
    const ratio = cropRatio(preset);
    if (!this.cropRect || ratio === null) return;
    const rect = fitRatio(this.cropRect, ratio);
    this.cropRect = rect.width >= 2 && rect.height >= 2 ? rect : null;
  }

  cancelCrop() {
    this.#documentGeneration += 1;
    this.cropRect = null;
    this.cropDraft = null;
    this.cropDragStart = null;
  }

  startCutDrag(event: PointerEvent) {
    if (!this.document || this.activeTool !== "cut") return;
    if (event.button !== 0) return;
    const start = this.#pointInImage(event);
    if (!start) return;
    this.#documentGeneration += 1;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.cutDragStart = start;
    this.cutDraft = this.#cutBandFromPoints(start, start);
    this.cutBand = null;
  }

  updateCutDrag(event: PointerEvent) {
    if (!this.cutDragStart || this.activeTool !== "cut") return;
    const point = this.#pointInImage(event);
    if (!point) return;
    this.cutDraft = this.#cutBandFromPoints(this.cutDragStart, point);
  }

  finishCutDrag(event: PointerEvent) {
    if (!this.cutDragStart || this.activeTool !== "cut") return;
    const start = this.cutDragStart;
    const point = this.#pointInImage(event);
    this.imageFrame?.releasePointerCapture(event.pointerId);
    this.cutDragStart = null;
    if (!point) {
      this.cutDraft = null;
      return;
    }
    const band = this.#cutBandFromPoints(start, point);
    const thickness = this.cutAxis === "horizontal" ? band.height : band.width;
    this.cutBand = thickness >= 2 ? band : null;
    this.cutDraft = null;
  }

  cancelCut() {
    this.#documentGeneration += 1;
    this.cutBand = null;
    this.cutDraft = null;
    this.cutDragStart = null;
  }

  // Cancel whatever mid-gesture state the editor is currently holding and
  // return whether anything was actually cancelled. Lets the route's global
  // keydown handler ask "did the editor have a draft to drop?" without
  // reaching into nine internal `$state` fields by name.
  cancelActiveGesture(): boolean {
    if (this.regionRect || this.regionDraft || this.regionPending) {
      this.cancelRegion();
      return true;
    }
    if (this.activeTool === "crop" && (this.cropRect || this.cropDraft || this.cropDragStart)) {
      this.cancelCrop();
      return true;
    }
    if (this.activeTool === "cut" && (this.cutBand || this.cutDraft || this.cutDragStart)) {
      this.cancelCut();
      return true;
    }
    if (this.penDraft) {
      this.cancelPenStroke();
      return true;
    }
    if (this.arrowDraft) {
      this.cancelArrowDrag();
      return true;
    }
    if (this.shapeDraft) {
      this.cancelShapeDrag();
      return true;
    }
    if (this.highlightDraft) {
      this.cancelHighlightDrag();
      return true;
    }
    if (this.blurDraft) {
      this.cancelBlurDrag();
      return true;
    }
    if (this.pixelateDraft) {
      this.cancelPixelateDrag();
      return true;
    }
    if (this.stepDraft) {
      this.cancelStep();
      return true;
    }
    if (this.eraserDrag) {
      this.cancelErase();
      return true;
    }
    if (this.eraseAreaDraft) {
      this.cancelEraseArea();
      return true;
    }
    if (this.textDraft) {
      this.cancelTextDraft();
      return true;
    }
    if (this.activeTool === "color" && this.colorSample) {
      this.clearColorSample();
      return true;
    }
    if (this.activeTool === "select" && this.selectedAnnotationId !== null) {
      this.clearSelection();
      return true;
    }
    return false;
  }

  // Pointer-event handlers per tool, keyed by tool id. Lets EditorStage
  // route most pointer events with a single map lookup. Text and color have
  // pointer-down behavior owned by EditorStage because they need caller-side
  // focus and activity-message routing.
  get tools(): Record<Tool, ToolHandlers> {
    // Built once and cached: the handlers close over `this` (stable), so there
    // is no need to reallocate the 10-entry table on every pointer event.
    this.#toolHandlers ??= this.#buildToolHandlers();
    return this.#toolHandlers;
  }

  #buildToolHandlers(): Record<Tool, ToolHandlers> {
    return {
      region: {
        onPointerDown: (e) => this.startRegionDrag(e),
        onPointerMove: (e) => this.updateRegionDrag(e),
        onPointerUp: (e) => this.finishRegionDrag(e),
        onPointerCancel: () => this.cancelRegion(),
      },
      select: {
        onPointerDown: (e) => this.startSelectionDrag(e),
        onPointerMove: (e) => this.updateSelectionDrag(e),
        onPointerUp: (e) => this.finishSelectionDrag(e),
        onPointerCancel: () => this.cancelSelectionDrag(),
      },
      crop: {
        onPointerDown: (e) => this.startCropDrag(e),
        onPointerMove: (e) => this.updateCropDrag(e),
        onPointerUp: (e) => this.finishCropDrag(e),
        onPointerCancel: () => this.cancelCrop(),
      },
      cut: {
        onPointerDown: (e) => this.startCutDrag(e),
        onPointerMove: (e) => this.updateCutDrag(e),
        onPointerUp: (e) => this.finishCutDrag(e),
        onPointerCancel: () => this.cancelCut(),
      },
      pen: {
        onPointerDown: (e) => this.startPenStroke(e),
        onPointerMove: (e) => this.updatePenStroke(e),
        onPointerUp: (e) => this.finishPenStroke(e),
        onPointerCancel: () => this.cancelPenStroke(),
      },
      arrow: {
        onPointerDown: (e) => this.startArrowDrag(e),
        onPointerMove: (e) => this.updateArrowDrag(e),
        onPointerUp: (e) => this.finishArrowDrag(e),
        onPointerCancel: () => this.cancelArrowDrag(),
      },
      shape: {
        onPointerDown: (e) => this.startShapeDrag(e),
        onPointerMove: (e) => this.updateShapeDrag(e),
        onPointerUp: (e) => this.finishShapeDrag(e),
        onPointerCancel: () => this.cancelShapeDrag(),
      },
      highlight: {
        onPointerDown: (e) => this.startHighlightDrag(e),
        onPointerMove: (e) => this.updateHighlightDrag(e),
        onPointerUp: (e) => this.finishHighlightDrag(e),
        onPointerCancel: () => this.cancelHighlightDrag(),
      },
      blur: {
        onPointerDown: (e) => this.startBlurDrag(e),
        onPointerMove: (e) => this.updateBlurDrag(e),
        onPointerUp: (e) => this.finishBlurDrag(e),
        onPointerCancel: () => this.cancelBlurDrag(),
      },
      pixelate: {
        onPointerDown: (e) => this.startPixelateDrag(e),
        onPointerMove: (e) => this.updatePixelateDrag(e),
        onPointerUp: (e) => this.finishPixelateDrag(e),
        onPointerCancel: () => this.cancelPixelateDrag(),
      },
      step: {
        onPointerDown: (e) => this.startStep(e),
        onPointerMove: (e) => this.updateStep(e),
        onPointerUp: (e) => this.finishStep(e),
        onPointerCancel: () => this.cancelStep(),
      },
      erase: {
        onPointerDown: (e) => this.startErase(e),
        onPointerMove: (e) => this.updateErase(e),
        onPointerUp: (e) => this.finishErase(e),
        onPointerCancel: () => this.cancelErase(),
      },
      "erase-area": {
        onPointerDown: (e) => this.startEraseArea(e),
        onPointerMove: (e) => this.updateEraseArea(e),
        onPointerUp: (e) => this.finishEraseArea(e),
        onPointerCancel: () => this.cancelEraseArea(),
      },
      text: {
        onPointerCancel: () => this.cancelTextDraft(),
      },
      color: {
        onPointerMove: (e) => this.previewColorSample(e),
        onPointerCancel: () => this.clearColorSample(),
      },
      hand: {
        onPointerDown: (e) => {
          if (e.button === 0) this.startPan(e);
        },
        onPointerMove: (e) => this.updatePan(e),
        onPointerUp: () => this.finishPan(),
        onPointerCancel: () => this.finishPan(),
      },
    };
  }

  startPenStroke(event: PointerEvent) {
    if (!this.document || this.activeTool !== "pen") return;
    if (event.button !== 0) return;
    const start = this.#pointInImage(event);
    if (!start) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.penDraft = {
      kind: "pen",
      id: this.#nextAnnotationId++,
      points: [start],
      color: this.penColor,
      width: this.penWidth,
    };
  }

  updatePenStroke(event: PointerEvent) {
    if (!this.penDraft || this.activeTool !== "pen") return;
    const point = this.#pointInImage(event);
    if (!point) return;
    const last = this.penDraft.points.at(-1);
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1) return;
    this.penDraft = {
      ...this.penDraft,
      points: [...this.penDraft.points, point],
    };
  }

  finishPenStroke(event: PointerEvent) {
    if (!this.penDraft || this.activeTool !== "pen") return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    const stroke = this.penDraft;
    this.penDraft = null;
    if (stroke.points.length < 2) return;
    this.#recordHistory();
    this.annotations = [...this.annotations, stroke];
  }

  cancelPenStroke() {
    this.penDraft = null;
  }

  startArrowDrag(event: PointerEvent) {
    if (!this.document || this.activeTool !== "arrow") return;
    if (event.button !== 0) return;
    const start = this.#pointInImage(event);
    if (!start) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.#drawPointer = start;
    this.arrowDraft = {
      kind: "arrow",
      id: this.#nextAnnotationId++,
      start,
      end: start,
      color: this.penColor,
      width: this.penWidth,
    };
  }

  updateArrowDrag(event: PointerEvent) {
    if (!this.arrowDraft || this.activeTool !== "arrow") return;
    const end = this.#pointInImage(event);
    if (!end) return;
    this.#constrainHeld = event.shiftKey === true;
    this.#drawPointer = end;
    this.#redrawArrowDraft();
  }

  #redrawArrowDraft() {
    const draft = this.arrowDraft;
    const end = this.#drawPointer;
    const capture = this.document?.capture;
    if (!draft || !end || !capture) return;
    this.arrowDraft = {
      ...draft,
      end: this.#constrainHeld ? snapToAngleStep(draft.start, end, capture) : end,
    };
  }

  // Called by the stage on Shift keydown/keyup (and window blur), so the
  // constraint follows the key while the pointer rests. Pointer events carry
  // `shiftKey` too and stay authoritative: a release missed while another
  // window had focus is corrected by the next move.
  setConstrainModifier(held: boolean) {
    if (this.#constrainHeld === held) return;
    this.#constrainHeld = held;
    if (this.arrowDraft && this.activeTool === "arrow") this.#redrawArrowDraft();
    if (this.shapeDraft && this.activeTool === "shape")
      this.#redrawRectDraft(this.#shapeRectDrag());
  }

  finishArrowDrag(event: PointerEvent) {
    if (!this.arrowDraft || this.activeTool !== "arrow") return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    const arrow = this.arrowDraft;
    this.arrowDraft = null;
    if (
      Math.hypot(arrow.end.x - arrow.start.x, arrow.end.y - arrow.start.y) <
      MIN_COMMITTED_ANNOTATION_PX
    )
      return;
    this.#recordHistory();
    this.annotations = [...this.annotations, arrow];
    this.#selectPlacedAnnotation(arrow.id);
  }

  cancelArrowDrag() {
    this.arrowDraft = null;
  }

  // --- Rectangle tools (shape / highlight / blur / pixelate) --------------
  //
  // These four are one gesture with four payloads. They differ only in the
  // draft they construct and whether placing one selects it; the primary-button
  // filter, pointer capture, rect normalisation, minimum-size discard, and
  // history recording are identical.
  // `arrow` deliberately does NOT participate: it is a two-point drag with a
  // distance threshold, not a rectangle, and forcing it in here would cost more
  // than the duplication it removes.

  #shapeRectDrag(): RectDragSpec<ShapeAnnotation> {
    return {
      tool: "shape",
      getDraft: () => this.shapeDraft,
      setDraft: (draft) => {
        this.shapeDraft = draft;
      },
      getStart: () => this.shapeDragStart,
      setStart: (start) => {
        this.shapeDragStart = start;
      },
      squareWithShift: true,
      makeDraft: (start, id) => ({
        kind: "shape",
        id,
        shape: this.shapeKind,
        rect: { x: start.x, y: start.y, width: 0, height: 0 },
        color: this.penColor,
        width: this.penWidth,
        fill: this.shapeFill,
        fillOpacity: this.shapeFillOpacity,
      }),
      selectOnPlace: true,
    };
  }

  #highlightRectDrag(): RectDragSpec<HighlightAnnotation> {
    return {
      tool: "highlight",
      getDraft: () => this.highlightDraft,
      setDraft: (draft) => {
        this.highlightDraft = draft;
      },
      getStart: () => this.highlightDragStart,
      setStart: (start) => {
        this.highlightDragStart = start;
      },
      squareWithShift: false,
      makeDraft: (start, id) => ({
        kind: "highlight",
        id,
        rect: { x: start.x, y: start.y, width: 0, height: 0 },
        color: this.penColor,
        opacity: this.highlightOpacity,
      }),
      // Highlighting is a repeat action — auto-selecting after each one would
      // knock the user out of the tool between strokes.
      selectOnPlace: false,
    };
  }

  #blurRectDrag(): RectDragSpec<BlurAnnotation> {
    return {
      tool: "blur",
      getDraft: () => this.blurDraft,
      setDraft: (draft) => {
        this.blurDraft = draft;
      },
      getStart: () => this.blurDragStart,
      setStart: (start) => {
        this.blurDragStart = start;
      },
      squareWithShift: false,
      makeDraft: (start, id) => ({
        kind: "blur",
        id,
        rect: { x: start.x, y: start.y, width: 0, height: 0 },
        radius: this.blurRadius,
      }),
      selectOnPlace: false,
    };
  }

  #pixelateRectDrag(): RectDragSpec<PixelateAnnotation> {
    return {
      tool: "pixelate",
      getDraft: () => this.pixelateDraft,
      setDraft: (draft) => {
        this.pixelateDraft = draft;
      },
      getStart: () => this.pixelateDragStart,
      setStart: (start) => {
        this.pixelateDragStart = start;
      },
      squareWithShift: false,
      makeDraft: (start, id) => ({
        kind: "pixelate",
        id,
        rect: { x: start.x, y: start.y, width: 0, height: 0 },
        blockSize: this.pixelateBlockSize,
      }),
      selectOnPlace: false,
    };
  }

  #startRectDrag<A extends RectDragAnnotation>(spec: RectDragSpec<A>, event: PointerEvent) {
    if (!this.document || this.activeTool !== spec.tool) return;
    if (event.button !== 0) return;
    const start = this.#pointInImage(event);
    if (!start) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.#drawPointer = start;
    spec.setStart(start);
    spec.setDraft(spec.makeDraft(start, this.#nextAnnotationId++));
  }

  #updateRectDrag<A extends RectDragAnnotation>(spec: RectDragSpec<A>, event: PointerEvent) {
    const draft = spec.getDraft();
    const start = spec.getStart();
    if (!draft || !start || this.activeTool !== spec.tool) return;
    const point = this.#pointInImage(event);
    if (!point) return;
    this.#constrainHeld = event.shiftKey === true;
    this.#drawPointer = point;
    this.#redrawRectDraft(spec);
  }

  #redrawRectDraft<A extends RectDragAnnotation>(spec: RectDragSpec<A>) {
    const draft = spec.getDraft();
    const start = spec.getStart();
    const point = this.#drawPointer;
    const capture = this.document?.capture;
    if (!draft || !start || !point || !capture) return;
    const rect =
      spec.squareWithShift && this.#constrainHeld
        ? squareFromPoints(start, point, capture)
        : this.#rectFromPoints(start, point);
    spec.setDraft({ ...draft, rect });
  }

  #finishRectDrag<A extends RectDragAnnotation>(spec: RectDragSpec<A>, event: PointerEvent) {
    const draft = spec.getDraft();
    if (!draft || this.activeTool !== spec.tool) return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    spec.setDraft(null);
    spec.setStart(null);
    if (
      draft.rect.width < MIN_COMMITTED_ANNOTATION_PX ||
      draft.rect.height < MIN_COMMITTED_ANNOTATION_PX
    )
      return;
    this.#recordHistory();
    this.annotations = [...this.annotations, draft];
    if (spec.selectOnPlace) this.#selectPlacedAnnotation(draft.id);
  }

  #cancelRectDrag<A extends RectDragAnnotation>(spec: RectDragSpec<A>) {
    spec.setDraft(null);
    spec.setStart(null);
  }

  startShapeDrag(event: PointerEvent) {
    this.#startRectDrag(this.#shapeRectDrag(), event);
  }

  updateShapeDrag(event: PointerEvent) {
    this.#updateRectDrag(this.#shapeRectDrag(), event);
  }

  finishShapeDrag(event: PointerEvent) {
    this.#finishRectDrag(this.#shapeRectDrag(), event);
  }

  cancelShapeDrag() {
    this.#cancelRectDrag(this.#shapeRectDrag());
  }

  startHighlightDrag(event: PointerEvent) {
    this.#startRectDrag(this.#highlightRectDrag(), event);
  }

  updateHighlightDrag(event: PointerEvent) {
    this.#updateRectDrag(this.#highlightRectDrag(), event);
  }

  finishHighlightDrag(event: PointerEvent) {
    this.#finishRectDrag(this.#highlightRectDrag(), event);
  }

  cancelHighlightDrag() {
    this.#cancelRectDrag(this.#highlightRectDrag());
  }

  startBlurDrag(event: PointerEvent) {
    this.#startRectDrag(this.#blurRectDrag(), event);
  }

  updateBlurDrag(event: PointerEvent) {
    this.#updateRectDrag(this.#blurRectDrag(), event);
  }

  finishBlurDrag(event: PointerEvent) {
    this.#finishRectDrag(this.#blurRectDrag(), event);
  }

  cancelBlurDrag() {
    this.#cancelRectDrag(this.#blurRectDrag());
  }

  startPixelateDrag(event: PointerEvent) {
    this.#startRectDrag(this.#pixelateRectDrag(), event);
  }

  updatePixelateDrag(event: PointerEvent) {
    this.#updateRectDrag(this.#pixelateRectDrag(), event);
  }

  finishPixelateDrag(event: PointerEvent) {
    this.#finishRectDrag(this.#pixelateRectDrag(), event);
  }

  cancelPixelateDrag() {
    this.#cancelRectDrag(this.#pixelateRectDrag());
  }

  // The marker follows the pointer until the release, so it can be placed
  // exactly and dropped with Escape.
  startStep(event: PointerEvent) {
    if (!this.document || this.activeTool !== "step") return;
    if (event.button !== 0) return;
    const position = this.#pointInImage(event);
    if (!position) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.stepDraft = {
      kind: "step",
      id: this.#nextAnnotationId++,
      position,
      number: nextStepNumber(this.annotations),
      radius: this.stepRadius,
      color: this.penColor,
    };
  }

  updateStep(event: PointerEvent) {
    if (!this.stepDraft || this.activeTool !== "step") return;
    const position = this.#pointInImage(event);
    if (position) this.stepDraft = { ...this.stepDraft, position };
  }

  finishStep(event: PointerEvent) {
    if (!this.stepDraft || this.activeTool !== "step") return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    const step = this.stepDraft;
    this.stepDraft = null;
    this.#recordHistory();
    this.annotations = [...this.annotations, step];
  }

  cancelStep() {
    this.stepDraft = null;
  }

  startTextDraft(event: PointerEvent) {
    if (!this.document || this.activeTool !== "text") return;
    if (event.button !== 0) return;
    const position = this.#pointInImage(event);
    if (!position) return;
    event.preventDefault();
    if (this.textDraft) {
      if (this.textDraft.text.trim().length > 0) {
        // Commit the existing draft before placing a new one. Inlined rather than
        // calling commitTextDraft() so we record history once for the whole click.
        const draft = this.textDraft;
        const text = draft.text.trim();
        this.#recordHistory();
        this.annotations = [...this.annotations, this.#commitText(draft, text)];
      } else {
        // Reuse the empty draft and just move it to the new click location.
        this.textDraft = { ...this.textDraft, position };
        return;
      }
    }
    this.textDraft = {
      kind: "text",
      id: this.#nextAnnotationId++,
      position,
      text: "",
      color: this.penColor,
      fontSize: this.textFontSize,
      background: this.textBackground,
      backgroundOpacity: this.textBackgroundOpacity,
    };
  }

  // Opens the selected text in the text field. The draft is a copy with the id
  // of the annotation, which is how commitTextDraft tells it from a new text.
  // The annotation itself stays in the layer: a save meanwhile has the old text,
  // and Escape only has to drop the draft.
  editSelectedText(): boolean {
    const text = this.selectedAnnotation;
    if (text?.kind !== "text" || this.activeTool !== "select") return false;
    if (this.textDraft || this.selectionDrag || this.rebasePending) return false;
    this.endSelectionEdit();
    this.textDraft = { ...text };
    return true;
  }

  updateTextDraft(value: string) {
    if (!this.textDraft) return;
    this.textDraft = { ...this.textDraft, text: value };
  }

  commitTextDraft() {
    if (!this.textDraft) return;
    const draft = this.textDraft;
    const text = draft.text.trim();
    this.textDraft = null;
    const placed = this.annotations.find((annotation) => annotation.id === draft.id);
    if (placed) {
      if (placed.kind === "text" && text !== placed.text) this.#replaceText(placed, text);
      return;
    }
    if (text.length === 0) return;
    this.#recordHistory();
    this.annotations = [...this.annotations, this.#commitText(draft, text)];
    this.#selectPlacedAnnotation(draft.id);
  }

  // Emptying a text deletes it, as an empty new text is never placed. Only the
  // text is taken from the draft; id, position in the layer and style stay.
  #replaceText(placed: TextAnnotation, text: string) {
    this.#recordHistory();
    if (text.length === 0) {
      this.#removeAnnotation(placed.id);
      if (this.selectedAnnotationId === placed.id) this.selectedAnnotationId = null;
      return;
    }
    this.annotations = this.annotations.map((annotation) =>
      annotation.id === placed.id ? this.#commitText(placed, text) : annotation,
    );
  }

  // Finalize a text draft: trim already applied, stamp the real measured glyph
  // width so the committed annotation's bounds/hit box match the rendered text.
  #commitText(draft: TextAnnotation, text: string): TextAnnotation {
    return { ...draft, text, measuredWidth: measureTextWidth(text, draft.fontSize) };
  }

  cancelTextDraft() {
    this.textDraft = null;
  }

  startSelectionDrag(event: PointerEvent) {
    if (!this.document || this.activeTool !== "select") return;
    if (event.button !== 0) return;
    const point = this.#pointInImage(event);
    if (!point) return;
    event.preventDefault();
    // The bend handle is tested before the annotations: it lies on the shaft
    // of the selected arrow, so a press there would otherwise start a move, and
    // an annotation stacked above the arrow would take the press.
    const handle = this.selectedArrowBendHandle;
    if (
      handle &&
      this.selectedAnnotationId !== null &&
      Math.hypot(point.x - handle.x, point.y - handle.y) <= BEND_HANDLE_GRAB_PX / this.document.zoom
    ) {
      this.imageFrame?.setPointerCapture(event.pointerId);
      this.selectionDrag = {
        id: this.selectedAnnotationId,
        last: point,
        historyRecorded: false,
        bend: true,
      };
      return;
    }
    const hit = this.#annotationAt(point);
    this.selectedAnnotationId = hit?.id ?? null;
    if (!hit) {
      this.selectionDrag = null;
      // Grabbing empty canvas pans the zoomed-in view, so the default Select
      // tool can reach an off-screen edge without discovering the Hand tool /
      // hold-Space / middle-drag. Only when the frame overflows the stage —
      // otherwise the whole image is already visible and this would just shove
      // it around. EditorStage routes the ensuing move/up through the panning
      // branch (it checks editor.panning before the tool handlers), so no
      // change is needed there. Annotation drags (hit != null) are unaffected.
      if (this.#frameOverflowsStage()) this.startPan(event);
      return;
    }
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.selectionDrag = {
      id: hit.id,
      last: point,
      historyRecorded: false,
    };
  }

  updateSelectionDrag(event: PointerEvent) {
    if (!this.document || !this.selectionDrag || this.activeTool !== "select") return;
    const point = this.#pointInImage(event);
    if (!point) return;
    const drag = this.selectionDrag;
    const dx = point.x - drag.last.x;
    const dy = point.y - drag.last.y;
    if (dx === 0 && dy === 0) return;
    const annotation = this.annotations.find((entry) => entry.id === drag.id);
    if (!annotation) {
      this.selectionDrag = null;
      return;
    }
    if (drag.bend) {
      if (annotation.kind !== "arrow") return;
      const bent = this.#arrowBentThrough(annotation, point);
      // A straight arrow that stays straight has not changed: no undo step.
      if (!bent.bend && !annotation.bend) {
        this.selectionDrag = { ...drag, last: point };
        return;
      }
      if (!drag.historyRecorded) this.#recordHistory();
      this.annotations = this.annotations.map((entry) => (entry.id === drag.id ? bent : entry));
      this.selectionDrag = { ...drag, last: point, historyRecorded: true };
      return;
    }
    const delta = this.#boundedAnnotationDelta(annotation, dx, dy);
    if (delta.x === 0 && delta.y === 0) {
      this.selectionDrag = { ...drag, last: point };
      return;
    }
    if (!drag.historyRecorded) {
      this.#recordHistory();
    }
    this.annotations = this.annotations.map((entry) =>
      entry.id === drag.id ? translateAnnotation(entry, delta.x, delta.y) : entry,
    );
    this.selectionDrag = {
      ...drag,
      last: point,
      historyRecorded: true,
    };
  }

  // The arrow with its shaft passing through `point`. A point on the straight
  // line from start to end, or within a few screen pixels of it, makes the
  // arrow straight again: that is the only way back to a straight arrow, and
  // without the margin it would need the exact pixel.
  #arrowBentThrough(arrow: ArrowAnnotation, point: Point): ArrowAnnotation {
    const { bend: _previous, ...straight } = arrow;
    const margin = BEND_STRAIGHTEN_PX / (this.document?.zoom ?? 1);
    if (distanceToSegment(point, arrow.start, arrow.end) <= margin) return straight;
    return { ...straight, bend: point };
  }

  finishSelectionDrag(event: PointerEvent) {
    if (!this.selectionDrag || this.activeTool !== "select") return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    this.#endSelectionDrag();
  }

  cancelSelectionDrag() {
    this.#endSelectionDrag();
  }

  clearSelection() {
    // A control removed with the selection may fire neither change nor blur,
    // which would leave the edit open and merge the next one into its undo step.
    this.endSelectionEdit();
    this.selectedAnnotationId = null;
    this.#endSelectionDrag();
  }

  // History is recorded once, on the first move, and that is the only point
  // that arms the save debounce. A drag longer than the debounce persists its
  // mid-gesture state and then keeps moving the annotation with no timer armed,
  // so every way a moved drag ends must schedule one more save for the final
  // position.
  #endSelectionDrag() {
    const moved = this.selectionDrag?.historyRecorded === true;
    this.selectionDrag = null;
    if (moved) this.#scheduleDocumentSave();
  }

  // Select a freshly placed annotation and switch to the select tool, so the
  // thing the user just drew becomes the target of the Properties panel (fill,
  // color, width, opacity, ...) without an extra click. Matches the placement
  // behavior of Figma/PowerPoint. Called only by the one-shot tool finishers
  // (shape, arrow, text) on a successful commit (a too-small or empty draft
  // never selects). The repetitive tools (pen, highlight, blur,
  // pixelate, step) intentionally stay armed for rapid drawing and do not call this.
  #selectPlacedAnnotation(id: number) {
    this.selectedAnnotationId = id;
    this.selectionDrag = null;
    this.activeTool = "select";
  }

  deleteSelectedAnnotation() {
    if (this.selectedAnnotationId === null) return;
    const exists = this.annotations.some(
      (annotation) => annotation.id === this.selectedAnnotationId,
    );
    if (!exists) {
      this.clearSelection();
      return;
    }
    this.#recordHistory();
    this.#removeAnnotation(this.selectedAnnotationId);
    this.clearSelection();
  }

  #removeAnnotation(id: number) {
    this.annotations = preservePaintGroups(
      this.annotations,
      this.annotations.filter((a) => a.id !== id),
    );
  }

  #selectionLayerIndex(): { forward: boolean; backward: boolean } {
    const target = this.selectedAnnotation;
    if (!target) return { forward: false, backward: false };
    const layer = annotationLayer(target);
    const group = this.#annotationGroup(target.id);
    const siblings = group.filter((annotation) => annotationLayer(annotation) === layer);
    const index = siblings.findIndex((annotation) => annotation.id === target.id);
    return {
      forward: index >= 0 && index < siblings.length - 1,
      backward: index > 0,
    };
  }

  #reorderSelectedWithinLayer(mutateSiblings: (siblings: Annotation[], index: number) => void) {
    const target = this.selectedAnnotation;
    if (!target) return;
    const layer = annotationLayer(target);
    const positions: number[] = [];
    const siblings: Annotation[] = [];
    const groupIds = new Set(this.#annotationGroup(target.id).map((a) => a.id));
    this.annotations.forEach((annotation, index) => {
      if (groupIds.has(annotation.id) && annotationLayer(annotation) === layer) {
        positions.push(index);
        siblings.push(annotation);
      }
    });
    const index = siblings.findIndex((annotation) => annotation.id === target.id);
    if (index === -1) return;

    const reordered = siblings.slice();
    mutateSiblings(reordered, index);
    if (
      reordered.every((annotation, siblingIndex) => annotation.id === siblings[siblingIndex].id)
    ) {
      return;
    }

    this.#recordHistory();
    const next = this.annotations.slice();
    positions.forEach((position, siblingIndex) => {
      next[position] = reordered[siblingIndex];
    });
    this.annotations = preservePaintGroups(this.annotations, next);
  }

  #annotationGroup(id: number): Annotation[] {
    return annotationGroups(this.annotations).find((group) => group.some((a) => a.id === id)) ?? [];
  }

  bringSelectedToFront() {
    this.#reorderSelectedWithinLayer((siblings, index) => {
      const [item] = siblings.splice(index, 1);
      siblings.push(item);
    });
  }

  sendSelectedToBack() {
    this.#reorderSelectedWithinLayer((siblings, index) => {
      const [item] = siblings.splice(index, 1);
      siblings.unshift(item);
    });
  }

  bringSelectedForward() {
    this.#reorderSelectedWithinLayer((siblings, index) => {
      if (index >= siblings.length - 1) return;
      [siblings[index], siblings[index + 1]] = [siblings[index + 1], siblings[index]];
    });
  }

  sendSelectedBackward() {
    this.#reorderSelectedWithinLayer((siblings, index) => {
      if (index <= 0) return;
      [siblings[index], siblings[index - 1]] = [siblings[index - 1], siblings[index]];
    });
  }

  updateSelectedAnnotation(patch: AnnotationStylePatch, options: { commitHistory?: boolean } = {}) {
    const target = this.selectedAnnotation;
    if (!target) return;
    const commitHistory = options.commitHistory ?? true;
    if (commitHistory) this.#recordHistory();
    this.annotations = this.annotations.map((annotation) => {
      if (annotation.id !== target.id) return annotation;
      // Call sites narrow on selectedAnnotation.kind before passing patches.
      const next = { ...annotation, ...(patch as Record<string, unknown>) };
      if (next.kind === "text" && "fontSize" in patch) {
        return { ...next, measuredWidth: measureTextWidth(next.text, next.fontSize) };
      }
      return next;
    });
  }

  // Swaps tail and head. The bend point is the curve's midpoint, which is the
  // same from either end, so a bent arrow keeps its exact curve.
  flipSelectedArrow() {
    const target = this.selectedAnnotation;
    if (target?.kind !== "arrow") return;
    this.#recordHistory();
    this.annotations = this.annotations.map((annotation) =>
      annotation.id === target.id && annotation.kind === "arrow"
        ? { ...annotation, start: annotation.end, end: annotation.start }
        : annotation,
    );
  }

  beginSelectionEdit() {
    if (this.#selectionEditDirty) return;
    if (!this.selectedAnnotation) return;
    this.#recordHistory();
    this.#selectionEditDirty = true;
  }

  endSelectionEdit() {
    // `change` and `blur` also fire when no edit was begun (a control pressed
    // and released without a new value): nothing to save then.
    if (!this.#selectionEditDirty) return;
    this.#selectionEditDirty = false;
    // Live slider/drag edits commit with history off; the begin recorded one
    // history entry, but persist the final value once the gesture settles.
    this.#scheduleDocumentSave();
  }

  startErase(event: PointerEvent) {
    if (!this.document || this.activeTool !== "erase") return;
    if (event.button !== 0) return;
    const point = this.#pointInImage(event);
    if (!point) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.eraserPointer = point;
    this.eraserDrag = { erasedIds: new Set(), historyRecorded: false };
    this.#eraseAt(point);
  }

  updateErase(event: PointerEvent) {
    if (this.activeTool !== "erase") return;
    const point = this.#pointInImage(event);
    if (!point) return;
    this.eraserPointer = point;
    if (this.eraserDrag) this.#eraseAt(point);
  }

  finishErase(event: PointerEvent) {
    if (this.activeTool !== "erase") return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    this.#endEraseDrag();
  }

  cancelErase() {
    this.#endEraseDrag();
    this.eraserPointer = null;
  }

  // Same shape as #endSelectionDrag: only the first removal arms the debounce,
  // so a gesture that erased anything schedules a save for its final state.
  #endEraseDrag() {
    const erased = this.eraserDrag?.historyRecorded === true;
    this.eraserDrag = null;
    if (erased) this.#scheduleDocumentSave();
  }

  clearEraserPointer() {
    // Keep the preview visible during an active captured drag; only clear it
    // once the gesture ends.
    if (this.eraserDrag) return;
    this.eraserPointer = null;
  }

  // One history entry per continuous erase gesture: record once, immediately
  // before the first removal. A gesture that removes nothing records nothing.
  #eraseAt(point: Point) {
    if (!this.eraserDrag) return;
    const hit = this.#annotationAt(point, this.eraserRadius);
    if (!hit || this.eraserDrag.erasedIds.has(hit.id)) return;

    if (!this.eraserDrag.historyRecorded) {
      this.#recordHistory();
      this.eraserDrag.historyRecorded = true;
    }

    this.eraserDrag.erasedIds.add(hit.id);
    this.#removeAnnotation(hit.id);
    if (this.selectedAnnotationId === hit.id) this.selectedAnnotationId = null;
  }

  // Image eraser ("Erase area"): a freehand brush that removes screenshot
  // content. Mirrors the pen-stroke lifecycle but commits an `erase` annotation
  // whose `color` is null (punch a transparent hole) or a solid fill.
  startEraseArea(event: PointerEvent) {
    if (!this.document || this.activeTool !== "erase-area") return;
    if (event.button !== 0) return;
    const start = this.#pointInImage(event);
    if (!start) return;
    event.preventDefault();
    this.imageFrame?.setPointerCapture(event.pointerId);
    this.eraseAreaPointer = start;
    this.eraseAreaDraft = {
      kind: "erase",
      id: this.#nextAnnotationId++,
      points: [start],
      width: this.eraseAreaWidth,
      color: this.eraseAreaTransparent ? null : this.eraseAreaColor,
    };
  }

  updateEraseArea(event: PointerEvent) {
    if (this.activeTool !== "erase-area") return;
    const point = this.#pointInImage(event);
    if (!point) return;
    this.eraseAreaPointer = point;
    if (!this.eraseAreaDraft) return;
    const last = this.eraseAreaDraft.points.at(-1);
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1) return;
    this.eraseAreaDraft = {
      ...this.eraseAreaDraft,
      points: [...this.eraseAreaDraft.points, point],
    };
  }

  finishEraseArea(event: PointerEvent) {
    if (this.activeTool !== "erase-area") return;
    this.imageFrame?.releasePointerCapture(event.pointerId);
    const stroke = this.eraseAreaDraft;
    this.eraseAreaDraft = null;
    if (!stroke || stroke.points.length < 2) return;
    this.#recordHistory();
    this.annotations = [...this.annotations, stroke];
  }

  cancelEraseArea() {
    this.eraseAreaDraft = null;
  }

  clearEraseAreaPointer() {
    // Keep the brush preview while a captured stroke is in flight; only clear it
    // once the gesture ends (mirrors clearEraserPointer).
    if (this.eraseAreaDraft) return;
    this.eraseAreaPointer = null;
  }

  annotationTypeLabel(annotation: Annotation): string {
    switch (annotation.kind) {
      case "image":
        return "Pasted section";
      case "pen":
        return "Pen";
      case "erase":
        return "Erase area";
      case "arrow":
        return "Arrow";
      case "shape":
        return SHAPE_LABELS[annotation.shape];
      case "text":
        return "Text";
      case "highlight":
        return "Highlight";
      case "blur":
        return "Blur";
      case "pixelate":
        return "Pixelate";
      case "step":
        return "Step";
      case "cut":
        return "Cut";
    }
  }

  textStyle(text: TextAnnotation): string {
    return buildTextStyle(text, this.document?.zoom ?? 1);
  }

  strokePath(stroke: PenStroke): string {
    return buildStrokePath(stroke);
  }

  arrowGeometry(arrow: ArrowAnnotation): ArrowGeometry {
    return buildArrowGeometry(arrow);
  }

  cutPreviewSeamPoints(band: CropRect, edge: "start" | "end"): Point[] {
    const position =
      this.cutAxis === "horizontal"
        ? edge === "start"
          ? band.y
          : band.y + band.height
        : edge === "start"
          ? band.x
          : band.x + band.width;
    return cutSeamPoints({
      kind: "cut",
      id: -1,
      orientation: this.cutAxis,
      position,
      start: 0,
      span: this.cutAxis === "horizontal" ? band.width : band.height,
      color: CUT_SEAM_COLOR_DEFAULT,
      width: CUT_SEAM_WIDTH_DEFAULT,
      amplitude: CUT_SEAM_AMPLITUDE_DEFAULT,
      period: CUT_SEAM_PERIOD_DEFAULT,
    });
  }

  // The IPC already wrote its output file; a result dropped by the
  // generation check leaves it in the save folder with no other trace, and
  // files are never deleted here, so say where it is.
  #discardStaleResult(operation: "crop" | "cut" | "transform", path: string): null {
    logWarn(`${operation} result discarded (document changed meanwhile): ${path}`);
    return null;
  }

  async applyCrop(): Promise<string | null> {
    if (!this.document || !this.cropRect || this.rebasePending) return null;
    const generation = this.#documentGeneration;
    // Snapshot taken before the IPC; pushed to past only on success so a failed
    // crop doesn't pollute history with a "before failed crop" entry.
    const beforeCrop = this.#snapshot();
    const capturePath = this.document.capture.path;
    const cropRect = this.cropRect;
    const cropX = Math.round(cropRect.x);
    const cropY = Math.round(cropRect.y);
    this.cropPending = true;
    try {
      const result = await cropCaptureIpc(
        capturePath,
        cropX,
        cropY,
        Math.round(cropRect.width),
        Math.round(cropRect.height),
      );
      if (result.status === "error") {
        return result.error || "Crop failed.";
      }
      if (generation !== this.#documentGeneration)
        return this.#discardStaleResult("crop", result.data.path);
      const survivors = cropAnnotations(
        this.annotations,
        cropX,
        cropY,
        result.data.width,
        result.data.height,
      );
      // Deliberately here and not before the IPC above: the crop and the
      // create then overlap instead of queueing, and this is the last moment
      // the identity is read. rebasedCapture copies documentId forward, so a
      // capture built before the create lands can never be saved again.
      await this.#settlePendingCreate(beforeCrop.document?.capture);
      // Re-checked after the awaits: the open document can be closed mid-crop.
      if (!this.document || generation !== this.#documentGeneration) {
        return this.#discardStaleResult("crop", result.data.path);
      }
      const capture = rebasedCapture(this.document.capture, result.data);
      this.#installRebased(beforeCrop, capture, survivors);
      this.activeTool = "select";
      return `${capture.title} created.`;
    } catch (error) {
      return errorText(error, "Crop failed.");
    } finally {
      this.cropPending = false;
    }
  }

  // The end of a crop, a cut or a transform: one undo step, the new image with
  // the annotations that belong to it, and the save. The working raster changed,
  // so the save copies the new base into the document before it renders
  // current.png.
  #installRebased(before: EditorSnapshot, capture: RecentCapture, annotations: Annotation[]) {
    this.historyPast = [...this.historyPast, before].slice(-HISTORY_LIMIT);
    this.historyFuture = [];
    this.#installCapture(capture);
    this.annotations = annotations;
    this.#pushRecent(capture);
    void this.#persistCurrentDocument({ replaceBase: true });
  }

  // Rotate, flip or resize the image together with its annotations. Works like a
  // crop: a new base image, one undo step, and a result that comes too late is
  // dropped. A crop frame is dropped as well, because it was drawn on the image
  // as it was. The tool stays.
  async transformImage(transform: ImageTransform): Promise<string | null> {
    if (transform.kind === "resize") {
      const problem = resizeProblem(transform);
      if (problem) return problem;
      const open = this.document?.capture;
      if (open?.width === transform.width && open.height === transform.height)
        return "The image already has this size.";
    }
    // Normally the blur of the text field has done this.
    this.commitTextDraft();
    if (!this.document || this.rebasePending) return null;
    const generation = this.#documentGeneration;
    const before = this.#snapshot();
    const original = this.document.capture;
    this.transformPending = true;
    try {
      const next = await transformedImage(original, transform);
      const annotations = await orientPastedSections(
        transformAnnotations(before.annotations, original, transform),
        transform,
      );
      // A turned section can take more bytes than it did.
      if (!annotationsFit(annotations))
        return "The image was not changed: its annotations would be too large to save.";
      await this.#settlePendingCreate(original);
      if (!this.document || generation !== this.#documentGeneration) {
        this.#discardStaleResult("transform", next.path);
        return "The image was not changed, because it was edited meanwhile.";
      }
      const capture = rebasedCapture(this.document.capture, next);
      this.#installRebased(before, capture, annotations);
      return `The image is now ${capture.width} × ${capture.height}.`;
    } catch (error) {
      return errorText(error, "The image was not changed.");
    } finally {
      this.transformPending = false;
    }
  }

  // The proportions a resize keeps. After a resize that kept them, those of the
  // image it was made from: rounded sides would drift from step to step.
  get imageProportions(): Size | null {
    const capture = this.document?.capture;
    if (!capture?.source) return capture ?? null;
    const source = orientedSize(capture.source.capture, capture.source.orientation);
    const kept =
      Math.abs(capture.width * source.height - capture.height * source.width) <=
      Math.max(source.width, source.height) / 2 + 1e-6;
    return kept ? source : capture;
  }

  // Crop/cut re-base an existing document (same documentId, new image): replace
  // its strip entry in place rather than adding a duplicate. Distinct captures
  // (and in-memory ones without an id) are always prepended. Thin wrapper so
  // applyCrop/applyCut/ingestCompleted/ingestWithoutOpening don't each have to
  // supply DocumentStore.pushRecent's `openCapture`/`currentCapture` params by
  // hand (they can differ — see the seam comment above class EditorState).
  #pushRecent(capture: RecentCapture) {
    this.#documentStore.pushRecent(capture, this.document?.capture ?? null, this.currentCapture);
  }

  // Whether a capture carries annotation work — the predicate behind the
  // consent-on-close rule and clean-document eviction. See
  // DocumentStore.isDocumentDirty for the full rule; this just supplies the
  // live open-document identity/annotation-count it needs.
  isDocumentDirty(capture: RecentCapture): boolean {
    return this.#documentStore.isDocumentDirty(
      this.#withDocumentIdentity(capture),
      this.document ? workspaceKeyFor(this.document.capture) : undefined,
      this.annotations.length,
    );
  }

  // Close a document: drop it from the strip and delete it from disk. Consent for
  // dirty documents is enforced at the call site (the UI confirms before calling
  // this). Closing the open document clears the editor back to empty.
  closeDocument(selected: RecentCapture) {
    // The creation round trip can finish while the discard dialog is open.
    const capture = this.#withDocumentIdentity(selected);
    const isCurrent = this.document
      ? workspaceKeyFor(this.document.capture) === workspaceKeyFor(capture)
      : false;
    this.#documentStore.removeFromRecents(capture);
    this.#documentStore.discardDocument(capture);
    if (isCurrent) this.#clearEditor();
  }

  // Reset the editor to the empty state (no open document). Used when the open
  // document is closed.
  #clearEditor() {
    this.#documentGeneration += 1;
    if (this.#saveTimer) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    this.document = null;
    this.currentCapture = null;
    this.cropRect = null;
    this.annotations = [];
    this.historyPast = [];
    this.historyFuture = [];
    this.#nextAnnotationId = 1;
    this.#resetTransientState();
  }

  #recordHistory() {
    this.#documentGeneration += 1;
    this.historyPast = [...this.historyPast, this.#snapshot()].slice(-HISTORY_LIMIT);
    this.historyFuture = [];
    // Every committed annotation change funnels through here, so this is the one
    // place to trigger persistence (the debounce reads the post-mutation state).
    this.#scheduleDocumentSave();
  }

  // Snapshots reference the same array/object values as the live state. This
  // is safe because every mutation in this class uses immutable-update style
  // (`this.X = [...this.X, ...]`, `this.X = { ...this.X, ... }`), so any value
  // a snapshot points to is effectively frozen at the time of capture.
  //
  // recentCaptures, activeTool, penColor/penWidth, and DOM refs are intentionally
  // NOT snapshotted — recents is a file-history view that persists across undo;
  // activeTool / pen settings are UI state that shouldn't flip on undo.
  //
  // This is the COMMITTED half (see #resetTransientState for the transient half
  // and why they differ): only committed document state belongs here. If a
  // future tool commits output OUTSIDE `annotations`, snapshot that field here
  // too — otherwise undo/redo will silently drop it.
  #snapshot(): EditorSnapshot {
    return {
      document: this.document,
      currentCapture: this.currentCapture,
      cropRect: this.cropRect,
      annotations: this.annotations,
      nextAnnotationId: this.#nextAnnotationId,
    };
  }

  #restore(snapshot: EditorSnapshot, view: "snapshot" | "live" = "snapshot") {
    this.#documentGeneration += 1;
    const live = this.document;
    this.document = snapshot.document && {
      ...snapshot.document,
      capture: this.#withDocumentIdentity(snapshot.document.capture),
    };
    // Zoom and pan are where the user is looking, not document content, so an
    // undo or redo that stays on the same image leaves them alone. Across a
    // crop or cut the image size changes and the snapshot's view is the one
    // that fits it.
    if (
      view === "live" &&
      live &&
      this.document &&
      live.capture.path === this.document.capture.path
    ) {
      this.document = {
        ...this.document,
        zoom: live.zoom,
        fitZoom: live.fitZoom,
        mode: live.mode,
        panX: live.panX,
        panY: live.panY,
      };
    }
    this.currentCapture =
      snapshot.currentCapture && this.#withDocumentIdentity(snapshot.currentCapture);
    // The strip entry shows the open document's image. A crop or cut put the
    // new image there (#pushRecent); going back across one has to put the old
    // image back, or the strip exports and labels an image the editor no
    // longer shows.
    if (this.document) this.#documentStore.syncRecentImage(this.document.capture);
    this.cropRect = snapshot.cropRect;
    // Undo/redo stays on the same capture, so the cached sample canvas remains
    // valid and is deliberately not cleared here.
    this.#resetTransientState();
    this.annotations = snapshot.annotations;
    this.#nextAnnotationId = snapshot.nextAnnotationId;
  }

  #saveCurrentWorkspace() {
    if (!this.document) return;
    this.#documentStore.saveWorkspace(this.document.capture, {
      ...this.#snapshot(),
      historyPast: this.historyPast,
      historyFuture: this.historyFuture,
    });
    // Flush before the caller switches documents so the outgoing document's
    // pending write isn't cancelled by the next document's reschedule.
    this.#flushDocumentSave();
  }

  async applyCut(): Promise<string | null> {
    if (!this.document || !this.cutBand || this.rebasePending) return null;
    const generation = this.#documentGeneration;
    const beforeCut = this.#snapshot();
    const capturePath = this.document.capture.path;
    const axis = this.cutAxis;
    const band = this.cutBand;
    const isCurrent = () => generation === this.#documentGeneration && axis === this.cutAxis;
    const start = Math.round(axis === "horizontal" ? band.y : band.x);
    const length = Math.round(axis === "horizontal" ? band.height : band.width);
    this.cutPending = true;
    try {
      const result = await cutoutCaptureIpc(capturePath, axis, start, length);
      if (result.status === "error") {
        return result.error || "Cut failed.";
      }
      if (!isCurrent()) return this.#discardStaleResult("cut", result.data.path);
      // Same reason as applyCrop's: a cut started inside the create window
      // would build a capture with no documentId at a path the arriving record
      // cannot match, and nothing would ever be written for it again.
      await this.#settlePendingCreate(beforeCut.document?.capture);
      if (!this.document || !isCurrent()) {
        return this.#discardStaleResult("cut", result.data.path);
      }
      const survivors = cutoutAnnotations(
        this.annotations,
        axis,
        start,
        length,
        result.data.width,
        result.data.height,
      );
      const seam: CutSeamAnnotation = {
        kind: "cut",
        id: this.#nextAnnotationId++,
        orientation: axis,
        position: start,
        start: 0,
        span: axis === "horizontal" ? result.data.width : result.data.height,
        color: CUT_SEAM_COLOR_DEFAULT,
        width: CUT_SEAM_WIDTH_DEFAULT,
        amplitude: CUT_SEAM_AMPLITUDE_DEFAULT,
        period: CUT_SEAM_PERIOD_DEFAULT,
      };
      const capture = rebasedCapture(this.document.capture, result.data);
      this.#installRebased(beforeCut, capture, [seam, ...survivors]);
      this.activeTool = "select";
      return `${capture.title} created.`;
    } catch (error) {
      return errorText(error, "Cut failed.");
    } finally {
      this.cutPending = false;
    }
  }

  #restoreWorkspace(workspace: CaptureWorkspaceState) {
    this.#restore(workspace);
    this.historyPast = workspace.historyPast;
    this.historyFuture = workspace.historyFuture;
    this.#sampleCanvas = null;
    this.#sampleContext = null;
    this.#sampleCanvasCapturePath = null;
    this.#sampleRequestId += 1;
  }

  #roundZoom(value: number): number {
    return this.#clamp(Math.round(value * 100) / 100, ZOOM_MIN, ZOOM_MAX);
  }

  #fitZoomFor(capture: RecentCapture): number {
    if (!this.canvasStage) return 1;
    const availableWidth = Math.max(120, this.canvasStage.clientWidth - 112);
    const availableHeight = Math.max(120, this.canvasStage.clientHeight - 112);
    return this.#roundZoom(
      Math.min(1, availableWidth / capture.width, availableHeight / capture.height),
    );
  }

  #clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
  }

  // Bound the pan offset so the frame stays reachable. `|stage - frame| / 2` is
  // exactly the shift needed to bring a frame edge to the stage edge from the
  // centered position — for a zoomed-in frame it lets every edge be reached,
  // for a smaller frame it lets the frame be nudged to either side. The
  // overscroll margin on top lets an edge be pulled clear of the rulers.
  #clampPan(panX: number, panY: number, zoom: number): { x: number; y: number } {
    if (!this.canvasStage || !this.document) return { x: panX, y: panY };
    const stageWidth = this.canvasStage.clientWidth;
    const stageHeight = this.canvasStage.clientHeight;
    const frameWidth = this.document.capture.width * zoom;
    const frameHeight = this.document.capture.height * zoom;
    // When the frame overflows the stage, allow enough overscroll that any edge
    // can be pulled to the *center* of the viewport (overscroll = half the
    // stage), so an off-screen corner can be parked in the middle to work on it
    // — otherwise the clamp jams it ~80px from the edge, right under the
    // Properties pane. When the frame fits, keep the small fixed nudge so a
    // whole-image view can't be shoved far off-center.
    const overscrollX = frameWidth > stageWidth ? stageWidth / 2 : PAN_EDGE_OVERSCROLL;
    const overscrollY = frameHeight > stageHeight ? stageHeight / 2 : PAN_EDGE_OVERSCROLL;
    const maxX = Math.abs(stageWidth - frameWidth) / 2 + overscrollX;
    const maxY = Math.abs(stageHeight - frameHeight) / 2 + overscrollY;
    return {
      x: this.#clamp(panX, -maxX, maxX),
      y: this.#clamp(panY, -maxY, maxY),
    };
  }

  // True when the zoomed frame is larger than the stage in either axis, i.e.
  // some of the image sits off-screen and panning would reveal more of it. Used
  // to decide whether an empty-canvas left-drag with the Select tool should pan
  // (see startSelectionDrag) — at or below fit the whole image is already
  // visible, so grabbing empty space there would only shove it around pointlessly.
  #frameOverflowsStage(): boolean {
    const overflows = this.#frameOverflow();
    return overflows.x || overflows.y;
  }

  #frameOverflow(): { x: boolean; y: boolean } {
    if (!this.canvasStage || !this.document) return { x: false, y: false };
    const { capture, zoom } = this.document;
    return {
      x: capture.width * zoom > this.canvasStage.clientWidth,
      y: capture.height * zoom > this.canvasStage.clientHeight,
    };
  }

  #pointInImage(event: PointerEvent): { x: number; y: number } | null {
    if (!this.document || !this.imageFrame) return null;
    const bounds = this.imageFrame.getBoundingClientRect();
    return {
      x: this.#clamp(
        Math.round((event.clientX - bounds.left) / this.document.zoom),
        0,
        this.document.capture.width,
      ),
      y: this.#clamp(
        Math.round((event.clientY - bounds.top) / this.document.zoom),
        0,
        this.document.capture.height,
      ),
    };
  }

  #rectFromPoints(start: { x: number; y: number }, end: { x: number; y: number }): CropRect {
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(end.x - start.x),
      height: Math.abs(end.y - start.y),
    };
  }

  #cutBandFromPoints(start: Point, end: Point): CropRect {
    const capture = this.document?.capture;
    if (!capture) return { x: 0, y: 0, width: 0, height: 0 };
    if (this.cutAxis === "horizontal") {
      return {
        x: 0,
        y: Math.min(start.y, end.y),
        width: capture.width,
        height: Math.abs(end.y - start.y),
      };
    }
    return {
      x: Math.min(start.x, end.x),
      y: 0,
      width: Math.abs(end.x - start.x),
      height: capture.height,
    };
  }

  // Visual top-to-bottom hit order so Select and Erase both target the visible
  // topmost annotation when several overlap, not merely the last one added.
  #annotationAt(
    point: Point,
    tolerance = Math.max(4, 7 / (this.document?.zoom ?? 1)),
  ): Annotation | null {
    for (const annotation of annotationsInVisualHitOrder(this.annotations)) {
      if (annotationHitTest(annotation, point, tolerance)) {
        return annotation.kind === "image" && annotation.dataUrl === null ? null : annotation;
      }
    }
    return null;
  }

  #boundedAnnotationDelta(annotation: Annotation, dx: number, dy: number): Point {
    if (!this.document) return { x: dx, y: dy };
    const bounds = annotationBounds(annotation);
    const minDx = Math.min(0, -bounds.x);
    const maxDx = Math.max(0, this.document.capture.width - (bounds.x + bounds.width));
    const minDy = Math.min(0, -bounds.y);
    const maxDy = Math.max(0, this.document.capture.height - (bounds.y + bounds.height));
    return {
      x: this.#clamp(dx, minDx, maxDx),
      y: this.#clamp(dy, minDy, maxDy),
    };
  }

  async #ensureSampleCanvas(): Promise<SampleCanvas> {
    if (!this.document) throw new Error("No capture loaded.");
    const capture = this.document.capture;
    if (
      this.#sampleCanvas &&
      this.#sampleContext &&
      this.#sampleCanvasCapturePath === capture.path
    ) {
      return { canvas: this.#sampleCanvas, context: this.#sampleContext };
    }

    const image = await loadImage(capture.assetUrl);
    const canvas = document.createElement("canvas");
    canvas.width = capture.width;
    canvas.height = capture.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.drawImage(image, 0, 0, capture.width, capture.height);

    this.#sampleCanvas = canvas;
    this.#sampleContext = ctx;
    this.#sampleCanvasCapturePath = capture.path;
    return { canvas, context: ctx };
  }

  async #sampleColorAt(point: Point): Promise<SampledColor> {
    const { canvas, context } = await this.#ensureSampleCanvas();
    const x = Math.max(0, Math.min(canvas.width - 1, Math.round(point.x)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.round(point.y)));
    const [r, g, b] = context.getImageData(x, y, 1, 1).data;
    return { point: { x, y }, color: rgbToHex(r, g, b) };
  }

  // Apply an arbitrary color from the custom picker / hex field. Validates and
  // canonicalizes the input, sets it as the active color, and adds it to
  // recents so it stays reachable across tools. Returns true when applied.
  chooseColor(color: string): boolean {
    const normalized = normalizeHexColor(color);
    if (!normalized) return false;
    this.penColor = normalized;
    this.#rememberColor(normalized);
    return true;
  }

  #rememberColor(color: string) {
    this.recentColors = [color, ...this.recentColors.filter((c) => c !== color)].slice(
      0,
      RECENT_COLOR_LIMIT,
    );
  }

  previewColorSample(event: PointerEvent) {
    if (!this.document || this.activeTool !== "color") return;
    const capturePath = this.document.capture.path;
    const requestId = ++this.#sampleRequestId;
    const point = this.#pointInImage(event);
    if (!point) {
      this.colorSample = null;
      return;
    }
    void this.#sampleColorAt(point)
      .then((sample) => {
        if (
          this.activeTool !== "color" ||
          this.document?.capture.path !== capturePath ||
          this.#sampleRequestId !== requestId
        ) {
          return;
        }
        this.colorSample = sample;
      })
      .catch(() => {
        if (this.#sampleRequestId === requestId) this.colorSample = null;
      });
  }

  async commitColorSample(event: PointerEvent): Promise<string | null> {
    if (!this.document || this.activeTool !== "color") return null;
    if (event.button !== 0) return null;
    event.preventDefault();
    const capturePath = this.document.capture.path;
    const requestId = ++this.#sampleRequestId;
    const point = this.#pointInImage(event);
    if (!point) return "Could not read image coordinates.";
    try {
      const sample = await this.#sampleColorAt(point);
      if (this.document?.capture.path !== capturePath || this.activeTool !== "color") return null;
      this.penColor = sample.color;
      this.#rememberColor(sample.color);
      // The pick counts wherever the pointer is by now; its preview does not.
      if (this.#sampleRequestId === requestId) this.colorSample = sample;
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "Color sampling failed.";
    }
  }

  clearColorSample() {
    this.#sampleRequestId += 1;
    this.colorSample = null;
  }

  async copyCurrentColor(): Promise<string | null> {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return "Clipboard API is not available.";
    }
    try {
      await navigator.clipboard.writeText(this.penColor);
      return "Copied " + this.penColor;
    } catch {
      return "Clipboard write failed.";
    }
  }
}

export const editor = new EditorState();
