<script lang="ts">
  import {
    FlipHorizontal2,
    FlipVertical2,
    RotateCcwSquare,
    RotateCwSquare,
    Scaling,
  } from "@lucide/svelte";

  import { editor } from "#lib/editor.svelte.ts";
  import { resizeProblem, type ImageTransform } from "#lib/imageTransform.ts";
  import { statusLine } from "#lib/statusLine.svelte.ts";

  // The names of the two flip icons mean the mirror line, not the direction.
  const turns = [
    { kind: "rotate-left", label: "Rotate left", icon: RotateCcwSquare },
    { kind: "rotate-right", label: "Rotate right", icon: RotateCwSquare },
    { kind: "flip-horizontal", label: "Flip horizontally", icon: FlipVertical2 },
    { kind: "flip-vertical", label: "Flip vertically", icon: FlipHorizontal2 },
  ] as const;

  let resizeOpen = $state(false);
  let locked = $state(true);
  // Null is an empty or unreadable field.
  let width = $state<number | null>(null);
  let height = $state<number | null>(null);

  const imageWidth = $derived(editor.document?.capture.width ?? null);
  const imageHeight = $derived(editor.document?.capture.height ?? null);
  const path = $derived(editor.document?.capture.path);
  const problem = $derived(resizeProblem({ width: width ?? NaN, height: height ?? NaN }));
  const unchanged = $derived(width === imageWidth && height === imageHeight);

  // The fields start from the size of the image on the stage, also after an
  // undo or when another capture is opened.
  $effect(() => {
    void path;
    width = imageWidth;
    height = imageHeight;
  });

  function followWidth() {
    const kept = editor.imageProportions;
    if (!locked || !kept || !width) return;
    height = Math.max(1, Math.round((width * kept.height) / kept.width));
  }

  function followHeight() {
    const kept = editor.imageProportions;
    if (!locked || !kept || !height) return;
    width = Math.max(1, Math.round((height * kept.width) / kept.height));
  }

  async function apply(transform: ImageTransform) {
    const message = await editor.transformImage(transform);
    if (message) statusLine.set(message);
  }

  function applyResize(event: SubmitEvent) {
    event.preventDefault();
    if (width === null || height === null || problem || unchanged) return;
    void apply({ kind: "resize", width, height });
  }
</script>

<div class="transform-panel">
  <div class="buttons" role="group" aria-label="Rotate, flip and resize the image">
    {#each turns as { kind, label, icon: Icon } (kind)}
      <button
        type="button"
        title={label}
        aria-label={label}
        disabled={editor.rebasePending}
        onclick={() => void apply({ kind })}
      >
        <Icon size={16} />
      </button>
    {/each}
    <button
      type="button"
      class:active={resizeOpen}
      title="Resize"
      aria-label="Resize"
      aria-expanded={resizeOpen}
      onclick={() => (resizeOpen = !resizeOpen)}
    >
      <Scaling size={16} />
    </button>
  </div>

  {#if resizeOpen}
    <!-- novalidate: the message below names the limits, and Apply stays off. -->
    <form novalidate onsubmit={applyResize}>
      <label>
        <span>Width</span>
        <input type="number" min="1" step="1" bind:value={width} oninput={followWidth} />
      </label>
      <label>
        <span>Height</span>
        <input type="number" min="1" step="1" bind:value={height} oninput={followHeight} />
      </label>
      <label>
        <span>Keep proportions</span>
        <input type="checkbox" bind:checked={locked} onchange={followWidth} />
      </label>
      {#if problem}
        <p role="alert">{problem}</p>
      {/if}
      <button
        type="submit"
        class="apply"
        disabled={problem !== null || unchanged || editor.rebasePending}
      >
        {editor.transformPending ? "Applying..." : "Apply size"}
      </button>
    </form>
  {/if}
</div>

<style>
  .transform-panel,
  form {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }

  .transform-panel {
    padding: 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .buttons {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 6px;
  }

  button {
    display: grid;
    place-items: center;
    min-height: 32px;
    padding: 0;
    font: inherit;
    font-size: 12px;
    color: var(--text-secondary);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
    cursor: pointer;
  }

  .buttons button:hover:not(:disabled) {
    color: var(--accent-text);
    background: var(--control-hover);
    border-color: var(--accent-line);
  }

  .buttons button.active,
  .apply:not(:disabled) {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  button:disabled {
    cursor: not-allowed;
    opacity: 0.62;
  }

  label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    color: var(--text-muted);
  }

  input[type="number"] {
    width: 86px;
    padding: 5px 7px;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--border-field);
    border-radius: 6px;
    font-size: 12px;
  }

  input[type="checkbox"] {
    width: 16px;
    height: 16px;
    margin: 0;
    accent-color: var(--accent-line);
  }

  p {
    margin: 0;
    color: var(--danger-text);
    font-size: 12px;
    line-height: 1.4;
  }
</style>
