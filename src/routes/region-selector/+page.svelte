<script lang="ts">
  import "#lib/overlay.css";
  import { commands } from "#lib/bindings.ts";
  import type { Point } from "#lib/loupe.ts";
  import { usePickerSession } from "#lib/pickerSession.svelte.ts";
  import RegionLoupe from "../../lib/RegionLoupe.svelte";

  let start = $state<Point | null>(null);
  let current = $state<Point | null>(null);
  // Also without a drag: the loupe helps to find the first corner.
  let hover = $state.raw<Point | null>(null);
  let surface: HTMLElement;
  let activePointer: number | null = null;
  const session = usePickerSession({
    onConfirm: (region: { x: number; y: number; width: number; height: number }) =>
      commands.finishRegionSelection({ ...region, scaleFactor: window.devicePixelRatio }),
    onCancel: () => {
      clearSelection();
      return commands.cancelRegionSelection();
    },
  });

  let selection = $derived.by(() => {
    if (!start || !current) return null;
    const x = Math.min(start.x, current.x);
    const y = Math.min(start.y, current.y);
    const width = Math.abs(current.x - start.x);
    const height = Math.abs(current.y - start.y);
    return { x, y, width, height };
  });

  function pointFromEvent(event: PointerEvent): Point {
    return {
      x: Math.max(0, Math.min(window.innerWidth, event.clientX)),
      y: Math.max(0, Math.min(window.innerHeight, event.clientY)),
    };
  }

  function beginSelection(event: PointerEvent) {
    if (session.locked || activePointer !== null || event.button !== 0) return;
    const point = pointFromEvent(event);
    hover = point;
    start = point;
    current = point;
    activePointer = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function updateSelection(event: PointerEvent) {
    if (session.locked || (activePointer !== null && activePointer !== event.pointerId)) return;
    hover = pointFromEvent(event);
    if (activePointer !== null) current = hover;
  }

  // A drag keeps its pointer beyond the edge of the display.
  function leaveOverlay() {
    if (activePointer === null) hover = null;
  }

  // The browser took the gesture away (touch scroll, pen leaving range, focus
  // loss): drop the drag without committing or cancelling the session, so the
  // overlay stays usable and nothing half-drawn is left on screen.
  function abortSelection(event: PointerEvent) {
    if (activePointer !== event.pointerId) return;
    clearSelection();
  }

  function clearSelection() {
    const pointer = activePointer;
    activePointer = null;
    start = null;
    current = null;
    if (pointer !== null && surface.hasPointerCapture?.(pointer))
      surface.releasePointerCapture(pointer);
  }

  function endSelection(event: PointerEvent) {
    if (activePointer !== event.pointerId) return;
    if (session.locked) {
      abortSelection(event);
      return;
    }
    current = pointFromEvent(event);
    activePointer = null;
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);

    if (!selection || selection.width < 8 || selection.height < 8) {
      void session.cancel();
      return;
    }
    void session.confirm(selection);
  }
</script>

<svelte:head>
  <title>ScreenPick Region</title>
</svelte:head>

<main
  bind:this={surface}
  class:pending={session.locked}
  onpointerdown={beginSelection}
  onpointermove={updateSelection}
  onpointerup={endSelection}
  onpointercancel={abortSelection}
  onpointerleave={leaveOverlay}
>
  {#if selection && selection.width > 0 && selection.height > 0}
    <div
      class="selection"
      style={`left: ${selection.x}px; top: ${selection.y}px; width: ${selection.width}px; height: ${selection.height}px;`}
    >
      <span>
        {Math.round(selection.width * window.devicePixelRatio)} × {Math.round(
          selection.height * window.devicePixelRatio,
        )}
      </span>
    </div>
  {/if}
  {#if hover && !session.locked}
    <RegionLoupe pointer={hover} />
  {/if}
</main>

<style>
  :global(*) {
    box-sizing: border-box;
  }

  :global(html),
  :global(body) {
    width: 100%;
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: transparent;
  }

  main {
    position: fixed;
    inset: 0;
    cursor: crosshair;
    background: var(--overlay-region-shade);
    user-select: none;
  }

  main.pending {
    cursor: wait;
  }

  .selection {
    position: absolute;
    border: 2px solid var(--overlay-accent);
    background: var(--overlay-accent-wash);
    box-shadow:
      0 0 0 1px var(--overlay-halo),
      0 0 0 9999px var(--overlay-region-outside);
  }

  .selection span {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    min-width: max-content;
    padding: 5px 7px;
    color: var(--overlay-on-accent);
    background: var(--overlay-accent);
    border-radius: 6px;
    font:
      12px/1.2 system-ui,
      sans-serif;
  }
</style>
