<script lang="ts">
  import { onMount } from "svelte";
  import { LoaderCircle, Monitor, RefreshCcw, X } from "@lucide/svelte";

  import "#lib/theme.css";
  import { commands, type CapturableMonitor } from "#lib/bindings.ts";
  import { usePickerSession } from "#lib/pickerSession.svelte.ts";
  import { listenForScreenTargetChanged } from "#lib/screenSelectionEvents.ts";

  let screens = $state<CapturableMonitor[]>([]);
  let status = $state("Loading displays");
  let chosenId = $state<number | null>(null);
  let targetedDisplayId = $state<number | null>(null);

  const session = usePickerSession({
    onConfirm: (screenId: number) => {
      chosenId = screenId;
      targetedDisplayId = null;
      return commands.finishScreenSelection(screenId);
    },
    onCancel: () => {
      targetedDisplayId = null;
      return commands.cancelScreenSelection();
    },
  });
  let pendingId = $derived(session.confirming ? chosenId : null);

  async function loadScreens() {
    status = "Loading displays";
    try {
      const result = await commands.listScreensForSelection();
      if (result.status === "error") {
        status = result.error || "Unable to list displays";
        return;
      }
      screens = result.data;
      status =
        screens.length === 0
          ? "No displays found"
          : `${screens.length} ${screens.length === 1 ? "display" : "displays"}`;
    } catch (error) {
      status = error instanceof Error ? error.message : "Unable to list displays";
    }
  }

  function displayName(screen: CapturableMonitor): string {
    return screen.friendlyName || screen.name || `Display ${screen.id}`;
  }

  onMount(() => {
    void loadScreens();
    const unlistenTargetChanged = listenForScreenTargetChanged(({ monitorId, hovered }) => {
      if (hovered) {
        targetedDisplayId = monitorId;
      } else if (targetedDisplayId === monitorId) {
        targetedDisplayId = null;
      }
    });

    return () => {
      void unlistenTargetChanged.then((unlisten) => unlisten());
    };
  });
</script>

<svelte:head>
  <title>ScreenPick Display</title>
</svelte:head>

<main>
  <header>
    <div>
      <h1>Screen Capture</h1>
      <span>{status}</span>
    </div>
    <div class="header-actions">
      <button type="button" title="Refresh" aria-label="Refresh" onclick={() => void loadScreens()}>
        <RefreshCcw size={17} />
      </button>
      <button
        type="button"
        title="Cancel"
        aria-label="Cancel"
        onclick={() => void session.cancel()}
      >
        <X size={18} />
      </button>
    </div>
  </header>

  <section aria-label="Displays">
    {#each screens as screen (screen.id)}
      <button
        type="button"
        class:primary={screen.primary}
        class:targeted={targetedDisplayId === screen.id}
        class:pending={pendingId === screen.id}
        disabled={session.locked}
        onclick={() => void session.confirm(screen.id)}
      >
        <span class="screen-icon">
          {#if pendingId === screen.id}
            <span class="icon-loading"><LoaderCircle size={22} /></span>
          {:else}
            <Monitor size={22} />
          {/if}
        </span>
        <span class="screen-text">
          <strong>{displayName(screen)}</strong>
          <small>
            {screen.width} × {screen.height} • {(screen.scaleFactor ?? 1).toFixed(2)}x scale
          </small>
          <small>Origin {screen.x}, {screen.y}</small>
        </span>
        {#if screen.primary}
          <span class="badge">Primary</span>
        {/if}
      </button>
    {:else}
      <div class="empty">No displays available</div>
    {/each}
  </section>
</main>

<style>
  :global(*) {
    box-sizing: border-box;
  }

  :global(body) {
    margin: 0;
    color: var(--text-control);
    background: var(--window-picker);
    font-family:
      Inter,
      ui-sans-serif,
      system-ui,
      -apple-system,
      BlinkMacSystemFont,
      "Segoe UI",
      sans-serif;
  }

  main {
    display: grid;
    grid-template-rows: auto 1fr;
    gap: 12px;
    min-height: 100vh;
    padding: 16px;
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  h1 {
    margin: 0;
    font-size: 18px;
    line-height: 24px;
  }

  header span,
  small {
    color: var(--text-muted);
    font-size: 12px;
  }

  .header-actions {
    display: flex;
    gap: 8px;
  }

  .header-actions button {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    color: var(--text-picker-action);
    background: var(--surface);
    border: 1px solid var(--border-panel);
    border-radius: 8px;
  }

  section {
    display: grid;
    align-content: start;
    gap: 8px;
    min-height: 0;
    overflow: auto;
  }

  section > button {
    display: grid;
    grid-template-columns: 44px 1fr auto;
    align-items: center;
    gap: 11px;
    width: 100%;
    min-height: 78px;
    padding: 10px;
    color: var(--text-control);
    background: var(--surface);
    border: 1px solid var(--border-control);
    border-radius: 8px;
    text-align: left;
  }

  section > button:hover:not(:disabled),
  section > button.primary {
    border-color: var(--accent-line);
  }

  section > button.targeted {
    border-color: var(--target);
    box-shadow:
      inset 0 0 0 1px var(--target-inner),
      0 0 0 1px var(--target-outer);
  }

  section > button.pending,
  section > button.pending:hover:not(:disabled) {
    border-color: var(--pending);
    box-shadow:
      inset 0 0 0 1px var(--pending-inner),
      0 0 0 1px var(--pending-outer);
    background: linear-gradient(
      -45deg,
      var(--surface) 0%,
      var(--pending-shimmer) 50%,
      var(--surface) 100%
    );
    background-size: 200% 200%;
    animation: pending-shimmer 1.6s ease-in-out infinite;
  }

  @keyframes pending-shimmer {
    0% {
      background-position: 0% 50%;
    }
    50% {
      background-position: 100% 50%;
    }
    100% {
      background-position: 0% 50%;
    }
  }

  section > button:disabled {
    cursor: wait;
    opacity: 0.68;
  }

  /* The pending button is always disabled too; this needs the :disabled
     specificity to beat the dimming rule above. */
  section > button.pending:disabled {
    opacity: 1;
  }

  .screen-icon {
    display: grid;
    place-items: center;
    width: 44px;
    height: 36px;
    color: var(--on-accent);
    background: var(--accent);
    border-radius: 8px;
  }

  .icon-loading {
    display: grid;
    place-items: center;
    animation: spin 1s linear infinite;
  }

  @media (prefers-reduced-motion: reduce) {
    section > button.pending,
    section > button.pending:hover:not(:disabled),
    .icon-loading {
      animation: none;
    }
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .screen-text {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  strong,
  small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    padding: 4px 6px;
    color: var(--accent-text);
    background: var(--badge);
    border-radius: 6px;
    font-size: 11px;
    font-weight: 700;
  }

  .empty {
    display: grid;
    place-items: center;
    min-height: 110px;
    color: var(--text-muted);
    background: var(--surface);
    border: 1px dashed var(--border-input);
    border-radius: 8px;
    font-size: 13px;
  }
</style>
