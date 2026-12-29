// The result panel of the editor's Read text button. The picture is the one an
// export would hand out, selection included, and the system's own text
// recognition reads it (ocr_read.rs). What was read is never logged.
import { commands } from "./bindings";
import { logError } from "./diagnosticsLog";
import type { ExportedPicture } from "./editor.svelte";
import { readTextInImage } from "./editorCommands";
import { statusLine } from "./statusLine.svelte";

export class TextReader {
  // Whether the system can do it at all. The button is not shown until then.
  available = $state(false);
  // The text of the last reading. Empty: there was none in the picture.
  result = $state<string | null>(null);
  pending = $state(false);

  async checkAvailable() {
    try {
      this.available = await commands.canReadText();
    } catch (error) {
      logError(`Asking for the text recognition failed: ${String(error)}`);
    }
  }

  dismiss() {
    this.result = null;
  }

  async read(picture: () => Promise<ExportedPicture | string>) {
    if (this.pending) return;
    this.pending = true;
    this.result = null;
    statusLine.set("Reading text...");
    try {
      const source = await picture();
      if (typeof source === "string") {
        statusLine.set(source);
        return;
      }
      const read = await readTextInImage(source.bytes);
      // The text of a picture that is no longer there must not replace what is
      // on the clipboard by now.
      if (!source.isCurrent()) {
        statusLine.set("The screenshot was changed or closed, so its text was not read.");
        return;
      }
      if (read.status === "error") {
        statusLine.set(read.error || "Could not read the text.");
        return;
      }
      this.result = read.data;
      if (read.data === "") statusLine.set("No text found.");
      else await this.copy();
    } catch (error) {
      logError(`Read text failed: ${String(error)}`);
      statusLine.set("Could not read the text.");
    } finally {
      this.pending = false;
    }
  }

  async copy() {
    if (!this.result) return;
    try {
      const copied = await commands.copyText(this.result);
      statusLine.set(
        copied.status === "ok" ? "Text copied to the clipboard." : `Text read. ${copied.error}`,
      );
    } catch (error) {
      logError(`Copy of the text failed: ${String(error)}`);
      statusLine.set("Could not copy the text to the clipboard.");
    }
  }
}

export const textReader = new TextReader();
