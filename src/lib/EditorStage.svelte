<script lang="ts">
  import { onMount } from "svelte";
  import { statusLine } from "#lib/statusLine.svelte.ts";
  import {
    editor,
    type Annotation,
    type ArrowAnnotation,
    type BlurAnnotation,
    type CutSeamAnnotation,
    type EraseStroke,
    type HighlightAnnotation,
    type PenStroke,
    type PixelateAnnotation,
    type ShapeAnnotation,
    type StepAnnotation,
    type TextAnnotation,
    PIXELATE_BLOCK_MIN,
  } from "#lib/editor.svelte.ts";
  import {
    annotationsInPaintOrder,
    annotationGroups,
    cutSeamPoints,
    polygonShapePoints,
    wholePixels,
    TEXT_BACKGROUND_PADDING_X,
    TEXT_LINE_HEIGHT,
    CUT_SEAM_CASING_COLOR,
    CUT_SEAM_CASING_EXTRA_WIDTH,
  } from "#lib/annotations.ts";
  import { measureTextWidth, stepFont, stepLabel } from "#lib/annotationRendering.ts";
  import { cropStyle, eraserStyle, samplePreviewStyle, selectionStyle } from "#lib/editorStyles.ts";
  import { PixelatePreview } from "#lib/pixelatePreview.svelte.ts";
  import { suppressMiddleClickAutoscroll, targetIsEditable } from "#lib/domUtils.ts";

  const groups = $derived(
    annotationGroups(
      [
        ...editor.annotations,
        editor.eraseAreaDraft,
        editor.blurDraft,
        editor.pixelateDraft,
        editor.highlightDraft,
        editor.penDraft,
        editor.arrowDraft,
        editor.shapeDraft,
        editor.stepDraft,
      ].filter((a): a is Annotation => a !== null),
    ),
  );

  const pixelatePreview = new PixelatePreview();
  $effect(() => pixelatePreview.update(editor.document?.capture ?? null, groups.flat()));

  const showCanvas = (canvas: HTMLCanvasElement) => (node: HTMLElement) =>
    node.replaceChildren(canvas);

  function erasePath(points: { x: number; y: number }[]): string {
    const [first, ...rest] = points;
    if (!first) return "";
    return rest.reduce((path, p) => `${path} L ${p.x} ${p.y}`, `M ${first.x} ${first.y}`);
  }

  // Instance-scoped id for the transparent-erase checkerboard pattern. A global
  // id would collide if two EditorStage components ever mount at once (the app
  // shows one editor today, but this keeps `url(#...)` resolving to *our* defs).
  const checkerPatternId = $props.id();

  // Set by the press that commits one new text and places the next, until the
  // button is released. Where that press takes the focus away, the blur must not
  // drop the new draft. WebView2 fires no blur there, and a flag that outlived
  // the press swallowed the next one: Export and Undo then lost the text.
  let ignoreNextTextBlur = false;

  // Crop and cut are drag-a-rect-from-the-edge gestures, so grabbing the
  // outermost pixel row/column means starting the press exactly on the image
  // border — fiddly, because .image-frame is sized to the pixel. This gutter is
  // a transparent, larger interaction surface sitting just behind .image-frame:
  // presses in the image area still hit .image-frame (it stacks on top), while
  // presses in the surrounding margin land here and forward to the same crop/cut
  // handlers. #pointInImage clamps to [0,width]/[0,height], so an off-image
  // start resolves to the edge — you can sweep in from outside instead of
  // pixel-hunting the border. Only mounted for the two tools that need it.
  const DRAG_GUTTER = 48;

  // Holding Space temporarily turns any tool into a hand/pan gesture (the
  // Photoshop/Figma convention), so the user can reposition the preview without
  // leaving the tool they're drawing with. Tracked here rather than in the
  // editor because it's purely a view affordance of this component.
  let spaceHeld = $state(false);

  // Read by the wheel and pinch handlers only, never rendered.
  let pointerHeld = false;
  let pinchStartZoom: number | null = null;

  onMount(() => {
    // Capture phase: some overlays stop pointerdown from bubbling.
    const onPointerChange = (event: PointerEvent) => {
      pointerHeld = event.type !== "pointercancel" && event.buttons !== 0;
      if (!pointerHeld) ignoreNextTextBlur = false;
    };
    const pointerEvents = ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const;
    for (const type of pointerEvents) window.addEventListener(type, onPointerChange, true);
    const stage = editor.canvasStage;
    stage?.addEventListener("gesturestart", handlePinchStart);
    stage?.addEventListener("gesturechange", handlePinchChange);
    stage?.addEventListener("gestureend", handlePinchEnd);
    stage?.addEventListener("dblclick", handleDoubleClick);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Shift") editor.setConstrainModifier(true);
      if (event.code !== "Space" || event.repeat) return;
      if (!editor.document || targetIsEditable(event.target)) return;
      // Stop Space from scrolling the page or activating a focused button.
      event.preventDefault();
      spaceHeld = true;
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Shift") editor.setConstrainModifier(false);
      if (event.code === "Space") spaceHeld = false;
    };
    // Releasing the key while another window has focus would otherwise leave
    // the pan gesture armed forever.
    const onWindowBlur = () => {
      spaceHeld = false;
      pointerHeld = false;
      pinchStartZoom = null;
      editor.setConstrainModifier(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      for (const type of pointerEvents) window.removeEventListener(type, onPointerChange, true);
      stage?.removeEventListener("gesturestart", handlePinchStart);
      stage?.removeEventListener("gesturechange", handlePinchChange);
      stage?.removeEventListener("gestureend", handlePinchEnd);
      stage?.removeEventListener("dblclick", handleDoubleClick);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
    };
  });

  // Pan when the middle button is used, or when Space is held with the left
  // button — neither collides with a tool's own left-button draw gesture.
  function isPanTrigger(event: PointerEvent): boolean {
    return event.button === 1 || (spaceHeld && event.button === 0);
  }

  // suppressMiddleClickAutoscroll (imported from domUtils) is used as an
  // action here rather than an `onmousedown` attribute, which Svelte's a11y
  // lint flags on a non-interactive element (pointer-event attributes are
  // exempt, plain mouse ones aren't) — same reason +page.svelte's Recent list
  // uses it as an action too.

  // Ctrl+wheel zooms, a plain wheel or two-finger scroll pans. WebView2 also
  // reports a trackpad pinch as Ctrl+wheel, in many small deltas (about 100 per
  // factor e), while one mouse wheel notch is a single delta of about 100: the
  // cap gives the notch its 10% and lets a pinch follow the fingers.
  const MAX_WHEEL_ZOOM_STEP = Math.log(1.1);

  function handleCanvasWheel(event: WheelEvent) {
    if (!editor.document) return;
    event.preventDefault();
    // A scroll during a drag would move the image under the shape being drawn.
    if (pointerHeld || pinchStartZoom !== null) return;
    if (event.ctrlKey) {
      const step = Math.max(
        -MAX_WHEEL_ZOOM_STEP,
        Math.min(MAX_WHEEL_ZOOM_STEP, -event.deltaY / 100),
      );
      editor.zoomAt(editor.document.zoom * Math.exp(step), event.clientX, event.clientY);
      return;
    }
    // macOS swaps the axes itself while Shift is held; elsewhere do it here.
    const swapAxes = event.shiftKey && event.deltaX === 0;
    editor.scrollView(swapAxes ? event.deltaY : event.deltaX, swapAxes ? 0 : event.deltaY);
  }

  // WebKit reports a trackpad pinch as its own gesture events, which lib.dom
  // does not type. `scale` is relative to the start of the pinch.
  type PinchEvent = Event & { scale: number; clientX: number; clientY: number };

  function handlePinchStart(event: Event) {
    event.preventDefault();
    pinchStartZoom = pointerHeld ? null : (editor.document?.zoom ?? null);
  }

  function handlePinchChange(event: Event) {
    event.preventDefault();
    if (pinchStartZoom === null || pointerHeld) return;
    const { scale, clientX, clientY } = event as PinchEvent;
    editor.zoomAt(pinchStartZoom * scale, clientX, clientY);
  }

  function handlePinchEnd(event: Event) {
    event.preventDefault();
    pinchStartZoom = null;
  }

  function suppressBrowserContextMenu(event: MouseEvent) {
    event.preventDefault();
  }

  // Two tools have caller-side wrapping concerns that don't belong in the
  // editor's pointer handlers: text needs to track focus-blur intent for the
  // <input>, and color needs to route the sample-result message through the
  // capture orchestrator. Everything else dispatches straight through the
  // editor's `tools` registry.
  function handleImagePointerDown(event: PointerEvent) {
    // The handlers prevent the default of the press, and with it the change of
    // focus. Enter would then press the tool button that was clicked last.
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    if (isPanTrigger(event)) {
      event.preventDefault();
      editor.startPan(event);
      return;
    }
    // The frame prevents the default of a press, so the field may keep the focus.
    if (editor.activeTool === "select") editor.commitTextDraft();
    if (editor.activeTool === "text") {
      const hadTextDraft = !!editor.textDraft;
      editor.startTextDraft(event);
      // Only a left press places a new draft (startTextDraft ignores the
      // others), so only then is the old draft's blur already handled.
      ignoreNextTextBlur = event.button === 0 && hadTextDraft && !!editor.textDraft;
      return;
    }
    if (editor.activeTool === "color") {
      void editor.commitColorSample(event).then((message) => {
        if (message) statusLine.set(message);
      });
      return;
    }
    void editor.tools[editor.activeTool].onPointerDown?.(event);
  }

  function handleImagePointerMove(event: PointerEvent) {
    if (editor.panning) {
      editor.updatePan(event);
      return;
    }
    void editor.tools[editor.activeTool].onPointerMove?.(event);
  }

  function handleImagePointerUp(event: PointerEvent) {
    if (editor.panning) {
      editor.finishPan();
      return;
    }
    editor.tools[editor.activeTool].onPointerUp?.(event);
  }

  function handleImagePointerCancel() {
    if (editor.panning) {
      editor.finishPan();
      return;
    }
    editor.tools[editor.activeTool].onPointerCancel?.();
  }

  // The second press has selected what is below the pointer. A listener and not
  // an attribute, for the reason given at suppressMiddleClickAutoscroll.
  function handleDoubleClick(event: MouseEvent) {
    if (spaceHeld || targetIsEditable(event.target)) return;
    if (editor.imageFrame?.contains(event.target as Node)) editor.editSelectedText();
  }

  // The box around the field has the style of the placed text. The field reaches
  // over the padding at both ends, so that a press there still sets the caret. It
  // is as wide as the text and a little more: in a field that is too narrow the
  // text scrolls and no longer lies where it is placed.
  //
  // A field cuts its text off at the line, and in many fonts a "g" reaches below
  // 1.2 lines. So the line is higher here and the margin takes the difference
  // back: whole pixels, or the text could be rounded to another one.
  function textFieldStyle(draft: TextAnnotation, zoom: number): string {
    const width = (measureTextWidth(draft.text, draft.fontSize) + draft.fontSize) * zoom;
    const padding = draft.background ? TEXT_BACKGROUND_PADDING_X * zoom : 0;
    const extra = Math.ceil(0.2 * draft.fontSize * zoom);
    const line = `line-height: calc(${TEXT_LINE_HEIGHT}em + ${2 * extra}px);`;
    return `min-width: ${width}px; padding: 0 ${padding}px; margin: ${-extra}px ${-padding}px; ${line}`;
  }

  // The browser scrolls to the caret when it leaves the visible part. Made a pan
  // of it, the view keeps no second offset that the zoom does not know about.
  function scrollToPan(event: Event) {
    const canvas = event.currentTarget as HTMLElement;
    const { scrollLeft, scrollTop } = canvas;
    if (scrollLeft === 0 && scrollTop === 0) return;
    canvas.scrollTo(0, 0);
    editor.panBy(-scrollLeft, -scrollTop);
  }

  function handleTextInput(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    editor.updateTextDraft(target.value);
  }

  function handleTextKeydown(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      editor.commitTextDraft();
    }
  }

  function handleTextBlur() {
    if (!editor.textDraft) return;
    if (ignoreNextTextBlur) {
      ignoreNextTextBlur = false;
      return;
    }
    editor.commitTextDraft();
  }

  function keepTextDraftFocus(event: PointerEvent) {
    event.stopPropagation();
  }

  function autofocus(node: HTMLInputElement) {
    // Opening a text that is partly out of view does not move the view; typing does.
    node.focus({ preventScroll: true });
    node.select();
  }
</script>

<div class="canvas-stage" bind:this={editor.canvasStage} onwheel={handleCanvasWheel}>
  <div class="ruler horizontal"></div>
  <div class="ruler vertical"></div>
  {#if editor.document}
    {@const visibleCrop = editor.cropDraft ?? editor.cropRect}
    <div class="canvas" onscroll={scrollToPan}>
      {#if editor.activeTool === "crop" || editor.activeTool === "cut" || editor.activeTool === "region"}
        <div
          class="drag-gutter"
          aria-hidden="true"
          style={`width: ${editor.document.capture.width * editor.document.zoom + DRAG_GUTTER * 2}px; height: ${editor.document.capture.height * editor.document.zoom + DRAG_GUTTER * 2}px; transform: translate(${editor.document.panX}px, ${editor.document.panY}px);`}
          onpointerdown={handleImagePointerDown}
          onpointermove={handleImagePointerMove}
          onpointerup={handleImagePointerUp}
          onpointercancel={handleImagePointerCancel}
        ></div>
      {/if}
      <div
        class="image-frame"
        class:select-active={editor.activeTool === "select"}
        class:crop-active={editor.activeTool === "crop" || editor.activeTool === "region"}
        class:cut-active={editor.activeTool === "cut"}
        class:pen-active={editor.activeTool === "pen"}
        class:arrow-active={editor.activeTool === "arrow"}
        class:shape-active={editor.activeTool === "shape"}
        class:highlight-active={editor.activeTool === "highlight"}
        class:blur-active={editor.activeTool === "blur"}
        class:pixelate-active={editor.activeTool === "pixelate"}
        class:step-active={editor.activeTool === "step"}
        class:text-active={editor.activeTool === "text"}
        class:color-active={editor.activeTool === "color"}
        class:erase-active={editor.activeTool === "erase"}
        class:erase-area-active={editor.activeTool === "erase-area"}
        class:hand-active={editor.activeTool === "hand"}
        class:pan-armed={spaceHeld || editor.activeTool === "hand"}
        class:panning={editor.panning}
        role="application"
        aria-label="Capture editor image"
        bind:this={editor.imageFrame}
        style={`width: ${editor.document.capture.width * editor.document.zoom}px; height: ${editor.document.capture.height * editor.document.zoom}px; transform: translate(${editor.document.panX}px, ${editor.document.panY}px);`}
        use:suppressMiddleClickAutoscroll
        onpointerdown={handleImagePointerDown}
        onpointermove={handleImagePointerMove}
        onpointerup={handleImagePointerUp}
        onpointercancel={handleImagePointerCancel}
        onpointerleave={() => {
          if (editor.activeTool === "color") editor.clearColorSample();
          if (editor.activeTool === "erase") editor.clearEraserPointer();
          if (editor.activeTool === "erase-area") editor.clearEraseAreaPointer();
        }}
        oncontextmenu={suppressBrowserContextMenu}
      >
        <img
          class="capture-preview"
          src={editor.document.capture.assetUrl}
          alt={editor.document.capture.title}
        />
        {#each groups as group, groupIndex (groupIndex)}
          {@const svgAnnotations = annotationsInPaintOrder(group).filter(
            (a) => a.kind !== "text" && a.kind !== "cut" && a.kind !== "erase",
          )}
          {@const cutAnnotations = group.filter((a): a is CutSeamAnnotation => a.kind === "cut")}
          {@const eraseAnnotations = group.filter((a): a is EraseStroke => a.kind === "erase")}
          <div class="composite-group">
            {#each group as image (image.id)}
              {#if image.kind === "image"}
                {#if image.dataUrl !== null}
                  <img
                    class="pasted-section"
                    src={image.dataUrl}
                    alt="Pasted section"
                    draggable="false"
                    style={cropStyle(wholePixels(image.rect), editor.document.zoom)}
                  />
                {:else}
                  <div
                    class="cut-source"
                    style={cropStyle(wholePixels(image.rect), editor.document.zoom)}
                  ></div>
                {/if}
              {/if}
            {/each}
            {#snippet renderErase(erase: EraseStroke)}
              {@const paint = erase.color ?? `url(#${checkerPatternId})`}
              {#if erase.points.length < 2}
                <circle
                  cx={erase.points[0].x}
                  cy={erase.points[0].y}
                  r={erase.width / 2}
                  fill={paint}
                />
              {:else}
                <path
                  d={erasePath(erase.points)}
                  fill="none"
                  stroke={paint}
                  stroke-width={erase.width}
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              {/if}
            {/snippet}
            {#if eraseAnnotations.length > 0}
              <svg
                class="erase-layer"
                viewBox={`0 0 ${editor.document.capture.width} ${editor.document.capture.height}`}
                aria-hidden="true"
              >
                <defs>
                  <pattern
                    id={checkerPatternId}
                    width="12"
                    height="12"
                    patternUnits="userSpaceOnUse"
                  >
                    <rect width="12" height="12" fill="#ffffff" />
                    <rect width="6" height="6" fill="#c9ced6" />
                    <rect x="6" y="6" width="6" height="6" fill="#c9ced6" />
                  </pattern>
                </defs>
                {#each eraseAnnotations as erase (erase.id)}
                  {@render renderErase(erase)}
                {/each}
              </svg>
            {/if}
            {#snippet renderCutSeam(seam: CutSeamAnnotation)}
              {@const points = cutSeamPoints(seam)
                .map((p) => `${p.x},${p.y}`)
                .join(" ")}
              <polyline
                {points}
                stroke={CUT_SEAM_CASING_COLOR}
                stroke-width={seam.width + CUT_SEAM_CASING_EXTRA_WIDTH}
                fill="none"
                stroke-linejoin="round"
              />
              <polyline
                {points}
                stroke={seam.color}
                stroke-width={seam.width}
                fill="none"
                stroke-linejoin="round"
              />
            {/snippet}
            {#if cutAnnotations.length > 0}
              <svg
                class="cut-seam-layer"
                viewBox={`0 0 ${editor.document.capture.width} ${editor.document.capture.height}`}
                aria-hidden="true"
              >
                {#each cutAnnotations as seam (seam.id)}
                  {@render renderCutSeam(seam)}
                {/each}
              </svg>
            {/if}
            {#if group.some((a) => a.kind === "blur" || a.kind === "pixelate")}
              <div class="blur-layer">
                {#each group as annotation (annotation.id)}
                  {#if annotation.kind === "blur"}
                    <div
                      class="blur-rect"
                      class:draft={annotation.id === editor.blurDraft?.id}
                      style={`left:${annotation.rect.x * editor.document.zoom}px;top:${annotation.rect.y * editor.document.zoom}px;width:${annotation.rect.width * editor.document.zoom}px;height:${annotation.rect.height * editor.document.zoom}px;backdrop-filter:blur(${annotation.radius * editor.document.zoom}px);`}
                    ></div>
                  {:else if annotation.kind === "pixelate"}
                    {@const tile = pixelatePreview.tiles.get(annotation.id)}
                    {@const fallback = `blur(${Math.max(PIXELATE_BLOCK_MIN, annotation.blockSize) * editor.document.zoom}px)`}
                    <div
                      class="pixelate-rect"
                      style={`${cropStyle(annotation.rect, editor.document.zoom)}-webkit-backdrop-filter:${fallback};backdrop-filter:${fallback};`}
                    >
                      {#if tile}
                        <!-- Placed by its own rect: while a drag is ahead of the
                             drawing, the rest of the area shows the blur. -->
                        <div
                          class="pixelate-tile"
                          style={cropStyle(
                            {
                              ...tile.rect,
                              x: tile.rect.x - annotation.rect.x,
                              y: tile.rect.y - annotation.rect.y,
                            },
                            editor.document.zoom,
                          )}
                          {@attach showCanvas(tile.canvas)}
                        ></div>
                      {/if}
                    </div>
                  {/if}
                {/each}
              </div>
            {/if}
            {#snippet renderPen(stroke: PenStroke)}
              <path
                d={editor.strokePath(stroke)}
                stroke={stroke.color}
                stroke-width={stroke.width}
              />
            {/snippet}
            {#snippet renderArrow(arrow: ArrowAnnotation)}
              {@const geom = editor.arrowGeometry(arrow)}
              {#if geom.hasLine}
                <path
                  class="arrow-shaft"
                  d={geom.shaft}
                  stroke={arrow.color}
                  stroke-width={arrow.width}
                />
              {/if}
              <polygon points={geom.head} fill={arrow.color} />
            {/snippet}
            {#snippet renderShape(shape: ShapeAnnotation)}
              {@const fillColor = shape.fill ? shape.color : "transparent"}
              {@const fillOpacity = shape.fill ? shape.fillOpacity : 0}
              {#if shape.shape === "rectangle"}
                <rect
                  x={shape.rect.x}
                  y={shape.rect.y}
                  width={shape.rect.width}
                  height={shape.rect.height}
                  stroke={shape.color}
                  stroke-width={shape.width}
                  fill={fillColor}
                  fill-opacity={fillOpacity}
                />
              {:else if shape.shape === "ellipse"}
                <ellipse
                  cx={shape.rect.x + shape.rect.width / 2}
                  cy={shape.rect.y + shape.rect.height / 2}
                  rx={shape.rect.width / 2}
                  ry={shape.rect.height / 2}
                  stroke={shape.color}
                  stroke-width={shape.width}
                  fill={fillColor}
                  fill-opacity={fillOpacity}
                />
              {:else}
                <polygon
                  points={polygonShapePoints(shape.shape, shape.rect, shape.apex)
                    .map((p) => `${p.x},${p.y}`)
                    .join(" ")}
                  stroke={shape.color}
                  stroke-width={shape.width}
                  stroke-linejoin="round"
                  fill={fillColor}
                  fill-opacity={fillOpacity}
                />
              {/if}
            {/snippet}
            {#snippet renderStep(step: StepAnnotation)}
              {@const label = stepLabel(step)}
              <circle cx={step.position.x} cy={step.position.y} r={step.radius} fill={step.color} />
              <text
                class="step-number"
                x={label.x}
                y={label.y}
                fill={label.color}
                style={`font: ${stepFont(label.fontSize)};`}
              >
                {label.text}
              </text>
            {/snippet}
            {#snippet renderHighlight(highlight: HighlightAnnotation)}
              <rect
                x={highlight.rect.x}
                y={highlight.rect.y}
                width={highlight.rect.width}
                height={highlight.rect.height}
                fill={highlight.color}
                fill-opacity={highlight.opacity}
                stroke="none"
              />
            {/snippet}
            {#snippet renderBlur(blur: BlurAnnotation | PixelateAnnotation)}
              <rect
                class="blur-outline"
                x={blur.rect.x}
                y={blur.rect.y}
                width={blur.rect.width}
                height={blur.rect.height}
                fill="none"
                stroke-width="1"
              />
            {/snippet}
            {#if svgAnnotations.length > 0}
              <svg
                class="annotation-layer"
                viewBox={`0 0 ${editor.document.capture.width} ${editor.document.capture.height}`}
                aria-hidden="true"
              >
                {#each svgAnnotations as annotation (annotation.id)}
                  {#if annotation.kind === "blur" || annotation.kind === "pixelate"}
                    {@render renderBlur(annotation)}
                  {:else if annotation.kind === "highlight"}
                    {@render renderHighlight(annotation)}
                  {:else if annotation.kind === "pen"}
                    {@render renderPen(annotation)}
                  {:else if annotation.kind === "arrow"}
                    {@render renderArrow(annotation)}
                  {:else if annotation.kind === "shape"}
                    {@render renderShape(annotation)}
                  {:else if annotation.kind === "step"}
                    {@render renderStep(annotation)}
                  {/if}
                {/each}
              </svg>
            {/if}
            {#if (groupIndex === groups.length - 1 && editor.textDraft) || group.some((a) => a.kind === "text")}
              <div class="text-annotation-layer">
                {#each group as annotation (annotation.id)}
                  {#if annotation.kind === "text" && annotation.id !== editor.textDraft?.id}
                    <div
                      class="text-annotation"
                      class:has-background={annotation.background}
                      style={editor.textStyle(annotation)}
                    >
                      {annotation.text}
                    </div>
                  {/if}
                {/each}
                {#if groupIndex === groups.length - 1 && editor.textDraft}
                  {@const draft = editor.textDraft}
                  <div class="text-draft" style={editor.textStyle(draft)}>
                    <input
                      type="text"
                      class="text-draft-input"
                      style={textFieldStyle(draft, editor.document.zoom)}
                      size={8}
                      value={draft.text}
                      onpointerdown={keepTextDraftFocus}
                      oninput={handleTextInput}
                      onkeydown={handleTextKeydown}
                      onblur={handleTextBlur}
                      use:autofocus
                    />
                  </div>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
        {#if editor.activeTool === "color" && editor.colorSample}
          <div
            class="color-sample-preview"
            style={samplePreviewStyle(editor.colorSample, editor.document.zoom)}
          >
            <span style={`background: ${editor.colorSample.color};`}></span>
          </div>
        {/if}
        {#if editor.activeTool === "erase" && editor.eraserPointer}
          <div
            class="eraser-preview"
            style={eraserStyle(editor.eraserPointer, editor.eraserRadius, editor.document.zoom)}
          ></div>
        {/if}
        {#if editor.activeTool === "erase-area" && editor.eraseAreaPointer}
          <div
            class="eraser-preview"
            style={eraserStyle(
              editor.eraseAreaPointer,
              editor.eraseAreaWidth / 2,
              editor.document.zoom,
            )}
          ></div>
        {/if}
        {#if editor.activeTool === "select" && editor.selectedAnnotationBounds && !editor.textDraft}
          <div
            class="selection-outline"
            style={selectionStyle(editor.selectedAnnotationBounds, editor.document.zoom)}
          >
            <span></span>
            <span></span>
            <span></span>
            <span></span>
          </div>
          {#if editor.selectedArrowBendHandle}
            <div
              class="bend-handle"
              style={`left: ${editor.selectedArrowBendHandle.x * editor.document.zoom}px; top: ${editor.selectedArrowBendHandle.y * editor.document.zoom}px;`}
            ></div>
          {/if}
        {/if}
        {#if editor.activeTool === "region" && (editor.regionDraft ?? editor.regionRect)}
          {@const region = (editor.regionDraft ?? editor.regionRect)!}
          <div
            class="selection-outline region-selection"
            style={cropStyle(region, editor.document.zoom)}
          ></div>
        {/if}
        {#if visibleCrop && editor.activeTool === "crop"}
          <div class="crop-selection" style={cropStyle(visibleCrop, editor.document.zoom)}>
            <span>{Math.round(visibleCrop.width)} × {Math.round(visibleCrop.height)}</span>
          </div>
        {/if}
        {#if (editor.cutDraft ?? editor.cutBand) && editor.activeTool === "cut"}
          {@const visibleCut = editor.cutDraft ?? editor.cutBand}
          {#if visibleCut}
            <div class="cut-selection" style={cropStyle(visibleCut, editor.document.zoom)}>
              <svg
                viewBox={`0 0 ${visibleCut.width} ${visibleCut.height}`}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <polyline
                  points={editor
                    .cutPreviewSeamPoints(visibleCut, "start")
                    .map((p) => `${p.x - visibleCut.x},${p.y - visibleCut.y}`)
                    .join(" ")}
                />
                <polyline
                  points={editor
                    .cutPreviewSeamPoints(visibleCut, "end")
                    .map((p) => `${p.x - visibleCut.x},${p.y - visibleCut.y}`)
                    .join(" ")}
                />
              </svg>
              <span>
                {editor.cutAxis === "horizontal"
                  ? Math.round(visibleCut.height)
                  : Math.round(visibleCut.width)}px
              </span>
            </div>
          {/if}
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .composite-group {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
  }
  .pasted-section,
  .cut-source {
    position: absolute;
    pointer-events: none;
  }
  .cut-source {
    background: var(--capture-cut-source);
  }
  .region-selection {
    border-style: dashed;
  }

  .canvas-stage {
    position: relative;
    display: grid;
    place-items: center;
    overflow: hidden;
    min-width: 0;
    background:
      linear-gradient(var(--stage-grid) 1px, transparent 1px),
      linear-gradient(90deg, var(--stage-grid) 1px, transparent 1px);
    background-size: 24px 24px;
  }

  .ruler {
    position: absolute;
    z-index: 1;
    background: var(--stage-ruler);
  }

  .ruler.horizontal {
    top: 0;
    left: 0;
    right: 0;
    height: 22px;
    border-bottom: 1px solid var(--stage-ruler-border);
  }

  .ruler.vertical {
    top: 0;
    bottom: 0;
    left: 0;
    width: 22px;
    border-right: 1px solid var(--stage-ruler-border);
  }

  /* Only rendered once a capture is open (see the {#if editor.document} guard);
     an empty editor shows just the grid stage, not a blank white placeholder. */
  .canvas {
    position: relative;
    display: grid;
    /* Keep the grid cell viewport-sized. Auto tracks grow to the zoomed image,
       anchoring it at the top/left and invalidating the centered pan limits. */
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    place-items: center;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .capture-preview {
    position: relative;
    z-index: 0;
    display: block;
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    object-fit: fill;
    background: var(--capture-back);
  }

  .image-frame {
    position: relative;
    grid-area: 1 / 1;
    /* `clip` and not only `hidden`: a text field past the edge would scroll the
       picture away from the frame that the pointer positions are counted from. */
    overflow: hidden;
    overflow: clip;
    /* An outline keeps the content at capture.width * zoom. A border under
       border-box shrinks only the screenshot, misaligning it with overlays. */
    outline: 1px solid var(--stage-frame);
    box-shadow: 0 18px 44px var(--stage-shadow);
    user-select: none;
  }

  /* Transparent crop/cut interaction margin. Shares .canvas's single grid cell
     with .image-frame (both pinned to 1/1, place-items:center), so it centers on
     the same point and extends DRAG_GUTTER px past the image on every side.
     Declared before .image-frame in the markup so the frame paints on top over
     the image area; only the surrounding margin ring is hit here. */
  .drag-gutter {
    grid-area: 1 / 1;
    background: transparent;
    cursor: crosshair;
    user-select: none;
    touch-action: none;
  }

  .image-frame.select-active {
    cursor: default;
  }

  .image-frame.crop-active,
  .image-frame.cut-active,
  .image-frame.pen-active,
  .image-frame.arrow-active,
  .image-frame.shape-active,
  .image-frame.highlight-active,
  .image-frame.blur-active,
  .image-frame.pixelate-active,
  .image-frame.step-active,
  .image-frame.color-active {
    cursor: crosshair;
  }

  .image-frame.text-active {
    cursor: text;
  }

  .image-frame.erase-active,
  .image-frame.erase-area-active {
    cursor: none;
  }

  /* Pan affordances win over the per-tool cursors above (equal specificity, so
     declared later) whenever Space is held or the Hand tool is active. */
  .image-frame.pan-armed {
    cursor: grab;
  }

  .image-frame.panning {
    cursor: grabbing;
  }

  .eraser-preview {
    position: absolute;
    z-index: 5;
    border: 1px solid var(--overlay-eraser);
    background: var(--overlay-eraser-wash);
    box-shadow: 0 0 0 1px var(--overlay-halo);
    border-radius: 50%;
    pointer-events: none;
  }

  .text-annotation-layer {
    position: absolute;
    z-index: 4;
    inset: 0;
    overflow: visible;
    pointer-events: none;
  }

  .text-annotation {
    position: absolute;
    white-space: pre;
    font-family: inherit;
    line-height: 1.2;
    pointer-events: none;
  }

  /* The frame is an outline, so that the text does not move when the field opens
     or closes. */
  .text-draft {
    position: absolute;
    line-height: 1.2;
    outline: 1px dashed var(--overlay-accent);
  }

  .text-draft-input {
    display: block;
    box-sizing: content-box;
    font: inherit;
    color: inherit;
    background: transparent;
    border: 0;
    outline: none;
    pointer-events: auto;
  }

  .annotation-layer {
    position: absolute;
    z-index: 3;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  .annotation-layer path {
    fill: none;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* The export draws the shaft with the canvas default, a flat end. */
  .annotation-layer path.arrow-shaft {
    stroke-linecap: butt;
  }

  /* Without it the glyphs are fitted to the screen pixels of the current zoom
     and no longer sit where they were measured. */
  .annotation-layer .step-number {
    text-rendering: geometricPrecision;
  }

  .cut-seam-layer {
    position: absolute;
    z-index: 1;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  /* Annotation strokes are in image pixels and scale with the zoom, exactly as
     the export draws them (annotationRendering.ts uses the same width as
     ctx.lineWidth). Do not add non-scaling-stroke to pen, arrow, shape or seam
     strokes: a stroke that keeps its screen size at a zoom other than 100%
     exports thinner or thicker than it was drawn. Only editor chrome that is
     never exported keeps a constant screen width. */
  .annotation-layer .blur-outline {
    stroke: var(--overlay-blur-frame);
    vector-effect: non-scaling-stroke;
  }

  .blur-layer {
    position: absolute;
    z-index: 2;
    inset: 0;
    pointer-events: none;
  }

  /* Sits directly above the screenshot and below every other overlay, so the
     image eraser only ever removes picture pixels (a checkerboard fill marks a
     transparent hole; a solid fill paints over). It shares z-index 1 with
     .cut-seam-layer; the tie is broken by DOM order — this <svg> is emitted
     before the cut layer, so erase paints *below* cut. This matches the export
     paint order (erase first). If you reorder these layers in the markup, this
     stacking flips, so keep erase ahead of cut. */
  .erase-layer {
    position: absolute;
    z-index: 1;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }

  .blur-rect {
    position: absolute;
    overflow: hidden;
    border: 1px solid var(--overlay-blur-frame);
  }

  .blur-rect.draft {
    border: 1px dashed var(--overlay-blur-frame);
  }

  .pixelate-rect {
    position: absolute;
    overflow: hidden;
  }

  .pixelate-tile {
    position: absolute;
  }

  /* The canvas is created by the renderer, outside this component's markup. */
  .pixelate-tile :global(canvas) {
    display: block;
    width: 100%;
    height: 100%;
    image-rendering: pixelated;
  }

  .selection-outline {
    position: absolute;
    z-index: 5;
    pointer-events: none;
    border: 1px solid var(--overlay-accent);
    box-shadow: 0 0 0 1px var(--overlay-selection-halo);
  }

  .selection-outline span {
    position: absolute;
    width: 7px;
    height: 7px;
    background: var(--overlay-handle);
    border: 1px solid var(--overlay-accent);
    border-radius: 2px;
  }

  /* Sits on the middle of a selected arrow's shaft; dragging it bends the
     arrow. The press is handled by the image frame, as every stage gesture is. */
  .bend-handle {
    position: absolute;
    z-index: 6;
    width: 9px;
    height: 9px;
    margin: -6.5px 0 0 -6.5px;
    pointer-events: none;
    background: var(--overlay-accent);
    border: 2px solid var(--overlay-handle);
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--overlay-accent);
  }

  .selection-outline span:nth-child(1) {
    top: -4px;
    left: -4px;
  }

  .selection-outline span:nth-child(2) {
    top: -4px;
    right: -4px;
  }

  .selection-outline span:nth-child(3) {
    right: -4px;
    bottom: -4px;
  }

  .selection-outline span:nth-child(4) {
    bottom: -4px;
    left: -4px;
  }

  .crop-selection {
    position: absolute;
    z-index: 5;
    pointer-events: none;
    border: 2px solid var(--overlay-crop-frame);
    box-shadow:
      0 0 0 9999px var(--overlay-crop-shade),
      0 0 0 1px var(--overlay-accent);
  }

  .crop-selection span {
    position: absolute;
    right: 6px;
    bottom: 6px;
    white-space: nowrap;
    padding: 3px 6px;
    color: var(--overlay-on-accent);
    background: var(--overlay-accent-label);
    border-radius: 5px;
    font-size: 11px;
    font-weight: 700;
  }

  .cut-selection {
    position: absolute;
    z-index: 5;
    pointer-events: none;
    background: var(--overlay-cut-band);
    border: 1px solid var(--overlay-cut-edge);
    box-shadow: 0 0 0 9999px var(--overlay-cut-shade);
  }

  .cut-selection svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
  }

  .cut-selection polyline {
    fill: none;
    stroke: var(--overlay-cut-seam);
    stroke-width: 2;
    stroke-linejoin: round;
    vector-effect: non-scaling-stroke;
  }

  .cut-selection span {
    position: absolute;
    right: 6px;
    bottom: 6px;
    padding: 3px 6px;
    color: var(--overlay-label-text);
    background: var(--overlay-label);
    border: 1px solid var(--overlay-label-border);
    border-radius: 5px;
    font-size: 11px;
    font-weight: 700;
  }

  .color-sample-preview {
    position: absolute;
    z-index: 5;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 2px solid var(--overlay-sample-frame);
    border-radius: 50%;
    box-shadow: 0 0 0 1px var(--overlay-sample-ring);
    pointer-events: none;
  }

  .color-sample-preview span {
    width: 18px;
    height: 18px;
    border: 1px solid var(--overlay-sample-edge);
    border-radius: 50%;
  }
</style>
