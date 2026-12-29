<script lang="ts">
  import {
    ArrowLeftRight,
    BringToFront,
    Image,
    MoveDown,
    MoveUp,
    SendToBack,
    SlidersHorizontal,
    Trash2,
  } from "@lucide/svelte";

  import ColorPicker from "./ColorPicker.svelte";
  import ImageTransformPanel from "./ImageTransformPanel.svelte";
  import SavedColors from "./SavedColors.svelte";
  import { CROP_PRESETS } from "#lib/cropPresets.ts";
  import {
    editor,
    BLUR_RADIUS_MAX,
    BLUR_RADIUS_MIN,
    ERASE_AREA_WIDTH_MAX,
    ERASE_AREA_WIDTH_MIN,
    ERASER_RADIUS_MAX,
    ERASER_RADIUS_MIN,
    HIGHLIGHT_OPACITY_MAX,
    HIGHLIGHT_OPACITY_MIN,
    HIGHLIGHT_OPACITY_STEP,
    PEN_WIDTH_MAX,
    PEN_WIDTH_MIN,
    PIXELATE_BLOCK_MAX,
    PIXELATE_BLOCK_MIN,
    SHAPE_FILL_OPACITY_MAX,
    SHAPE_FILL_OPACITY_MIN,
    SHAPE_FILL_OPACITY_STEP,
    SHAPE_KINDS,
    SHAPE_LABELS,
    STEP_RADIUS_MAX,
    STEP_RADIUS_MIN,
    TEXT_BACKGROUND_OPACITY_MAX,
    TEXT_BACKGROUND_OPACITY_MIN,
    TEXT_BACKGROUND_OPACITY_STEP,
    TEXT_FONT_SIZE_MAX,
    TEXT_FONT_SIZE_MIN,
  } from "#lib/editor.svelte.ts";
  import { STEP_NUMBER_MAX } from "#lib/annotations.ts";
  import { statusLine } from "#lib/statusLine.svelte.ts";

  // Stated as the exceptions rather than as a list of the eleven tools that do
  // have a panel: a tool added to the `Tool` union without a matching case used
  // to silently render no properties panel at all, so the default is now "has a
  // panel" and only "hand" (nothing to configure) and an empty "select" opt out.
  const hasToolPanel = $derived(
    editor.activeTool !== "hand" &&
      (editor.activeTool !== "select" || editor.selectedAnnotation !== null),
  );

  // Applied while typing, as the sliders do. Waiting for `change` would give the
  // number to the wrong marker: a press on another one selects it before this
  // field loses the focus.
  function editStepNumber(event: Event & { currentTarget: HTMLInputElement }) {
    const number = event.currentTarget.valueAsNumber;
    if (!Number.isInteger(number) || number < 1 || number > STEP_NUMBER_MAX) return;
    editor.beginSelectionEdit();
    editor.updateSelectedAnnotation({ number }, { commitHistory: false });
  }

  // An empty or refused entry gives way to the number that is in effect.
  function endStepNumberEdit(event: Event & { currentTarget: HTMLInputElement }) {
    editor.endSelectionEdit();
    if (editor.selectedAnnotation?.kind !== "step") return;
    event.currentTarget.value = String(editor.selectedAnnotation.number);
  }

  // A resized image leaves annotations with sizes such as 12.8.
  const pixels = (value: number) => `${Math.round(value * 10) / 10}px`;

  const PRESET_TEXTS = {
    free: { label: "Free", title: "Any proportions" },
    "1:1": { label: "1:1", title: "Square" },
    "4:3": { label: "4:3", title: "Keep 4:3" },
    "16:9": { label: "16:9", title: "Keep 16:9" },
    screen: { label: "Screen", title: "Proportions of the screen this window is on" },
  };

  async function handleApplyCrop() {
    const message = await editor.applyCrop();
    if (message) statusLine.set(message);
  }

  async function handleApplyCut() {
    const message = await editor.applyCut();
    if (message) statusLine.set(message);
  }

  async function handleCopyColor() {
    const message = await editor.copyCurrentColor();
    if (message) statusLine.set(message);
  }
</script>

{#snippet colorRow(label: string, color: string)}
  <ColorPicker
    {label}
    value={color}
    onchange={(nextColor, commitHistory) =>
      editor.updateSelectedAnnotation({ color: nextColor }, { commitHistory })}
    ongesturestart={() => editor.beginSelectionEdit()}
    ongestureend={() => editor.endSelectionEdit()}
  />
{/snippet}

{#snippet rangeRow(
  labelText: string,
  value: number,
  suffix: string,
  min: number,
  max: number,
  step: number,
  update: (value: number) => void,
)}
  <label>
    <span>{labelText}</span>
    <input
      type="range"
      {min}
      {max}
      {step}
      {value}
      oninput={(event) => {
        // The undo step is recorded at the first change, not at pointerdown:
        // pressing the slider without moving it changes nothing to undo.
        editor.beginSelectionEdit();
        update(event.currentTarget.valueAsNumber);
      }}
      onchange={() => editor.endSelectionEdit()}
      onblur={() => editor.endSelectionEdit()}
    />
    <small>{suffix}</small>
  </label>
{/snippet}

<div class="section-heading">
  <h2>Properties</h2>
  <SlidersHorizontal size={17} />
</div>

{#if editor.document}
  <div class="image-meta">
    <div>
      <span>Image</span>
      <strong>{editor.document.capture.width} × {editor.document.capture.height}</strong>
    </div>
    <div>
      <span>Zoom</span>
      <strong>{Math.round(editor.document.zoom * 100)}%</strong>
    </div>
    <div>
      <span>Fit</span>
      <strong>{Math.round(editor.document.fitZoom * 100)}%</strong>
    </div>
  </div>

  <ImageTransformPanel />

  {#if editor.activeTool === "crop"}
    <div class="crop-panel">
      <div>
        <span>Crop</span>
        <strong>
          {editor.cropRect
            ? `${Math.round(editor.cropRect.width)} × ${Math.round(editor.cropRect.height)}`
            : "Drag on image"}
        </strong>
      </div>
      <div class="shape-options crop-presets" role="group" aria-label="Aspect ratio">
        {#each CROP_PRESETS as preset (preset)}
          <button
            class={{ active: editor.cropPreset === preset }}
            type="button"
            title={PRESET_TEXTS[preset].title}
            aria-pressed={editor.cropPreset === preset}
            disabled={editor.rebasePending}
            onclick={() => editor.setCropPreset(preset)}
          >
            {PRESET_TEXTS[preset].label}
          </button>
        {/each}
      </div>
      <div class="crop-actions">
        <button
          type="button"
          disabled={!editor.cropRect || editor.rebasePending}
          onclick={handleApplyCrop}
        >
          {editor.cropPending ? "Applying..." : "Apply"}
        </button>
        <button
          type="button"
          disabled={!editor.cropRect && !editor.cropDraft}
          onclick={() => editor.cancelCrop()}
        >
          Cancel
        </button>
      </div>
    </div>
  {/if}

  {#if editor.activeTool === "region"}
    <div class="crop-panel">
      <div>
        <span>Rectangular selection</span>
        <strong>
          {editor.regionRect
            ? `${editor.regionRect.width} × ${editor.regionRect.height}`
            : "Drag on image"}
        </strong>
      </div>
      <p>Copy or cut a section, paste it, then drag it into place. Cut leaves white behind.</p>
      <div class="crop-actions">
        <button
          type="button"
          disabled={!editor.regionRect || editor.clipboardBusy}
          onclick={async () =>
            statusLine.set((await editor.copyRegion()) ?? "Selection copied. Paste to place it.")}
        >
          Copy
        </button>
        <button
          type="button"
          disabled={!editor.regionRect || editor.clipboardBusy}
          onclick={async () =>
            statusLine.set((await editor.copyRegion(true)) ?? "Selection cut. Paste to place it.")}
        >
          Cut
        </button>
        <button
          type="button"
          disabled={!editor.regionClipboard || editor.clipboardBusy}
          onclick={() => statusLine.set(editor.pasteRegion() ?? "Pasted section. Drag it to move.")}
        >
          Paste
        </button>
        <button type="button" onclick={() => editor.cancelRegion()}>Cancel</button>
      </div>
    </div>
  {/if}

  {#if editor.activeTool === "cut"}
    <div class="crop-panel">
      <div>
        <span>Cut</span>
        <strong>
          {editor.cutBand
            ? `${Math.round(editor.cutAxis === "horizontal" ? editor.cutBand.height : editor.cutBand.width)}px`
            : "Drag on image"}
        </strong>
      </div>
      <div class="shape-options" aria-label="Cut orientation">
        <button
          class:active={editor.cutAxis === "horizontal"}
          type="button"
          aria-pressed={editor.cutAxis === "horizontal"}
          onclick={() => {
            editor.cutAxis = "horizontal";
            editor.cancelCut();
          }}
        >
          Horizontal
        </button>
        <button
          class:active={editor.cutAxis === "vertical"}
          type="button"
          aria-pressed={editor.cutAxis === "vertical"}
          onclick={() => {
            editor.cutAxis = "vertical";
            editor.cancelCut();
          }}
        >
          Vertical
        </button>
      </div>
      <div class="crop-actions">
        <button
          type="button"
          disabled={!editor.cutBand || editor.rebasePending}
          onclick={handleApplyCut}
        >
          {editor.cutPending ? "Applying..." : "Apply"}
        </button>
        <button
          type="button"
          disabled={!editor.cutBand && !editor.cutDraft}
          onclick={() => editor.cancelCut()}
        >
          Cancel
        </button>
      </div>
    </div>
  {/if}

  {#if editor.activeTool === "select" && editor.selectedAnnotation}
    <div class="selection-panel">
      <div>
        <span>Selected</span>
        <strong>{editor.annotationTypeLabel(editor.selectedAnnotation)}</strong>
      </div>

      {#if editor.selectedAnnotation.kind === "shape"}
        {@render colorRow("Annotation color", editor.selectedAnnotation.color)}
        {@render rangeRow(
          "Annotation width",
          editor.selectedAnnotation.width,
          pixels(editor.selectedAnnotation.width),
          PEN_WIDTH_MIN,
          PEN_WIDTH_MAX,
          1,
          (value) => editor.updateSelectedAnnotation({ width: value }, { commitHistory: false }),
        )}

        <label class="checkbox-row">
          <span>Fill</span>
          <input
            type="checkbox"
            checked={editor.selectedAnnotation.fill}
            onchange={(event) =>
              editor.updateSelectedAnnotation(
                { fill: event.currentTarget.checked },
                { commitHistory: true },
              )}
          />
        </label>

        {#if editor.selectedAnnotation.fill}
          {@render rangeRow(
            "Fill opacity",
            editor.selectedAnnotation.fillOpacity,
            `${Math.round(editor.selectedAnnotation.fillOpacity * 100)}%`,
            SHAPE_FILL_OPACITY_MIN,
            SHAPE_FILL_OPACITY_MAX,
            SHAPE_FILL_OPACITY_STEP,
            (value) =>
              editor.updateSelectedAnnotation({ fillOpacity: value }, { commitHistory: false }),
          )}
        {/if}
      {:else if editor.selectedAnnotation.kind === "arrow" || editor.selectedAnnotation.kind === "pen"}
        {@render colorRow("Annotation color", editor.selectedAnnotation.color)}
        {@render rangeRow(
          "Annotation width",
          editor.selectedAnnotation.width,
          pixels(editor.selectedAnnotation.width),
          PEN_WIDTH_MIN,
          PEN_WIDTH_MAX,
          1,
          (value) => editor.updateSelectedAnnotation({ width: value }, { commitHistory: false }),
        )}
        {#if editor.selectedAnnotation.kind === "arrow"}
          <button type="button" onclick={() => editor.flipSelectedArrow()}>
            <ArrowLeftRight size={16} /> Flip direction
          </button>
        {/if}
      {:else if editor.selectedAnnotation.kind === "highlight"}
        {@render colorRow("Highlight color", editor.selectedAnnotation.color)}
        {@render rangeRow(
          "Opacity",
          editor.selectedAnnotation.opacity,
          `${Math.round(editor.selectedAnnotation.opacity * 100)}%`,
          HIGHLIGHT_OPACITY_MIN,
          HIGHLIGHT_OPACITY_MAX,
          HIGHLIGHT_OPACITY_STEP,
          (value) => editor.updateSelectedAnnotation({ opacity: value }, { commitHistory: false }),
        )}
      {:else if editor.selectedAnnotation.kind === "text"}
        <!-- TODO(BACKLOG "Technical debt log"): re-editing placed text CONTENT
             (vs. style) needs its own draft/commit flow. -->
        {@render colorRow("Text color", editor.selectedAnnotation.color)}
        {@render rangeRow(
          "Font size",
          editor.selectedAnnotation.fontSize,
          pixels(editor.selectedAnnotation.fontSize),
          TEXT_FONT_SIZE_MIN,
          TEXT_FONT_SIZE_MAX,
          1,
          (value) => editor.updateSelectedAnnotation({ fontSize: value }, { commitHistory: false }),
        )}
        <label class="checkbox-row">
          <span>Background</span>
          <input
            type="checkbox"
            checked={editor.selectedAnnotation.background}
            onchange={(event) =>
              editor.updateSelectedAnnotation(
                { background: event.currentTarget.checked },
                { commitHistory: true },
              )}
          />
        </label>
        {#if editor.selectedAnnotation.background}
          {@render rangeRow(
            "Background opacity",
            editor.selectedAnnotation.backgroundOpacity,
            `${Math.round(editor.selectedAnnotation.backgroundOpacity * 100)}%`,
            TEXT_BACKGROUND_OPACITY_MIN,
            TEXT_BACKGROUND_OPACITY_MAX,
            TEXT_BACKGROUND_OPACITY_STEP,
            (value) =>
              editor.updateSelectedAnnotation(
                { backgroundOpacity: value },
                { commitHistory: false },
              ),
          )}
        {/if}
      {:else if editor.selectedAnnotation.kind === "blur"}
        {@render rangeRow(
          "Radius",
          editor.selectedAnnotation.radius,
          pixels(editor.selectedAnnotation.radius),
          BLUR_RADIUS_MIN,
          BLUR_RADIUS_MAX,
          1,
          (value) => editor.updateSelectedAnnotation({ radius: value }, { commitHistory: false }),
        )}
      {:else if editor.selectedAnnotation.kind === "pixelate"}
        {@render rangeRow(
          "Block size",
          editor.selectedAnnotation.blockSize,
          pixels(editor.selectedAnnotation.blockSize),
          PIXELATE_BLOCK_MIN,
          PIXELATE_BLOCK_MAX,
          1,
          (value) =>
            editor.updateSelectedAnnotation({ blockSize: value }, { commitHistory: false }),
        )}
      {:else if editor.selectedAnnotation.kind === "step"}
        <label>
          <span>Number</span>
          <input
            class="number-input"
            type="number"
            min="1"
            max={STEP_NUMBER_MAX}
            step="1"
            value={editor.selectedAnnotation.number}
            oninput={editStepNumber}
            onchange={endStepNumberEdit}
            onblur={endStepNumberEdit}
          />
        </label>
        {@render colorRow("Marker color", editor.selectedAnnotation.color)}
        {@render rangeRow(
          "Radius",
          editor.selectedAnnotation.radius,
          pixels(editor.selectedAnnotation.radius),
          STEP_RADIUS_MIN,
          STEP_RADIUS_MAX,
          1,
          (value) => editor.updateSelectedAnnotation({ radius: value }, { commitHistory: false }),
        )}
      {/if}

      <div class="order-actions" role="group" aria-label="Stacking order">
        <!-- Frontmost means both "front" and one-step "forward" are no-ops. -->
        <button
          type="button"
          title="Bring to Front"
          aria-label="Bring to Front"
          onclick={() => editor.bringSelectedToFront()}
          disabled={editor.selectionCanBringForward === false}
        >
          <BringToFront size={16} />
        </button>
        <button
          type="button"
          title="Bring Forward"
          aria-label="Bring Forward"
          onclick={() => editor.bringSelectedForward()}
          disabled={editor.selectionCanBringForward === false}
        >
          <MoveUp size={16} />
        </button>
        <button
          type="button"
          title="Send Backward"
          aria-label="Send Backward"
          onclick={() => editor.sendSelectedBackward()}
          disabled={editor.selectionCanSendBackward === false}
        >
          <MoveDown size={16} />
        </button>
        <button
          type="button"
          title="Send to Back"
          aria-label="Send to Back"
          onclick={() => editor.sendSelectedToBack()}
          disabled={editor.selectionCanSendBackward === false}
        >
          <SendToBack size={16} />
        </button>
      </div>

      <button type="button" class="delete" onclick={() => editor.deleteSelectedAnnotation()}>
        <Trash2 size={16} /> Delete
      </button>
    </div>
  {/if}

  {#if editor.activeTool === "text"}
    <div class="annotation-panel">
      <label>
        <span>Font size</span>
        <input
          type="range"
          min={TEXT_FONT_SIZE_MIN}
          max={TEXT_FONT_SIZE_MAX}
          bind:value={editor.textFontSize}
        />
        <small>{editor.textFontSize}px</small>
      </label>
      <ColorPicker label="Text color" />
      <label class="checkbox-row">
        <span>Background</span>
        <input type="checkbox" bind:checked={editor.textBackground} />
      </label>
      {#if editor.textBackground}
        <label>
          <span>Background opacity</span>
          <input
            type="range"
            min={TEXT_BACKGROUND_OPACITY_MIN}
            max={TEXT_BACKGROUND_OPACITY_MAX}
            step={TEXT_BACKGROUND_OPACITY_STEP}
            bind:value={editor.textBackgroundOpacity}
          />
          <small>{Math.round(editor.textBackgroundOpacity * 100)}%</small>
        </label>
      {/if}
    </div>
  {/if}

  {#if editor.activeTool === "pen" || editor.activeTool === "arrow" || editor.activeTool === "shape"}
    <div class="annotation-panel">
      <label>
        <span>Annotation width</span>
        <input type="range" min={PEN_WIDTH_MIN} max={PEN_WIDTH_MAX} bind:value={editor.penWidth} />
        <small>{editor.penWidth}px</small>
      </label>
      <ColorPicker label="Annotation color" />

      {#if editor.activeTool === "shape"}
        <div class="shape-options" aria-label="Shape type">
          {#each SHAPE_KINDS as kind (kind)}
            <button
              class:active={editor.shapeKind === kind}
              type="button"
              aria-pressed={editor.shapeKind === kind}
              onclick={() => (editor.shapeKind = kind)}
            >
              {SHAPE_LABELS[kind]}
            </button>
          {/each}
        </div>
        <label class="checkbox-row">
          <span>Fill</span>
          <input type="checkbox" bind:checked={editor.shapeFill} />
        </label>
        {#if editor.shapeFill}
          <label>
            <span>Fill opacity</span>
            <input
              type="range"
              min={SHAPE_FILL_OPACITY_MIN}
              max={SHAPE_FILL_OPACITY_MAX}
              step={SHAPE_FILL_OPACITY_STEP}
              bind:value={editor.shapeFillOpacity}
            />
            <small>{Math.round(editor.shapeFillOpacity * 100)}%</small>
          </label>
        {/if}
      {/if}
    </div>
  {/if}

  {#if editor.activeTool === "highlight"}
    <div class="annotation-panel">
      <ColorPicker label="Highlight color" />
      <label>
        <span>Opacity</span>
        <input
          type="range"
          min={HIGHLIGHT_OPACITY_MIN}
          max={HIGHLIGHT_OPACITY_MAX}
          step={HIGHLIGHT_OPACITY_STEP}
          bind:value={editor.highlightOpacity}
        />
        <small>{Math.round(editor.highlightOpacity * 100)}%</small>
      </label>
    </div>
  {/if}

  {#if editor.activeTool === "blur"}
    <div class="annotation-panel">
      <label>
        <span>Radius</span>
        <input
          type="range"
          min={BLUR_RADIUS_MIN}
          max={BLUR_RADIUS_MAX}
          bind:value={editor.blurRadius}
        />
        <small>{editor.blurRadius}px</small>
      </label>
    </div>
  {/if}

  {#if editor.activeTool === "pixelate"}
    <div class="annotation-panel">
      <p class="tool-hint">
        Replaces the area with blocks of its average color. Use blocks larger than the letters.
      </p>
      <label>
        <span>Block size</span>
        <input
          type="range"
          min={PIXELATE_BLOCK_MIN}
          max={PIXELATE_BLOCK_MAX}
          bind:value={editor.pixelateBlockSize}
        />
        <small>{editor.pixelateBlockSize}px</small>
      </label>
    </div>
  {/if}

  {#if editor.activeTool === "step"}
    <div class="annotation-panel">
      <div class="next-step">
        <span>Next number</span>
        <strong>{editor.nextStep}</strong>
      </div>
      <p class="tool-hint">Click to place. To change a number, select its marker.</p>
      <label>
        <span>Radius</span>
        <input
          type="range"
          min={STEP_RADIUS_MIN}
          max={STEP_RADIUS_MAX}
          bind:value={editor.stepRadius}
        />
        <small>{editor.stepRadius}px</small>
      </label>
      <ColorPicker label="Marker color" />
    </div>
  {/if}

  {#if editor.activeTool === "erase"}
    <div class="annotation-panel">
      <p class="tool-hint">Removes annotations you've added — not the screenshot.</p>
      <label>
        <span>Radius</span>
        <input
          type="range"
          min={ERASER_RADIUS_MIN}
          max={ERASER_RADIUS_MAX}
          bind:value={editor.eraserRadius}
        />
        <small>{editor.eraserRadius}px</small>
      </label>
    </div>
  {/if}

  {#if editor.activeTool === "erase-area"}
    <div class="annotation-panel">
      <p class="tool-hint">Erases the screenshot itself. Brush over an area to remove it.</p>
      <div class="fill-toggle" role="group" aria-label="Erase fill">
        <button
          type="button"
          class:active={editor.eraseAreaTransparent}
          aria-pressed={editor.eraseAreaTransparent}
          onclick={() => (editor.eraseAreaTransparent = true)}
        >
          Transparent
        </button>
        <button
          type="button"
          class:active={!editor.eraseAreaTransparent}
          aria-pressed={!editor.eraseAreaTransparent}
          onclick={() => (editor.eraseAreaTransparent = false)}
        >
          Color
        </button>
      </div>
      {#if !editor.eraseAreaTransparent}
        <ColorPicker
          label="Erase color"
          value={editor.eraseAreaColor}
          onchange={(color) => (editor.eraseAreaColor = color)}
        />
      {/if}
      <label>
        <span>Brush size</span>
        <input
          type="range"
          min={ERASE_AREA_WIDTH_MIN}
          max={ERASE_AREA_WIDTH_MAX}
          bind:value={editor.eraseAreaWidth}
        />
        <small>{editor.eraseAreaWidth}px</small>
      </label>
    </div>
  {/if}

  {#if editor.activeTool === "color"}
    <div class="annotation-panel">
      <div class="sampled-color">
        <span style={`background: ${editor.penColor};`}></span>
        <strong>{editor.penColor}</strong>
      </div>
      <button type="button" onclick={() => void handleCopyColor()}> Copy hex </button>
      <SavedColors current={editor.penColor} onpick={(color) => (editor.penColor = color)} />
      {#if editor.recentColors.length > 0}
        <span class="caption" aria-hidden="true">Recent</span>
        <div class="swatches" aria-label="Recent sampled colors">
          {#each editor.recentColors as color (color)}
            <button
              class:active={editor.penColor === color}
              type="button"
              aria-label={`Recent color ${color}`}
              style={`background: ${color};`}
              onclick={() => (editor.penColor = color)}
            ></button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{/if}

{#if !hasToolPanel}
  <div class="tool-placeholder">
    <Image size={18} />
    <span>Tool properties unavailable</span>
  </div>
{/if}

<style>
  .section-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 700;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .image-meta,
  .crop-panel,
  .selection-panel,
  .annotation-panel {
    display: grid;
    /* Not wider than the panel: the hex field would push it out at 980px. */
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    padding: 10px;
    color: var(--text-secondary);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .image-meta {
    gap: 8px;
  }

  .image-meta div,
  .crop-panel > div:first-child,
  .selection-panel > div:not(.order-actions) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-width: 0;
  }

  .image-meta span,
  .crop-panel span,
  .selection-panel span {
    color: var(--text-muted);
    font-size: 12px;
  }

  .image-meta strong,
  .crop-panel strong,
  .selection-panel strong {
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .crop-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .crop-actions button {
    min-height: 34px;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .crop-actions button:first-child:not(:disabled) {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .crop-actions button:disabled {
    cursor: not-allowed;
    opacity: 0.62;
  }

  .annotation-panel > button,
  .selection-panel > button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    min-height: 34px;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .selection-panel > button.delete {
    color: var(--on-danger);
    background: var(--danger);
    border-color: var(--danger);
  }

  .annotation-panel label,
  .selection-panel label {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    gap: 6px 12px;
    font-size: 12px;
    color: var(--text-muted);
  }

  .annotation-panel label input[type="range"],
  .selection-panel label input[type="range"] {
    grid-column: 1 / -1;
    width: 100%;
    accent-color: var(--accent-line);
  }

  .annotation-panel label small,
  .selection-panel label small {
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 700;
    justify-self: end;
  }

  .number-input {
    width: 72px;
    padding: 5px 7px;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--border-field);
    border-radius: 6px;
    font-size: 12px;
  }

  .next-step {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
  }

  .shape-options {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .shape-options button {
    min-height: 32px;
    color: var(--text-secondary);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 12px;
    font-weight: 700;
  }

  .shape-options button.active {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .crop-presets {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .crop-presets button {
    padding: 0;
  }

  .tool-hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 12px;
    line-height: 1.4;
  }

  .fill-toggle {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .fill-toggle button {
    min-height: 32px;
    color: var(--text-secondary);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 12px;
    font-weight: 700;
  }

  .fill-toggle button.active {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .order-actions {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
  }

  .order-actions button {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 32px;
    color: var(--text-secondary);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .order-actions button:hover:not(:disabled) {
    color: var(--accent-text);
    background: var(--control-hover);
    border-color: var(--accent-line);
  }

  .order-actions button:disabled {
    cursor: not-allowed;
    opacity: 0.62;
  }

  .annotation-panel label.checkbox-row,
  .selection-panel label.checkbox-row {
    grid-template-columns: 1fr auto;
  }

  .annotation-panel label.checkbox-row input,
  .selection-panel label.checkbox-row input {
    width: 16px;
    height: 16px;
    accent-color: var(--accent-line);
  }

  .caption {
    font-size: 11px;
    line-height: 1;
    color: var(--text-muted);
  }

  .annotation-panel .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .annotation-panel .swatches button {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 2px solid var(--surface);
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--border-field);
  }

  .annotation-panel .swatches button.active {
    box-shadow:
      0 0 0 2px var(--accent-line),
      0 0 0 5px var(--accent-tint);
  }

  .tool-placeholder {
    display: flex;
    align-items: center;
    gap: 9px;
    min-height: 38px;
    padding: 9px 10px;
    color: var(--text-muted);
    background: var(--control);
    border: 1px dashed var(--border-strong);
    border-radius: 8px;
    font-size: 12px;
  }

  .sampled-color {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 34px;
    font-size: 12px;
  }

  .sampled-color span {
    width: 24px;
    height: 24px;
    border: 1px solid var(--border-field);
    border-radius: 50%;
  }
</style>
