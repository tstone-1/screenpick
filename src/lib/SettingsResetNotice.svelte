<script lang="ts">
  import { onMount } from "svelte";
  import { commands } from "./bindings";
  import { logError } from "./diagnosticsLog";

  let message = $state<string | null>(null);
  onMount(() => {
    void commands
      .settingsResetNotice()
      .then((notice) => {
        message = notice;
      })
      .catch((error: unknown) => logError("Could not check for recovered settings", error));
  });
</script>

{#if message}
  <div role="status">
    <strong>Settings reset</strong>
    <p>{message}</p>
    <button type="button" onclick={() => (message = null)}>Dismiss</button>
  </div>
{/if}

<style>
  div {
    padding: 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  p {
    margin: 6px 0;
  }
  button {
    font: inherit;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 4px 8px;
    cursor: pointer;
  }
</style>
