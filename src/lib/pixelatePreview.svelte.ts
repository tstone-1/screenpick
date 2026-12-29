// The mosaic the stage shows for pixelate annotations, taken from the export
// renderer. No CSS filter draws a mosaic, and one that only resembled it would
// hide whether text is still readable in the exported blocks.
//
// While a pass is running, or if it fails, the stage shows its backdrop blur,
// which carries less detail than the blocks.
import { annotationsInPaintOrder, type Annotation } from "./annotations";
import { renderPixelateTiles, type PixelateTile } from "./annotationRendering";
import { logWarn } from "./diagnosticsLog";
import type { RecentCapture } from "./documentStore.svelte";
import { loadImage } from "./editorCommands";

type Request = { capture: RecentCapture; layer: Annotation[] };

export class PixelatePreview {
  tiles = $state.raw<ReadonlyMap<number, PixelateTile>>(new Map());
  #shown: Request | null = null;
  #wanted: Request | null = null;
  #running = false;
  #images = new Map<string, Promise<HTMLImageElement>>();
  // Kept between passes: a drag runs one pass per pointer move.
  #canvas: HTMLCanvasElement | null = null;

  update(capture: RecentCapture | null, annotations: Annotation[]) {
    // Whatever is painted after the last pixelate cannot change a tile.
    const ordered = annotationsInPaintOrder(annotations);
    const layer = ordered.slice(0, ordered.findLastIndex((a) => a.kind === "pixelate") + 1);
    if (!capture || layer.length === 0) {
      this.#shown = this.#wanted = this.#canvas = null;
      this.#images.clear();
      if (this.tiles.size > 0) this.tiles = new Map();
      return;
    }
    if (this.#shown?.capture.assetUrl !== capture.assetUrl) {
      this.#images.clear();
      this.tiles = new Map();
    }
    // Edits replace annotations instead of changing them, and an untouched one
    // stays the same proxy. A mismatch here would cost one more pass, no more.
    const same =
      this.#shown?.capture.assetUrl === capture.assetUrl &&
      this.#shown.layer.length === layer.length &&
      this.#shown.layer.every((annotation, index) => annotation === layer[index]);
    if (same) return;
    this.#shown = this.#wanted = { capture, layer };
    void this.#run();
  }

  async #run() {
    if (this.#running) return;
    this.#running = true;
    while (this.#wanted) {
      const { capture, layer } = this.#wanted;
      this.#wanted = null;
      let tiles = new Map<number, PixelateTile>();
      try {
        this.#canvas ??= document.createElement("canvas");
        tiles = await renderPixelateTiles(this.#canvas, capture, layer, (src) => this.#load(src));
      } catch (error) {
        this.#images.clear();
        logWarn("Could not draw the pixelate preview", error);
      }
      // The document may have been switched meanwhile.
      if (this.#shown?.capture.assetUrl === capture.assetUrl) this.tiles = tiles;
    }
    this.#running = false;
  }

  #load(src: string): Promise<HTMLImageElement> {
    const known = this.#images.get(src);
    if (known) return known;
    const image = loadImage(src);
    this.#images.set(src, image);
    return image;
  }
}
