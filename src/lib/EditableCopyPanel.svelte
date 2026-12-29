<script lang="ts">
  import { FilePenLine } from "@lucide/svelte";

  import { editor } from "#lib/editor.svelte.ts";
  import { statusLine } from "#lib/statusLine.svelte.ts";

  let pending = $state(false);

  async function save() {
    if (pending) return;
    pending = true;
    try {
      const message = await editor.saveEditableCopy();
      if (message) statusLine.set(message);
    } finally {
      pending = false;
    }
  }
</script>

<!-- The sentence stays in view instead of a question at every save: such a
     question is clicked away from the second time on. -->
<div class="editable-copy">
  <button
    type="button"
    disabled={pending}
    aria-describedby="editable-copy-warning"
    onclick={() => void save()}
  >
    <FilePenLine size={16} /> Save editable copy
  </button>
  <p id="editable-copy-warning">
    Holds the original image, also what you blurred, pixelated or erased. To share a picture, use
    Export.
  </p>
</div>

<style>
  .editable-copy {
    display: grid;
    gap: 8px;
    padding: 10px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 32px;
    color: var(--text);
    font: inherit;
    font-size: 12px;
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 6px;
    cursor: pointer;
  }

  button :global(svg) {
    flex-shrink: 0;
  }

  p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 16px;
  }
</style>
