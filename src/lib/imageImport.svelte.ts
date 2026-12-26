// Opening an image the user already has: files dropped on the main window and
// the image on the clipboard.
//
// The main window has `dragDropEnabled: false` in tauri.conf.json, so a drop is
// a page event that carries the files' content. With Tauri's own handler the
// page would get paths instead, reading them would need a file-system
// permission, and Tauri would add every dropped folder, however large, to what
// the page may load. The price is that this file has to cancel every drop: the
// webview's own answer to a dropped file is to open it in place of the app.
// Rust refuses that navigation as well (`may_navigate` in lib.rs).
import { commands, type CaptureResult } from "./bindings";
import { logError } from "./diagnosticsLog";
import { CLEAN_DOCUMENT_RETENTION } from "./documentStore.svelte";
import { targetIsEditable } from "./domUtils";
import { editor } from "./editor.svelte";
import { importImage, isFileDragActive } from "./editorCommands";
import { errorText } from "./errorText";
import { statusLine } from "./statusLine.svelte";

// MAX_IMPORT_BYTES in image_decode.rs, checked here before a file is read into
// memory.
const MAX_FILE_BYTES = 256 * 1024 * 1024;

// An opened image starts without annotations, and only that many such captures
// are kept (the oldest is removed first). More files at once would remove the
// first ones again.
const MAX_FILES = CLEAN_DOCUMENT_RETENTION;

class ImageImport {
  // A drop at this moment would open something; drives the hint in the window.
  dropActive = $state(false);
  #busy = false;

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
    statusLine.set(files.length === 1 ? "Opening image." : "Opening images.");
    const opened: CaptureResult[] = [];
    const refused: string[] = [];
    try {
      for (const file of files.slice(0, MAX_FILES)) {
        const result = await readFile(file);
        if (typeof result === "string") {
          refused.push(`${file.name} was not opened: ${result}.`);
          continue;
        }
        if (opened.length === 0) editor.ingestCompleted(result);
        else editor.ingestWithoutOpening(result);
        opened.push(result);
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
async function readFile(file: File): Promise<CaptureResult | string> {
  if (file.size > MAX_FILE_BYTES) return "the file is larger than 256 MB";
  try {
    const result = await importImage(new Uint8Array(await file.arrayBuffer()));
    if (result.status === "error") return result.error;
    return { ...result.data, title: file.name || result.data.title };
  } catch (error) {
    // Also a dropped folder: it is listed as a file and cannot be read.
    logError("Opening a dropped file failed", error);
    return "it could not be read";
  }
}

function openedMessage(opened: CaptureResult[], refused: string[], skipped: number): string {
  const parts: string[] = [];
  if (opened.length === 1) {
    const { title, width, height } = opened[0];
    parts.push(`${title} opened at ${width} × ${height}.`);
  } else if (opened.length > 1) {
    parts.push(`${opened.length} images opened.`);
  }
  if (refused.length > 0) parts.push(refused[0]);
  if (refused.length > 1) parts.push(`${refused.length - 1} more could not be opened.`);
  if (skipped > 0) parts.push(`Only the first ${MAX_FILES} files were taken.`);
  return parts.join(" ");
}

export const imageImport = new ImageImport();
