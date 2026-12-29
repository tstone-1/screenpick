<script lang="ts">
  import "#lib/overlay.css";
  import { commands } from "#lib/bindings.ts";
  import { usePickerSession } from "#lib/pickerSession.svelte.ts";
  import { emitScreenTargetChanged } from "#lib/screenSelectionEvents.ts";

  // Parse explicitly: Number("") and Number(null) are both 0 (a valid finite
  // number), which would mask a missing/garbled param as monitor 0. Require an
  // all-digits string so an absent param yields NaN and the Number.isFinite
  // guards below correctly reject it.
  const monitorIdParam = new URLSearchParams(location.search).get("monitorId");
  const monitorId =
    monitorIdParam !== null && /^\d+$/.test(monitorIdParam) ? Number(monitorIdParam) : NaN;

  let hovered = $state(false);

  const session = usePickerSession({
    onConfirm: () => {
      void emitScreenTargetChanged({ monitorId, hovered: false });
      return commands.finishScreenSelection(monitorId);
    },
    onCancel: () => commands.cancelScreenSelection(),
  });

  // Still reported while a cancel runs: if it fails, the overlay stays up and
  // the picker row must match the pointer.
  function setHovered(nextHovered: boolean) {
    hovered = nextHovered;
    if (Number.isFinite(monitorId) && !session.confirming) {
      void emitScreenTargetChanged({ monitorId, hovered: nextHovered });
    }
  }

  function selectScreen() {
    if (Number.isFinite(monitorId)) void session.confirm();
  }
</script>

<svelte:head>
  <title>ScreenPick Display Overlay</title>
</svelte:head>

<main aria-label="Screen capture overlay">
  <button
    type="button"
    class:hovered={hovered && !session.confirming}
    aria-label="Capture this display"
    disabled={session.locked}
    onpointerenter={() => setHovered(true)}
    onpointerleave={() => setHovered(false)}
    onclick={selectScreen}
  ></button>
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
    background: transparent;
  }

  button {
    position: fixed;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    cursor: crosshair;
    appearance: none;
    outline: none;
    background: transparent;
    border: 4px solid transparent;
    user-select: none;
  }

  button.hovered {
    border-color: var(--overlay-target);
    box-shadow:
      inset 0 0 0 2px var(--overlay-halo),
      0 0 0 1px var(--overlay-target-edge);
  }

  button:disabled {
    cursor: wait;
  }
</style>
