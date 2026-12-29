<script lang="ts">
  import { onMount } from "svelte";

  import { commands } from "#lib/bindings.ts";
  import type { Point } from "#lib/loupe.ts";
  import RegionLoupe from "../../lib/RegionLoupe.svelte";

  let start = $state<Point | null>(null);
  let current = $state<Point | null>(null);
  // Also without a drag: the loupe helps to find the first corner.
  let hover = $state.raw<Point | null>(null);
  let surface: HTMLElement;
  let activePointer: number | null = null;
  // Two flags, as in the other three overlays: a confirm in flight and a
  // cancel in flight each block the other, and each is released again only if
  // its own command fails.
  let selectionPending = $state(false);
  let selectionCancelling = $state(false);
  let locked = $derived(selectionPending || selectionCancelling);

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
    if (locked || activePointer !== null || event.button !== 0) return;
    const point = pointFromEvent(event);
    hover = point;
    start = point;
    current = point;
    activePointer = event.pointerId;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function updateSelection(event: PointerEvent) {
    if (locked || (activePointer !== null && activePointer !== event.pointerId)) return;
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

  async function endSelection(event: PointerEvent) {
    if (activePointer !== event.pointerId) return;
    if (locked) {
      abortSelection(event);
      return;
    }
    current = pointFromEvent(event);
    activePointer = null;
    (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);

    if (!selection || selection.width < 8 || selection.height < 8) {
      await cancelSelection();
      return;
    }

    selectionPending = true;
    // On success Rust ends the session and closes this overlay, so the flag
    // stays up. It is released when the command reports an error and when the
    // IPC call itself throws: in both cases the overlay may still be on
    // screen, and it would otherwise be wedged with no way to select or cancel.
    try {
      const result = await commands.finishRegionSelection({
        ...selection,
        scaleFactor: window.devicePixelRatio,
      });
      if (result.status === "error") selectionPending = false;
    } catch {
      selectionPending = false;
    }
  }

  async function cancelSelection() {
    if (locked) return;
    clearSelection();
    selectionCancelling = true;
    try {
      const result = await commands.cancelRegionSelection();
      if (result.status === "error") selectionCancelling = false;
    } catch {
      selectionCancelling = false;
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      void cancelSelection();
    }
  }

  onMount(() => {
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  });
</script>

<svelte:head>
  <title>ScreenPick Region</title>
</svelte:head>

<main
  bind:this={surface}
  class:pending={locked}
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
  {#if hover && !locked}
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
    background: rgba(10, 16, 22, 0.24);
    user-select: none;
  }

  main.pending {
    cursor: wait;
  }

  .selection {
    position: absolute;
    border: 2px solid #1c7c6d;
    background: rgba(28, 124, 109, 0.12);
    box-shadow:
      0 0 0 1px rgba(255, 255, 255, 0.92),
      0 0 0 9999px rgba(10, 16, 22, 0.34);
  }

  .selection span {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    min-width: max-content;
    padding: 5px 7px;
    color: #ffffff;
    background: #1c7c6d;
    border-radius: 6px;
    font:
      12px/1.2 system-ui,
      sans-serif;
  }
</style>
