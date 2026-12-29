// Rotate, flip and resize as geometry: the matrix that moves the pixels also
// moves the annotations, so the two cannot disagree. Drawing is in
// imageTransformRendering.ts.
import {
  TEXT_BACKGROUND_PADDING_X,
  annotationBounds,
  type Annotation,
  type CropRect,
  type Point,
  type TextAnnotation,
  type TriangleApex,
} from "./annotations";
import { BLUR_RADIUS_MIN } from "./canvasBlur";
import { PIXELATE_BLOCK_MIN } from "./canvasPixelate";

export type ImageTransform =
  | { kind: "rotate-left" | "rotate-right" | "flip-horizontal" | "flip-vertical" }
  | { kind: "resize"; width: number; height: number };

export type Size = { width: number; height: number };

// Mirrored left to right first, then turned clockwise in steps of 90 degrees.
export type Orientation = { mirrored: boolean; turns: number };

export const UPRIGHT: Orientation = { mirrored: false, turns: 0 };

// As in CanvasRenderingContext2D.setTransform: x' = ax + cy + e, y' = bx + dy + f.
type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

// Canvas limits differ per webview; both take this side length. The area is what
// opening an image accepts (MAX_IMPORT_BYTES in image_decode.rs).
const RESIZE_SIDE_MAX = 16384;
const RESIZE_PIXELS_MAX = 64 * 1024 * 1024;

// Why an image cannot have this size, or null.
export function resizeProblem({ width, height }: Size): string | null {
  const valid = (side: number) => Number.isInteger(side) && side >= 1 && side <= RESIZE_SIDE_MAX;
  if (!valid(width) || !valid(height))
    return `Width and height must be whole numbers from 1 to ${RESIZE_SIDE_MAX}.`;
  if (width * height > RESIZE_PIXELS_MAX)
    return "This size is too large. The limit is about 67 megapixels.";
  return null;
}

export function orientedSize({ width, height }: Size, { turns }: Orientation): Size {
  return turns % 2 === 0 ? { width, height } : { width: height, height: width };
}

export function orientationMatrix(
  { width, height }: Size,
  { mirrored, turns }: Orientation,
): Matrix {
  const [a, b, c, d, e, f] = (
    [
      [1, 0, 0, 1, 0, 0],
      [0, 1, -1, 0, height, 0],
      [-1, 0, 0, -1, width, height],
      [0, -1, 1, 0, 0, width],
    ] satisfies Matrix[]
  )[turns];
  return mirrored ? [-a, -b, c, d, e + a * width, f + b * width] : [a, b, c, d, e, f];
}

const STEPS: Record<Exclude<ImageTransform["kind"], "resize">, Orientation> = {
  "rotate-right": { mirrored: false, turns: 1 },
  "rotate-left": { mirrored: false, turns: 3 },
  "flip-horizontal": { mirrored: true, turns: 0 },
  "flip-vertical": { mirrored: true, turns: 2 },
};

export function orientationOf(transform: ImageTransform): Orientation {
  return transform.kind === "resize" ? UPRIGHT : STEPS[transform.kind];
}

// `first`, then `second`. A mirror moved in front of a turn reverses the turn.
export function combined(first: Orientation, second: Orientation): Orientation {
  const turned = second.mirrored ? 4 - first.turns : first.turns;
  return {
    mirrored: first.mirrored !== second.mirrored,
    turns: (turned + second.turns) % 4,
  };
}

export function transformedSize(size: Size, transform: ImageTransform): Size {
  return transform.kind === "resize"
    ? { width: transform.width, height: transform.height }
    : orientedSize(size, orientationOf(transform));
}

// The annotations of an image of `size` after `transform`. The pixels of pasted
// sections are not part of it: orientPastedSections turns those.
export function transformAnnotations(
  annotations: Annotation[],
  size: Size,
  transform: ImageTransform,
): Annotation[] {
  const target = transformedSize(size, transform);
  const matrix: Matrix =
    transform.kind === "resize"
      ? [target.width / size.width, 0, 0, target.height / size.height, 0, 0]
      : orientationMatrix(size, orientationOf(transform));
  return annotations.map((annotation) => transformAnnotation(annotation, matrix, target));
}

function mapped([a, b, c, d, e, f]: Matrix, { x, y }: Point): Point {
  return { x: a * x + c * y + e, y: b * x + d * y + f };
}

function mappedRect(matrix: Matrix, rect: CropRect): CropRect {
  const one = mapped(matrix, rect);
  const two = mapped(matrix, { x: rect.x + rect.width, y: rect.y + rect.height });
  return {
    x: Math.min(one.x, two.x),
    y: Math.min(one.y, two.y),
    width: Math.abs(two.x - one.x),
    height: Math.abs(two.y - one.y),
  };
}

function transformAnnotation(annotation: Annotation, matrix: Matrix, image: Size): Annotation {
  const [a, b, c, d] = matrix;
  const along = { x: Math.abs(a) + Math.abs(b), y: Math.abs(c) + Math.abs(d) };
  // One size for both axes. The larger factor, because a stroke, a blur and a
  // block may hide something: with the smaller one, a picture stretched in one
  // direction would show more than before.
  const scale = Math.max(along.x, along.y);
  const resized = along.x !== 1 || along.y !== 1;
  switch (annotation.kind) {
    case "image":
    case "highlight":
      return { ...annotation, rect: mappedRect(matrix, annotation.rect) };
    case "blur":
      return {
        ...annotation,
        rect: mappedRect(matrix, annotation.rect),
        radius: resized ? Math.max(BLUR_RADIUS_MIN, annotation.radius * scale) : annotation.radius,
      };
    case "pixelate":
      return {
        ...annotation,
        rect: mappedRect(matrix, annotation.rect),
        blockSize: resized
          ? Math.max(PIXELATE_BLOCK_MIN, annotation.blockSize * scale)
          : annotation.blockSize,
      };
    case "shape": {
      const shape = {
        ...annotation,
        rect: mappedRect(matrix, annotation.rect),
        width: annotation.width * scale,
      };
      if (annotation.shape !== "triangle") return shape;
      const { apex, ...upwards } = shape;
      const turned = turnedApex(apex ?? "up", matrix);
      return turned === "up" ? upwards : { ...upwards, apex: turned };
    }
    case "pen":
    case "erase":
      return {
        ...annotation,
        points: annotation.points.map((point) => mapped(matrix, point)),
        width: annotation.width * scale,
      };
    case "arrow":
      return {
        ...annotation,
        start: mapped(matrix, annotation.start),
        end: mapped(matrix, annotation.end),
        ...(annotation.bend ? { bend: mapped(matrix, annotation.bend) } : {}),
        width: annotation.width * scale,
      };
    case "step":
      return {
        ...annotation,
        position: mapped(matrix, annotation.position),
        radius: annotation.radius * scale,
      };
    case "cut": {
      const horizontal = annotation.orientation === "horizontal";
      const { x, y, width, height } = mappedRect(
        matrix,
        horizontal
          ? { x: annotation.start, y: annotation.position, width: annotation.span, height: 0 }
          : { x: annotation.position, y: annotation.start, width: 0, height: annotation.span },
      );
      const lengthwise = horizontal ? along.x : along.y;
      const across = horizontal ? along.y : along.x;
      return {
        ...annotation,
        ...(horizontal === (a !== 0)
          ? { orientation: "horizontal" as const, position: y, start: x, span: width }
          : { orientation: "vertical" as const, position: x, start: y, span: height }),
        width: annotation.width * scale,
        amplitude: annotation.amplitude * across,
        period: annotation.period * lengthwise,
      };
    }
    case "text":
      return resized
        ? {
            ...scaledText(annotation, Math.min(along.x, along.y)),
            position: mapped(matrix, annotation.position),
          }
        : uprightText(annotation, matrix, image);
  }
}

const APEX_DIRECTIONS: Record<TriangleApex, Point> = {
  up: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

function turnedApex(apex: TriangleApex, [a, b, c, d]: Matrix): TriangleApex {
  const { x, y } = mapped([a, b, c, d, 0, 0], APEX_DIRECTIONS[apex]);
  if (x !== 0) return x > 0 ? "right" : "left";
  return y > 0 ? "down" : "up";
}

function scaledText(text: TextAnnotation, factor: number): TextAnnotation {
  return {
    ...text,
    fontSize: text.fontSize * factor,
    ...(text.measuredWidth === undefined ? {} : { measuredWidth: text.measuredWidth * factor }),
  };
}

// Text stays horizontal and readable. Its middle moves with the picture; then
// the text is pushed back into the image, and made smaller if a turn left less
// width than it needs, because nobody would notice in an export that its end
// is missing.
function uprightText(text: TextAnnotation, matrix: Matrix, image: Size): TextAnnotation {
  const before = annotationBounds(text);
  const middle = mapped(matrix, {
    x: before.x + before.width / 2,
    y: before.y + before.height / 2,
  });
  const padding = text.background ? TEXT_BACKGROUND_PADDING_X * 2 : 0;
  const fitting = (image.width - padding) / (before.width - padding);
  const turned = matrix[0] === 0;
  const next = turned && fitting > 0 && fitting < 1 ? scaledText(text, fitting) : text;
  const { width, height } = annotationBounds(next);
  const inside = (value: number, limit: number) =>
    // Without the rounding, four turns end a few 1e-14 beside the start.
    Math.round(Math.max(0, Math.min(value, limit)) * 1e6) / 1e6;
  return {
    ...next,
    position: {
      x: inside(middle.x - width / 2, image.width - width),
      y: inside(middle.y - height / 2, image.height - height),
    },
  };
}
