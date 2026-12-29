<script lang="ts">
  import { loupeCell, loupePosition, loupeRadius, type Point } from "#lib/loupe.ts";
  import { LoupeSource } from "#lib/loupePixels.svelte.ts";

  let { pointer }: { pointer: Point } = $props();

  const source = new LoupeSource();
  // Read with every move: the overlay can be on a display of another scaling than
  // the one it was created on.
  const scale = $derived((void pointer, window.devicePixelRatio || 1));
  const pixels = $derived(source.pixels);
  const cell = $derived(loupeCell(scale));
  const side = $derived(pixels ? (2 * pixels.radius + 1) * cell : 0);

  const CAPTION_HEIGHT = 24;
  const position = $derived(
    loupePosition(
      pointer,
      { width: side, height: side + CAPTION_HEIGHT },
      { width: window.innerWidth, height: window.innerHeight },
      scale,
    ),
  );

  $effect(() => void source.ask(pointer, loupeRadius(scale)));

  function draw(canvas: HTMLCanvasElement) {
    $effect(() => {
      const shown = source.pixels;
      if (!shown) return;
      const count = 2 * shown.radius + 1;
      canvas.width = count;
      canvas.height = count;
      canvas
        .getContext("2d")
        ?.putImageData(new ImageData(new Uint8ClampedArray(shown.rgba), count, count), 0, 0);
    });
  }
</script>

{#if pixels}
  <div class="loupe" aria-hidden="true" style={`left: ${position.x}px; top: ${position.y}px;`}>
    <div class="view" style={`width: ${side}px; height: ${side}px;`}>
      <canvas {@attach draw}></canvas>
      <i
        style={`left: ${pixels.radius * cell}px; top: ${pixels.radius * cell}px; width: ${cell}px; height: ${cell}px;`}
      ></i>
    </div>
    <span style={`height: ${CAPTION_HEIGHT}px;`}>{pixels.x}, {pixels.y}</span>
  </div>
{/if}

<style>
  .loupe {
    position: absolute;
    z-index: 1;
    pointer-events: none;
    background: var(--overlay-accent);
    border-radius: 6px;
    box-shadow:
      0 0 0 2px var(--overlay-accent),
      0 0 0 3px var(--overlay-halo),
      0 4px 14px var(--overlay-loupe-shadow);
  }

  .view {
    position: relative;
    overflow: hidden;
    /* Beyond the edge of the display. */
    background: var(--overlay-loupe);
    border-radius: 4px 4px 0 0;
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
    image-rendering: pixelated;
  }

  /* The pixel under the pointer: a light and a dark line, so that one of them is
     seen on every picture. */
  i {
    position: absolute;
    box-shadow:
      0 0 0 1px var(--overlay-loupe),
      0 0 0 2px var(--overlay-loupe-text);
  }

  span {
    display: block;
    color: var(--overlay-loupe-text);
    font:
      12px/24px system-ui,
      sans-serif;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
</style>
