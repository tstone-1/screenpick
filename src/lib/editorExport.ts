// File operations for exported screenshots and the Recent menu. Clipboard and
// export render the selected snapshot. Reveal and copy path resolve its
// on-disk artifact before handing the path to the OS.
//
// Split out of editor.svelte.ts alongside documentStore.svelte.ts. Deliberately plain functions, not a class: this
// module holds no `$state` of its own. Every function that needs live editor
// state (the open document's identity, its annotation layer, whether a
// document needs persisting first) takes it as a parameter instead — that's
// what keeps this module free of a dependency on EditorState/DocumentStore,
// per the review's requirement that "export functions can take the state
// they need as parameters." EditorState keeps its existing public methods
// (`editor.exportCapture()`, `editor.revealCapture(capture)`, ...) as thin
// wrappers that supply those parameters from its own fields.
import { commands } from "./bindings";
import {
  copyPngBytesToClipboard as copyPngBytesToClipboardIpc,
  pickDirectory,
  pickPngSavePath,
  savePngBytes as savePngBytesIpc,
  savePngBytesNew as savePngBytesNewIpc,
  startFileDrag as startFileDragIpc
} from "./editorCommands";
import { renderFlattenedPng } from "./annotationRendering";
import { logWarn } from "./diagnosticsLog";
import type { Annotation } from "./annotations";
import type { RecentCapture } from "./documentStore.svelte";

const { revealInDir: revealInDirIpc } = commands;

// Upper bound on filename-suffix bumps when batch-exporting captures with the
// same slug into one folder (`screenshot.png`, `screenshot-2.png`, ...). A guard
// against an unbounded loop if every candidate name is somehow taken; far above
// any realistic same-title batch.
const MAX_EXPORT_NAME_ATTEMPTS = 1000;

// Windows reserved device names (case-insensitive, extension-independent) —
// `CON.png`, `com1.png`, etc. all fail to create on that OS, even though the
// name is otherwise a perfectly valid slug. Batch export derives filenames
// from capture titles, so a title that happens to slugify down to one of
// these (a window literally titled "Con", or "COM1" for a serial-port app)
// needs a disambiguating suffix rather than failing the whole batch.
const WINDOWS_RESERVED_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9"
]);

// Slugify a capture title into a filesystem-safe base name (no extension),
// used for both the single-image save dialog's default name and the batch
// export's per-file name. Lowercased; runs of characters that aren't a letter
// or digit (this also covers the characters illegal in Windows filenames,
// `:\/*?"<>|`) collapse to a single hyphen; leading/trailing hyphens trimmed.
// Falls back to a generic name when the title has no usable characters, and
// appends a suffix when the result would otherwise collide with a Windows
// reserved device name. The multiplication sign (U+00D7) in crop and cut
// sizes becomes an x, so "100 x 80" stays readable in the filename.
export function slugifyCaptureTitle(title: string): string {
  const name = title
    .toLowerCase()
    .replace(/×/g, "x")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
  const base = name || "screenpick-capture";
  return WINDOWS_RESERVED_NAMES.has(base) ? `${base}-capture` : base;
}

// Slugify a capture title into a suggested PNG filename, used for both the
// single-image save dialog's default name and the batch export's per-file
// name.
function suggestedPngName(capture: RecentCapture): string {
  return `${slugifyCaptureTitle(capture.title)}.png`;
}

// Shared save tail for both export paths (the open document's own export
// button, and a Recent-strip capture's "Save image as..."): slugify the
// capture title into a suggested filename, prompt for a PNG destination,
// flatten `annotations` over the capture, and write. Returns an error
// message, or null on success/cancel. Exported under the name `exportRecentCapture`
// alone would undersell that EditorState.exportCapture() (open document) uses
// it too — kept as one function since the two call sites are identical once
// their capture/annotations are resolved by the caller.
export async function saveFlattenedPng(
  capture: RecentCapture,
  annotations: Annotation[]
): Promise<string | null> {
  const suggested = suggestedPngName(capture);
  try {
    const dest = await pickPngSavePath(suggested);
    if (!dest) return null;
    const bytes = await renderFlattenedPng(capture, annotations);
    const result = await savePngBytesIpc(dest, bytes);
    if (result.status === "error") return result.error || "Export failed.";
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error || "Export failed.");
  }
}

// Write `bytes` into `dir` under the capture's slugified name, never
// overwriting an existing file. The backend writes with `create_new`, so a
// name that's already taken — by a pre-existing file on disk OR an earlier
// capture written in this same batch — comes back as "not written" and we bump
// `-2`, `-3`, ... until one sticks. Disk is the single source of truth, which
// is why there's no in-memory "used names" set. Returns an error message, or
// null on success. Forward slash is a valid path separator on Windows too, so
// the join works for the dialog-returned directory on every platform.
async function writeWithoutClobber(
  dir: string,
  capture: RecentCapture,
  bytes: Uint8Array
): Promise<string | null> {
  const base = suggestedPngName(capture).replace(/\.png$/i, "");
  for (let n = 1; n <= MAX_EXPORT_NAME_ATTEMPTS; n += 1) {
    const name = n === 1 ? `${base}.png` : `${base}-${n}.png`;
    const result = await savePngBytesNewIpc(`${dir}/${name}`, bytes);
    if (result.status === "error") return result.error || "Export failed.";
    if (result.data) return null; // wrote a fresh file
    // result.data === false: the name already exists — try the next suffix.
  }
  return `Too many files already named like "${base}".`;
}

// Batch "Save images as...": save several recent captures into a single
// user-chosen folder in one go (used by the Recent list's multi-selection
// context menu). Each selected screenshot and its annotations were captured
// together before any async work. Each file is named from its slugified title and de-duplicated
// within the batch so two captures sharing a title don't overwrite each
// other. Returns a human-readable status to surface in the activity bar, or
// null when the user cancels the folder picker. Delegates to the single
// export (with its native save dialog) when only one capture is selected.
export async function exportRecentCaptures(
  snapshots: { capture: RecentCapture; annotations: Annotation[] }[]
): Promise<string | null> {
  if (snapshots.length === 0) return null;
  if (snapshots.length === 1) {
    const { capture, annotations } = snapshots[0];
    return saveFlattenedPng(capture, annotations);
  }
  let dir: string | null;
  try {
    dir = await pickDirectory("Save images to folder");
  } catch (error) {
    return error instanceof Error ? error.message : String(error || "Export failed.");
  }
  if (!dir) return null;
  let saved = 0;
  const errors: string[] = [];
  for (const { capture, annotations } of snapshots) {
    try {
      const bytes = await renderFlattenedPng(capture, annotations);
      const error = await writeWithoutClobber(dir, capture, bytes);
      if (error) errors.push(error);
      else saved += 1;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error || "Export failed."));
    }
  }
  if (errors.length === 0) return `Saved ${saved} images to ${dir}.`;
  if (saved === 0) return `Could not save images. ${errors[0]}`;
  return `Saved ${saved} of ${snapshots.length} images; ${errors.length} failed (${errors[0]}).`;
}

export async function revealCapture(currentPath: () => Promise<string>): Promise<string | null> {
  try {
    const result = await revealInDirIpc(await currentPath());
    if (result.status === "error") return result.error || "Could not reveal the file.";
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error || "Could not reveal the file.");
  }
}

export async function copyCapturePath(currentPath: () => Promise<string>): Promise<string | null> {
  try {
    const path = await currentPath();
    await navigator.clipboard.writeText(path);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error || "Could not copy the path.");
  }
}

// Start a native OS drag of one or more Recent captures so they can be dropped
// into other apps (a chat, an editor, Explorer) as real image
// files. Drags each capture's flattened `current.png` (annotations baked in,
// matching copy/export).
//
// The native drag MUST start synchronously inside the `dragstart` gesture (see
// startFileDrag in editorCommands.ts), so — unlike reveal/copy-path/copy-image
// — this cannot await a persist first. It instead REQUESTS one and hands the
// paths over without waiting: `flushPendingSave` is fired and deliberately not
// awaited, so `startFileDragIpc` below still runs in this same tick.
//
// What that buys, given the annotate-then-drag gesture used to hand out a
// stale render almost every time (a 500 ms debounce plus a full-size render
// plus the IPC write):
//   - The caller (+page.svelte) already flushed on `pointerdown`, one pointer
//     event earlier, so the write typically has the whole press-and-move to
//     land in.
//   - This second flush covers a drag that starts without a preceding
//     pointerdown flush (a keyboard-initiated drag, a re-drag after the
//     annotation changed mid-press).
//   - The OS reads the file bytes at DROP time, not at drag start, so a write
//     still in flight here usually lands before anything is read.
//
// Residual race, honestly: nothing here blocks the drop. If the render+write
// is still in flight when the user drops, the receiving app gets the previous
// save's bytes. And a capture that has annotations but has never been
// persisted has no `currentPath` at all, so the path resolved below is the
// un-annotated base raster — the flush may create `current.png` a moment
// later, but this drag already handed out `path`. Both windows are narrow;
// neither is closed.
//
// `preview` is the picture under the pointer, a small PNG data URL from
// dragPreview.ts. It is never one of the dragged files: the plugin draws its
// icon at full pixel size. No-op when nothing resolves to a usable path.
export function dragCaptures(
  captures: RecentCapture[],
  preview: string,
  flushPendingSave: () => Promise<void>
): void {
  const paths = captures
    .map((capture) => capture.currentPath ?? capture.path)
    .filter((path): path is string => Boolean(path));
  if (paths.length === 0) return;
  // Fire-and-forget: awaiting here would drop the native drag (see above). A
  // failed flush is not surfaced — the drag itself still proceeds, and the
  // persist path reports its own errors through DocumentStore.persistError.
  void flushPendingSave().catch((error) => {
    logWarn("flush before drag-out failed", error);
  });
  // startFileDrag rejects if the native drag can't start. Log but don't
  // surface it: a failed drag is a no-op gesture (nothing drops), and there's
  // no activity-bar context for a drag the way there is for a click action.
  void startFileDragIpc(paths, preview).catch((error) => {
    logWarn("drag-out failed to start", error);
  });
}

// Copy the flattened capture (crop + annotations, exactly as shown) to the
// OS clipboard. Returns an error message on failure, or null on success.
export async function copyToClipboard(
  capture: RecentCapture,
  annotations: Annotation[]
): Promise<string | null> {
  try {
    const bytes = await renderFlattenedPng(capture, annotations);
    const result = await copyPngBytesToClipboardIpc(bytes);
    if (result.status === "error") return result.error || "Copy to clipboard failed.";
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error || "Copy to clipboard failed.");
  }
}
