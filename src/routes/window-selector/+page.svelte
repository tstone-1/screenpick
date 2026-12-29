<script lang="ts">
  import "#lib/overlay.css";
  import { commands } from "#lib/bindings.ts";
  import { usePickerSession } from "#lib/pickerSession.svelte.ts";
  import {
    finishWindowPointSelection,
    windowRectAtPoint,
    type StrictWindowBounds,
  } from "#lib/windowPickerCommands.ts";

  let highlight = $state<StrictWindowBounds | null>(null);

  const session = usePickerSession({
    onConfirm: (x: number, y: number) => {
      highlight = null;
      return finishWindowPointSelection(x, y);
    },
    // The highlight is only hidden while a cancel runs, so that it is back at
    // once if the cancel fails.
    onCancel: () => commands.cancelWindowSelection(),
  });

  // Latest pointer position and a single-flight guard so rapid pointermove
  // events don't flood the backend (each query enumerates all windows). When a
  // query returns and the pointer has moved since, we issue one trailing query
  // so the highlight keeps up without overlapping requests.
  let pointerX = 0;
  let pointerY = 0;
  let queryInFlight = false;
  let queriedX = Number.NaN;
  let queriedY = Number.NaN;
  let rafScheduled = false;

  async function refreshHighlight() {
    if (session.locked || queryInFlight) return;
    if (pointerX === queriedX && pointerY === queriedY) return;

    queryInFlight = true;
    const x = pointerX;
    const y = pointerY;
    queriedX = x;
    queriedY = y;
    try {
      const result = await windowRectAtPoint(x, y);
      if (result.status === "ok" && !session.locked) {
        highlight = result.data;
      }
    } catch {
      // Transient enumeration errors shouldn't break selection; keep last box.
    } finally {
      queryInFlight = false;
      if (!session.locked && (pointerX !== x || pointerY !== y)) void refreshHighlight();
    }
  }

  function handlePointerMove(event: PointerEvent) {
    pointerX = event.clientX;
    pointerY = event.clientY;
    // Coalesce bursts of pointermove into at most one query per animation frame.
    // The trailing query in refreshHighlight still guarantees the final resting
    // position is queried, so this throttles without dropping the last move.
    if (rafScheduled) return;
    rafScheduled = true;
    requestAnimationFrame(() => {
      rafScheduled = false;
      void refreshHighlight();
    });
  }

  function selectWindow(event: PointerEvent) {
    if (event.button !== 0) return;
    void session.confirm(event.clientX, event.clientY);
  }
</script>

<svelte:head>
  <title>ScreenPick Window</title>
</svelte:head>

<main class:pending={session.locked} onpointerdown={selectWindow} onpointermove={handlePointerMove}>
  {#if highlight && !session.locked}
    <div
      class="highlight"
      style="left: {highlight.x}px; top: {highlight.y}px; width: {highlight.width}px; height: {highlight.height}px;"
    ></div>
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
    background: var(--overlay-window-shade);
    user-select: none;
  }

  main.pending {
    cursor: wait;
  }

  .highlight {
    position: fixed;
    border: 3px solid var(--overlay-target);
    box-shadow:
      inset 0 0 0 2px var(--overlay-halo),
      0 0 0 1px var(--overlay-target-edge);
    pointer-events: none;
  }
</style>
