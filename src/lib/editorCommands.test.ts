import { afterEach, expect, it, vi } from "vitest";
import { loadImage } from "./editorCommands";

afterEach(() => vi.unstubAllGlobals());

it("omits embedded screenshot bytes even when the image decoder includes them in its error", async () => {
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      async decode() {
        throw new Error(`Invalid image at ${this.src}`);
      }
    },
  );
  const image = "data:image/png;base64,c3ludGhldGlj";
  await expect(loadImage(image)).rejects.toThrow(/^Could not decode the embedded image\.$/);
  await expect(loadImage("asset://sample.png")).rejects.toThrow("asset://sample.png");
});
