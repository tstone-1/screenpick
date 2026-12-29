// Asks Rust for the pixels around the pointer, one question at a time and always
// for the latest point: pointer moves come faster than the answers.
import { commands, type LoupePixels } from "./bindings";
import { logWarn } from "./diagnosticsLog";
import type { Point } from "./loupe";

export class LoupeSource {
  pixels = $state.raw<(LoupePixels & { radius: number }) | null>(null);
  #wanted: { at: Point; radius: number } | null = null;
  #asking = false;
  // Without a picture there will be none in this selection, so stop asking.
  #none = false;

  async ask(at: Point, radius: number) {
    if (this.#none) return;
    this.#wanted = { at, radius };
    if (this.#asking) return;
    this.#asking = true;
    while (this.#wanted) {
      const { at: point, radius: side } = this.#wanted;
      this.#wanted = null;
      try {
        const pixels = await commands.loupePixels(point.x, point.y, side);
        this.pixels = pixels && { ...pixels, radius: side };
      } catch (error) {
        logWarn("Could not read the pixels for the loupe", error);
        this.pixels = null;
      }
      if (!this.pixels) {
        this.#none = true;
        break;
      }
    }
    this.#asking = false;
  }
}
