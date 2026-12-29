<script lang="ts">
  // Reusable color control shared by every color-bearing tool (pen, arrow,
  // shape, text, highlight). Combines the curated presets with a full custom
  // picker (native OS color wheel + hex entry) and a recents row, so users are
  // no longer limited to the five presets. Defaults to the global `penColor`;
  // call sites can pass a value/change target for selected annotations.
  import { normalizeHexColor } from "#lib/annotations.ts";
  import { editor, PEN_COLORS } from "#lib/editor.svelte.ts";
  import SavedColors from "./SavedColors.svelte";

  type ColorPickerProps = {
    label: string;
    value?: string;
    onchange?: (color: string, commitHistory?: boolean) => void;
    ongesturestart?: () => void;
    ongestureend?: () => void;
  };

  let { label, value, onchange, ongesturestart, ongestureend }: ColorPickerProps = $props();

  let hexDraft = $state("");
  const currentColor = $derived(value ?? editor.penColor);
  const hexInvalid = $derived(hexDraft.trim().length > 0 && normalizeHexColor(hexDraft) === null);

  function applyColor(color: string, commitHistory = true): boolean {
    const normalized = normalizeHexColor(color);
    if (!normalized) return false;
    if (onchange) {
      onchange(normalized, commitHistory);
      return true;
    }
    return editor.chooseColor(normalized);
  }

  function applyHex() {
    if (applyColor(hexDraft)) hexDraft = "";
  }

  function onHexKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      applyHex();
    }
  }
</script>

<div class="color-picker">
  <div class="swatches" aria-label={label}>
    {#each PEN_COLORS as color (color)}
      <button
        class:active={currentColor === color}
        type="button"
        aria-label={`${label} ${color}`}
        style={`background: ${color};`}
        onclick={() => applyColor(color)}
      ></button>
    {/each}
    <label class="custom-swatch" title="Custom color">
      <span class="sr-only">Custom color</span>
      <input
        type="color"
        value={currentColor}
        aria-label={`${label} custom color`}
        oninput={(event) => {
          // The gesture starts at the first chosen colour. Opening the native
          // picker and closing it again is not a change.
          ongesturestart?.();
          applyColor(event.currentTarget.value, onchange ? false : true);
        }}
        onchange={() => ongestureend?.()}
        onblur={() => ongestureend?.()}
      />
    </label>
  </div>

  <SavedColors current={currentColor} onpick={applyColor} />

  {#if editor.recentColors.length > 0}
    <span class="caption" aria-hidden="true">Recent</span>
    <div class="swatches recent" aria-label="Recent colors">
      {#each editor.recentColors as color (color)}
        <button
          class:active={currentColor === color}
          type="button"
          aria-label={`Recent color ${color}`}
          style={`background: ${color};`}
          onclick={() => applyColor(color)}
        ></button>
      {/each}
    </div>
  {/if}

  <div class="hex-row">
    <span class="hex-preview" style={`background: ${currentColor};`}></span>
    <input
      class="hex-input"
      class:invalid={hexInvalid}
      type="text"
      inputmode="text"
      spellcheck="false"
      autocomplete="off"
      maxlength="7"
      placeholder={currentColor}
      bind:value={hexDraft}
      onkeydown={onHexKeydown}
      onblur={applyHex}
      aria-invalid={hexInvalid}
      aria-label="Custom hex color"
    />
  </div>
</div>

<style>
  .color-picker {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .caption {
    font-size: 11px;
    line-height: 1;
    color: var(--text-muted);
  }

  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .swatches button {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 2px solid var(--surface);
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--border-field);
    cursor: pointer;
  }

  .swatches button.active {
    box-shadow:
      0 0 0 2px var(--accent-line),
      0 0 0 5px var(--accent-tint);
  }

  .custom-swatch:focus-within {
    box-shadow:
      0 0 0 2px var(--accent-line),
      0 0 0 5px var(--accent-tint);
  }

  /* The custom-color entry point: a rainbow ring that opens the OS color wheel.
     The native input sits transparently on top so the ring shows through. */
  .custom-swatch {
    position: relative;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 2px solid var(--surface);
    box-shadow: 0 0 0 1px var(--border-field);
    background: conic-gradient(red, #ff8a00, #f0b429, lime, aqua, blue, magenta, red);
    cursor: pointer;
    overflow: hidden;
  }

  .custom-swatch input[type="color"] {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: none;
    background: transparent;
    opacity: 0;
    cursor: pointer;
  }

  .hex-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .hex-preview {
    width: 22px;
    height: 22px;
    flex: none;
    border: 1px solid var(--border-field);
    border-radius: 6px;
  }

  .hex-input {
    flex: 1;
    min-width: 0;
    min-height: 30px;
    padding: 0 8px;
    color: var(--text);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    background: var(--control);
    border: 1px solid var(--border-field);
    border-radius: 8px;
  }

  .hex-input::placeholder {
    color: var(--text-muted);
  }

  .hex-input.invalid {
    border-color: var(--danger-text);
    box-shadow: 0 0 0 2px var(--danger-edge);
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
