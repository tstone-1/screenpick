import type { StepAnnotation } from "./annotations";

// The ink of a label at a font size of 1: distances from the text origin on the
// baseline, as in TextMetrics (`left` counts to the left, `ascent` upwards).
export type LabelInk = { left: number; right: number; ascent: number; descent: number };

export type StepLabel = { text: string; fontSize: number; x: number; y: number };

const FONT_PER_RADIUS = 1.2;
// The part of the radius that the corners of the label may reach.
const FIT = 0.82;

// Font size and origin that put the ink of the number in the middle of the
// circle and inside it. Stage and export both use this one placement: SVG and
// canvas name their centered baselines alike but do not place them alike.
export function placeStepLabel(step: StepAnnotation, ink: LabelInk): StepLabel {
  const { position, radius } = step;
  const halfDiagonal = Math.hypot(ink.left + ink.right, ink.ascent + ink.descent) / 2;
  const fontSize = radius * Math.min(FONT_PER_RADIUS, FIT / halfDiagonal);
  const centerX = (fontSize * (ink.right - ink.left)) / 2;
  const centerY = (fontSize * (ink.descent - ink.ascent)) / 2;
  return {
    text: String(step.number),
    fontSize,
    x: position.x - centerX,
    y: position.y - centerY,
  };
}

const DARK = "#20242a";
const DARK_LUMINANCE = relativeLuminance(DARK);

// White or dark, whichever has the higher WCAG contrast on the fill.
export function stepTextColor(fill: string): string {
  const luminance = relativeLuminance(fill);
  return contrastRatio(luminance, 1) >= contrastRatio(luminance, DARK_LUMINANCE) ? "#ffffff" : DARK;
}

function contrastRatio(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const [red, green, blue] = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
