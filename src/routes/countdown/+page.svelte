<script lang="ts">
  // The badge of a delayed capture. Rust owns the countdown and takes the
  // picture (screen_picker.rs); this page only shows the seconds and offers the
  // cancel. The window never has the focus, so there is no key to listen for.
  import { onMount } from "svelte";

  import "#lib/overlay.css";
  import { commands } from "#lib/bindings.ts";

  const requested = Number(new URLSearchParams(location.search).get("seconds"));
  let remaining = $state(requested);
  let cancelling = $state(false);

  async function cancel() {
    if (cancelling) return;
    cancelling = true;
    try {
      const result = await commands.cancelDelayedCapture();
      if (result.status === "error") cancelling = false;
    } catch {
      cancelling = false;
    }
  }

  onMount(() => {
    const end = Date.now() + requested * 1000;
    // From the clock, not by counting ticks: a timer may come late.
    const timer = setInterval(() => {
      remaining = Math.max(1, Math.ceil((end - Date.now()) / 1000));
    }, 100);
    return () => clearInterval(timer);
  });
</script>

<svelte:head>
  <title>ScreenPick Countdown</title>
</svelte:head>

<button
  type="button"
  aria-label={`Cancel the capture in ${remaining} seconds`}
  disabled={cancelling}
  onclick={() => void cancel()}
>
  <strong>{remaining}</strong>
  <span>Click to cancel</span>
</button>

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

  button {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    color: var(--overlay-on-accent);
    font-family: system-ui, sans-serif;
    font-size: 13px;
    cursor: pointer;
    background: var(--overlay-accent);
    border: 2px solid var(--overlay-on-accent);
    border-radius: 14px;
    user-select: none;
  }

  strong {
    min-width: 34px;
    font-size: 30px;
    font-variant-numeric: tabular-nums;
    line-height: 1;
    text-align: right;
  }
</style>
