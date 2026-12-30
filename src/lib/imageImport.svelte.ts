// Opening an image or a ScreenPick document the user already has: files dropped on
// the main window or chosen with the Open button, and the image on the clipboard.
//
// The main window has `dragDropEnabled: false` in tauri.conf.json, so a drop is
// a page event that carries the files' content. With Tauri's own handler the
// page would get paths instead, reading them would need a file-system
// permission, and Tauri would add every dropped folder, however large, to what
// the page may load. The price is that this file has to cancel every drop: the
// webview's own answer to a dropped file is to open it in place of the app.
// Rust refuses that navigation as well (`may_navigate` in lib.rs).
import { commands, events, type CaptureResult, type OpenedDocument } from "./bindings";
import { logError } from "./diagnosticsLog";
import { CLEAN_DOCUMENT_RETENTION } from "./documentStore.svelte";
import { targetIsEditable } from "./domUtils";
import { readDocumentLayer, type Annotation } from "./annotations";
import { editor } from "./editor.svelte";
import { importImage, isFileDragActive, openDocumentFile } from "./editorCommands";
import { errorText } from "./errorText";
import { statusLine } from "./statusLine.svelte";

// MAX_IMPORT_BYTES in image_decode.rs, checked here before a file is read into
// memory.
const MAX_FILE_BYTES = 256 * 1024 * 1024;

// An opened image starts without annotations, and only that many such captures
// are kept (the oldest is removed first). More files at once would remove the
// first ones again.
const MAX_FILES = CLEAN_DOCUMENT_RETENTION;

// What the Open button offers. The content decides, not the name.
export const OPEN_FILE_TYPES = ".png,.jpg,.jpeg,.gif,.webp,.bmp,.tif,.tiff,.screenpick";

// `annotations` is null for an image.
type Opened = { capture: CaptureResult; annotations: Annotation[] | null };

class ImageImport {
  // A drop at this moment would open something; drives the hint in the window.
  dropActive = $state(false);
  #busy = false;

  // The paths stay in Rust. Subscribe before collecting the cold start, and
  // check again if a launch raced the last empty reply. An empty startup check
  // must never disable the Open button or a drop.
  listenForDocuments(ready: Promise<void>): () => void {
    let stopped = false;
    let collecting = false;
    let pending = false;
    let unlisten: (() => void) | undefined;

    async function collect() {
      if (collecting) {
        pending = true;
        return;
      }
      collecting = true;
      try {
        while (!stopped) {
          pending = false;
          const result = await commands.takeLaunchDocument();
          if (!result) {
            if (pending) continue;
            break;
          }
          if (result.Refused !== undefined) {
            statusLine.set(result.Refused);
            continue;
          }
          const opened = checkedDocument(result.Opened, "ScreenPick document");
          if (typeof opened === "string") {
            statusLine.set(`${result.Opened.capture.title} was not opened: ${opened}.`);
            continue;
          }
          editor.ingestDocument(opened.capture, opened.annotations, true);
          statusLine.set(openedMessage([opened.capture], [], 0));
        }
      } catch (error) {
        logError("Opening a launched document failed", error);
        statusLine.set(errorText(error, "Could not open the document."));
      } finally {
        collecting = false;
      }
    }

    void ready.then(async () => {
      if (stopped) return;
      try {
        unlisten = await events.documentOpenRequested.listen(() => void collect());
        if (stopped) unlisten();
      } catch (error) {
        logError("Could not listen for document launches", error);
      }
      await collect();
    });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }

  // Returns the function that removes the listeners.
  listen(target: Window): () => void {
    const over = (event: DragEvent) => this.#dragOver(event);
    const leave = (event: DragEvent) => {
      if (event.relatedTarget === null) this.dropActive = false;
    };
    const drop = (event: DragEvent) => this.#drop(event);
    target.addEventListener("dragenter", over);
    target.addEventListener("dragover", over);
    target.addEventListener("dragleave", leave);
    target.addEventListener("drop", drop);
    return () => {
      target.removeEventListener("dragenter", over);
      target.removeEventListener("dragover", over);
      target.removeEventListener("dragleave", leave);
      target.removeEventListener("drop", drop);
    };
  }

  #dragOver(event: DragEvent) {
    const files = carriesFiles(event);
    // Text dragged within or into a text field stays the field's business.
    if (!files && targetIsEditable(event.target)) return;
    event.preventDefault();
    // A Recent card being dragged out crosses this window first. Dropping it
    // here would open a copy of a capture that is already open.
    this.dropActive = files && !this.#busy && !isFileDragActive();
    if (event.dataTransfer) event.dataTransfer.dropEffect = this.dropActive ? "copy" : "none";
  }

  #drop(event: DragEvent) {
    const files = carriesFiles(event);
    if (!files && targetIsEditable(event.target)) return;
    event.preventDefault();
    const accepted = this.dropActive;
    this.dropActive = false;
    if (accepted && event.dataTransfer) void this.openFiles([...event.dataTransfer.files]);
  }

  // Open the first readable file in the editor and put the others in Recent.
  // One at a time: each is held in memory as a whole, twice.
  async openFiles(files: File[]) {
    if (this.#busy || files.length === 0) return;
    this.#busy = true;
    statusLine.set(files.length === 1 ? "Opening file." : "Opening files.");
    const opened: CaptureResult[] = [];
    const refused: string[] = [];
    try {
      for (const file of files.slice(0, MAX_FILES)) {
        const result = await readFile(file);
        if (typeof result === "string") {
          refused.push(`${file.name} was not opened: ${result}.`);
          continue;
        }
        const { capture, annotations } = result;
        const first = opened.length === 0;
        if (annotations) editor.ingestDocument(capture, annotations, first);
        else if (first) editor.ingestCompleted(capture);
        else editor.ingestWithoutOpening(capture);
        opened.push(capture);
      }
    } finally {
      this.#busy = false;
    }
    statusLine.set(openedMessage(opened, refused, files.length - MAX_FILES));
  }

  // Ctrl/Cmd+V outside a text field. What was copied last is pasted: a copied
  // selection goes into the open screenshot, until another program puts an
  // image on the clipboard. That image opens as a new document.
  async paste() {
    if (this.#busy || editor.clipboardBusy) return;
    const hasSelection = editor.document !== null && editor.regionClipboard !== null;
    this.#busy = true;
    try {
      const result = await commands.importClipboardImage(hasSelection);
      if (result.status === "error") {
        statusLine.set(result.error || "Could not paste the image.");
      } else if (result.data) {
        const image = editor.ingestCompleted(result.data);
        statusLine.set(`Pasted image opened at ${image.width} × ${image.height}.`);
      } else if (hasSelection) {
        statusLine.set(editor.pasteRegion() ?? "Pasted section. Drag it to move.");
      } else {
        statusLine.set("There is no image on the clipboard.");
      }
    } catch (error) {
      logError("Pasting an image failed", error);
      statusLine.set(errorText(error, "Could not paste the image."));
    } finally {
      this.#busy = false;
    }
  }
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

// The saved capture, or why there is none, to follow "<name> was not opened: ".
async function readFile(file: File): Promise<Opened | string> {
  if (file.size > MAX_FILE_BYTES) return "the file is larger than 256 MB";
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.screenpick$/i.test(file.name)) return await readDocument(file.name, bytes);
    const result = await importImage(bytes);
    if (result.status === "error") return result.error;
    const capture = { ...result.data, title: file.name || result.data.title };
    return { capture, annotations: null };
  } catch (error) {
    // Also a dropped folder: it is listed as a file and cannot be read.
    logError("Opening a dropped file failed", error);
    return "it could not be read";
  }
}

async function readDocument(name: string, bytes: Uint8Array): Promise<Opened | string> {
  const result = await openDocumentFile(bytes);
  if (result.status === "error") return result.error;
  return checkedDocument(result.data, name);
}

function checkedDocument(document: OpenedDocument, name: string) {
  const annotations = readDocumentLayer(document.annotations);
  if (!annotations) return "its annotations are damaged";
  const { capture } = document;
  return { capture: { ...capture, title: capture.title.trim() || name }, annotations };
}

function openedMessage(opened: CaptureResult[], refused: string[], skipped: number): string {
  const parts: string[] = [];
  if (opened.length === 1) {
    const { title, width, height } = opened[0];
    parts.push(`${title} opened at ${width} × ${height}.`);
  } else if (opened.length > 1) {
    parts.push(`${opened.length} files opened.`);
  }
  if (refused.length > 0) parts.push(refused[0]);
  if (refused.length > 1) parts.push(`${refused.length - 1} more could not be opened.`);
  if (skipped > 0) parts.push(`Only the first ${MAX_FILES} files were taken.`);
  return parts.join(" ");
}

export const imageImport = new ImageImport();
