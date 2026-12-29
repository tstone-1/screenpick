// The pixels of a turned, flipped or resized image.
import { canvasToPngBytes } from "./annotationRendering";
import type { Annotation } from "./annotations";
import type { CaptureResult, ImageSource, RecentCapture } from "./documentStore.svelte";
import { importImage, loadImage } from "./editorCommands";
import {
  UPRIGHT,
  combined,
  orientationMatrix,
  orientationOf,
  orientedSize,
  transformedSize,
  type ImageTransform,
  type Orientation,
  type Size,
} from "./imageTransform";

const TITLES: Record<ImageTransform["kind"], string> = {
  "rotate-left": "Rotated",
  "rotate-right": "Rotated",
  "flip-horizontal": "Flipped",
  "flip-vertical": "Flipped",
  resize: "Resized",
};

const upright = ({ mirrored, turns }: Orientation) => !mirrored && turns === 0;
const sameSize = (a: Size, b: Size) => a.width === b.width && a.height === b.height;

function newCanvas({ width, height }: Size) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  return { canvas, ctx };
}

// `size` is the size before the turn.
function drawOriented(image: CanvasImageSource, size: Size, orientation: Orientation) {
  const { canvas, ctx } = newCanvas(orientedSize(size, orientation));
  // Pixel to pixel, nothing to interpolate.
  ctx.imageSmoothingEnabled = false;
  ctx.setTransform(...orientationMatrix(size, orientation));
  ctx.drawImage(image, 0, 0, size.width, size.height);
  return canvas;
}

// The image of `capture` after `transform`, stored as a capture.
//
// Every step is drawn from the image the first step started from, with all
// steps since put together. Four turns or two flips are that image again (the
// same file, not a copy), going back to the first size brings back every pixel,
// and ten sizes one after the other lose no more than the last one alone.
export async function transformedImage(
  capture: RecentCapture,
  transform: ImageTransform,
): Promise<CaptureResult & Pick<RecentCapture, "source">> {
  const { source: _source, ...self } = capture;
  const source: ImageSource = capture.source ?? { capture: self, orientation: UPRIGHT };
  const orientation = combined(source.orientation, orientationOf(transform));
  const target = transformedSize(capture, transform);
  // The size before the turn; swapping the sides twice changes nothing.
  const size = orientedSize(target, orientation);
  const original = source.capture;
  if (upright(orientation) && sameSize(size, original)) return original;

  let image: CanvasImageSource = await loadImage(original.assetUrl);
  if (!sameSize(size, original)) {
    const { canvas, ctx } = newCanvas(size);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, size.width, size.height);
    image = canvas;
  }
  const canvas =
    image instanceof HTMLCanvasElement && upright(orientation)
      ? image
      : drawOriented(image, size, orientation);
  // importImage writes the bytes into the app cache as a capture of its own,
  // which is all a new base image needs.
  const result = await importImage(await canvasToPngBytes(canvas));
  if (result.status === "error") throw new Error(`The image was not changed: ${result.error}.`);
  if (!sameSize(result.data, target)) throw new Error("The changed image has the wrong size.");
  return {
    ...result.data,
    title: `${TITLES[transform.kind]} - ${target.width} × ${target.height}`,
    source: { capture: original, orientation },
  };
}

// Pasted sections are pictures, so they turn with the image. A resize leaves
// their pixels alone and only draws them in another size.
export async function orientPastedSections(
  annotations: Annotation[],
  transform: ImageTransform,
): Promise<Annotation[]> {
  const orientation = orientationOf(transform);
  if (upright(orientation)) return annotations;
  return Promise.all(
    annotations.map(async (annotation) => {
      if (annotation.kind !== "image" || annotation.dataUrl === null) return annotation;
      const image = await loadImage(annotation.dataUrl);
      const size = { width: image.naturalWidth, height: image.naturalHeight };
      return {
        ...annotation,
        dataUrl: drawOriented(image, size, orientation).toDataURL("image/png"),
      };
    }),
  );
}
