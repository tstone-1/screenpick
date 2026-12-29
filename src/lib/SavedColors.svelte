<script lang="ts">
  // The colors the user keeps, next to the recent ones, which come and go. They
  // are part of the settings, so every tool and the next session show them.
  import { Plus, X } from "@lucide/svelte";
  import { tick } from "svelte";

  import { settingsStore } from "#lib/captureOrchestration.svelte.ts";

  type SavedColorsProps = { current: string; onpick: (color: string) => void };

  let { current, onpick }: SavedColorsProps = $props();

  let panel: HTMLElement;
  let addButton: HTMLButtonElement;

  const saved = $derived(settingsStore.savedColors);

  // The button that had the focus is gone afterwards. The color in its place gets
  // it (the same one, when the settings could not be written), or the last one,
  // or "Save".
  async function remove(color: string) {
    const index = saved.indexOf(color);
    await settingsStore.removeSavedColor(color);
    await tick();
    const swatches = panel.querySelectorAll<HTMLButtonElement>(".swatch");
    (swatches[Math.min(index, swatches.length - 1)] ?? addButton).focus();
  }

  function onSwatchKeydown(event: KeyboardEvent, color: string) {
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    // The same keys delete the selected annotation.
    event.preventDefault();
    event.stopPropagation();
    void remove(color);
  }
</script>

<div class="saved-colors" role="group" aria-label="Saved colors" bind:this={panel}>
  <div class="heading">
    <span>Saved</span>
    <button
      class="add"
      type="button"
      title={`Save ${current} for later`}
      aria-label={`Save color ${current}`}
      bind:this={addButton}
      onclick={() => void settingsStore.saveColor(current)}
    >
      <Plus size={14} />
    </button>
  </div>
  {#if saved.length > 0}
    <div class="colors">
      {#each saved as color (color)}
        <span class="saved">
          <button
            class={["swatch", { active: current === color }]}
            type="button"
            title={color}
            aria-label={`Saved color ${color}`}
            style={`background: ${color};`}
            onclick={() => onpick(color)}
            onkeydown={(event) => onSwatchKeydown(event, color)}
          ></button>
          <button
            class="remove"
            type="button"
            title={`Remove ${color}`}
            aria-label={`Remove saved color ${color}`}
            onclick={() => void remove(color)}
          >
            <X size={10} strokeWidth={3} />
          </button>
        </span>
      {/each}
    </div>
  {/if}
</div>

<style>
  .saved-colors {
    display: grid;
    gap: 6px;
  }

  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    line-height: 1;
    color: var(--text-muted);
  }

  .add {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    color: var(--text-secondary);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 6px;
    cursor: pointer;
  }

  .add:hover {
    color: var(--accent-text);
    background: var(--control-hover);
    border-color: var(--accent-line);
  }

  .colors {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .saved {
    position: relative;
    display: flex;
  }

  .swatch {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 2px solid var(--surface);
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--border-field);
    cursor: pointer;
  }

  .swatch.active {
    box-shadow:
      0 0 0 2px var(--accent-line),
      0 0 0 5px var(--accent-tint);
  }

  .remove {
    position: absolute;
    top: -6px;
    right: -6px;
    display: grid;
    place-items: center;
    width: 16px;
    height: 16px;
    padding: 0;
    color: var(--text-muted);
    background: var(--surface);
    border: 1px solid var(--border-field);
    border-radius: 50%;
    cursor: pointer;
    opacity: 0;
  }

  .saved:hover .remove,
  .saved:focus-within .remove {
    opacity: 1;
  }

  .remove:hover,
  .remove:focus-visible {
    color: var(--danger-text);
    background: var(--danger-tint);
    border-color: var(--danger-text);
  }
</style>
