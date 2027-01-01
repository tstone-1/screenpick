<script lang="ts">
  import SettingsResetNotice from "../lib/SettingsResetNotice.svelte";
  import { onMount, tick } from "svelte";
  import {
    ArrowUpRight,
    Blend,
    Check,
    ClipboardCopy,
    Copy,
    Crop,
    Download,
    Eraser,
    FolderOpen,
    Grid3x3,
    Hand,
    Highlighter,
    Image,
    ListOrdered,
    Maximize,
    MousePointer2,
    PenLine,
    Pipette,
    QrCode,
    Scissors,
    Scan,
    ScanText,
    Settings,
    Shapes,
    SprayCan,
    TriangleAlert,
    Type,
    Redo2,
    Undo2,
    X,
    ZoomIn,
    ZoomOut,
  } from "@lucide/svelte";

  import { capture, settingsStore } from "#lib/captureOrchestration.svelte.ts";
  import { CAPTURE_DELAYS } from "#lib/settingsState.svelte.ts";
  import { statusLine } from "#lib/statusLine.svelte.ts";
  import { logError } from "#lib/diagnosticsLog.ts";
  import { dragPreviewDataUrl } from "#lib/dragPreview.ts";
  import { captureFileName } from "#lib/documentStore.svelte.ts";
  import { editor, recentThumbnailUrl, type RecentCapture, type Tool } from "#lib/editor.svelte.ts";
  import { confirmDiscard } from "#lib/editorCommands.ts";
  import { unlockCaptureSound } from "#lib/captureSound.ts";
  import { RecentList } from "#lib/recentList.svelte.ts";
  import { trayRecentEntries, trayRecents } from "#lib/trayRecents.ts";
  import { update } from "#lib/updateState.svelte.ts";
  import { imageImport, OPEN_FILE_TYPES } from "#lib/imageImport.svelte.ts";
  import { qrReader } from "#lib/qrReader.svelte.ts";
  import { textReader } from "#lib/textReader.svelte.ts";
  import { listenForExit } from "#lib/shutdown.ts";
  import { suppressMiddleClickAutoscroll, targetIsEditable } from "#lib/domUtils.ts";
  import "#lib/theme.css";
  import "#lib/overlay.css";
  import EditableCopyPanel from "../lib/EditableCopyPanel.svelte";
  import EditorStage from "../lib/EditorStage.svelte";
  import SettingsPanel from "../lib/SettingsPanel.svelte";
  import ToolProperties from "../lib/ToolProperties.svelte";

  type ToolDescriptor = {
    id: Tool;
    label: string;
    icon: typeof MousePointer2;
  };

  const tools: ToolDescriptor[] = [
    { id: "select", label: "Select", icon: MousePointer2 },
    { id: "region", label: "Rectangular selection", icon: Scan },
    { id: "hand", label: "Hand (pan — or hold Space / middle-drag)", icon: Hand },
    { id: "crop", label: "Crop", icon: Crop },
    { id: "cut", label: "Cut", icon: Scissors },
    { id: "pen", label: "Pen", icon: PenLine },
    { id: "arrow", label: "Arrow", icon: ArrowUpRight },
    { id: "shape", label: "Shape", icon: Shapes },
    { id: "text", label: "Text", icon: Type },
    { id: "step", label: "Step number", icon: ListOrdered },
    { id: "highlight", label: "Highlight", icon: Highlighter },
    { id: "blur", label: "Blur", icon: Blend },
    { id: "pixelate", label: "Pixelate", icon: Grid3x3 },
    { id: "erase", label: "Eraser (remove annotations)", icon: Eraser },
    { id: "erase-area", label: "Erase area (erase the screenshot)", icon: SprayCan },
    { id: "color", label: "Color picker", icon: Pipette },
  ];

  // Right-click menu for Recent captures. Built inline (the app pulls in no
  // context-menu library) and anchored at the pointer; a full-screen backdrop
  // dismisses it on the next click. Opening it also suppresses the webview's
  // native menu, whose generic "Save as" would otherwise offer to save the
  // thumbnail's surrounding markup as HTML rather than the image.
  // The context menu's targets are the right-clicked capture, or — when that
  // capture is part of an active multi-selection — every selected capture.
  let recentMenu = $state<{
    x: number;
    y: number;
    targets: RecentCapture[];
  } | null>(null);
  let recentMenuEl = $state<HTMLDivElement | null>(null);

  // Multi-selection in the Recent list. Keyed the same way as the {#each} block
  // (documentId, falling back to path) so a key survives a capture being
  // re-listed. `selectionAnchorKey` is the pivot for SHIFT range-selection —
  // stored as a key, not an index, so it stays correct when `recentCaptures`
  // reorders (a new capture is prepended) or shrinks (a tab closes) mid-
  // selection. A selected capture that a search hides stays selected and comes
  // back with it, but until then no action touches it: the menu, a drag and a
  // SHIFT range work on `recents.shown`. Plain clicks clear the set and open a capture as before;
  // CTRL/SHIFT clicks build a selection without opening, so the right-click menu
  // can act on the group.
  let selectedKeys = $state<Set<string>>(new Set());
  let selectionAnchorKey = $state<string | null>(null);

  const recents = new RecentList(() => editor.recentCaptures);
  $effect(() => recents.noticeNewCapture());
  const hiddenSelected = $derived.by(() => {
    if (selectedKeys.size === 0) return 0;
    const shown = recents.shown.filter(isRecentSelected).length;
    return editor.recentCaptures.filter(isRecentSelected).length - shown;
  });
  let recentsEl = $state<HTMLElement | null>(null);

  let openFilesInput = $state<HTMLInputElement | null>(null);

  function handleOpenFiles(event: Event & { currentTarget: HTMLInputElement }) {
    const files = [...(event.currentTarget.files ?? [])];
    // The same file again is no change of the field.
    event.currentTarget.value = "";
    void imageImport.openFiles(files);
  }

  // The button moves down or goes away, so the focus goes to the first new card.
  async function showMoreRecents() {
    const first = recents.shown.length;
    recents.showMore();
    await tick();
    recentsEl?.querySelectorAll<HTMLButtonElement>(".recent-item")[first]?.focus();
  }

  function handleSearchKeydown(event: KeyboardEvent) {
    if (event.key !== "Escape" || recents.query === "") return;
    event.preventDefault();
    event.stopPropagation();
    recents.query = "";
  }

  function recentKey(recent: RecentCapture): string {
    return recent.documentId ?? recent.path;
  }

  function isRecentSelected(recent: RecentCapture): boolean {
    return selectedKeys.has(recentKey(recent));
  }

  function handleRecentClick(event: MouseEvent, recent: RecentCapture, index: number) {
    if (event.detail && recentPress?.dragged) return;
    if (event.shiftKey && selectionAnchorKey !== null) {
      // Range-select from the anchor to here. Resolve the anchor key to its
      // current index now (the list may have changed since it was set); if it's
      // gone, fall back to anchoring on the clicked item. Leave the anchor key
      // put so the user can grow/shrink the range with further SHIFT clicks.
      const anchorIndex = recents.shown.findIndex((item) => recentKey(item) === selectionAnchorKey);
      const from = anchorIndex >= 0 ? anchorIndex : index;
      const lo = Math.min(from, index);
      const hi = Math.max(from, index);
      const next = new Set<string>();
      for (let i = lo; i <= hi; i += 1) {
        const item = recents.shown[i];
        if (item) next.add(recentKey(item));
      }
      selectedKeys = next;
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      // Toggle this item in the selection without opening it.
      const next = new Set(selectedKeys);
      const key = recentKey(recent);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      selectedKeys = next;
      selectionAnchorKey = key;
      return;
    }
    openRecent(recent);
  }

  // A plain click, or an entry of the tray menu: drop any multi-selection and
  // open the capture.
  function openRecent(recent: RecentCapture) {
    selectedKeys = new Set();
    selectionAnchorKey = recentKey(recent);
    editor.openCapture(recent);
  }

  function openFromTray(recent: RecentCapture | null) {
    if (recent) openRecent(recent);
    else statusLine.set("This capture is no longer in the Recent list.");
  }

  let preparingRecentDrag = $state(false);
  let recentPress: {
    id: number;
    x: number;
    y: number;
    dragged: boolean;
    controller: AbortController;
  } | null = null;

  function beginRecentPress(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    const card = event.currentTarget as HTMLButtonElement;
    recentPress?.controller.abort();
    preparingRecentDrag = false;
    recentPress = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dragged: false,
      controller: new AbortController(),
    };
    card.setPointerCapture(event.pointerId);
  }

  function endRecentPress(event: PointerEvent) {
    if (recentPress?.id !== event.pointerId) return;
    recentPress.controller.abort();
    preparingRecentDrag = false;
  }

  // Let the OS own the only drag session. Starting it from HTML dragstart can
  // collide with WebKit's own session, even when that event is cancelled.
  async function moveRecentPress(event: PointerEvent, recent: RecentCapture) {
    const press = recentPress;
    if (!press || press.id !== event.pointerId || press.dragged || press.controller.signal.aborted)
      return;
    if (!(event.buttons & 1)) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
    press.dragged = true;
    const targets = isRecentSelected(recent) ? recents.shown.filter(isRecentSelected) : [recent];
    const card = event.currentTarget as HTMLButtonElement;
    const preview = dragPreviewDataUrl(card.querySelector("img"));
    preparingRecentDrag = true;
    const error = await editor.dragCaptures(targets, preview, press.controller.signal);
    if (recentPress === press) {
      preparingRecentDrag = false;
      if (error) statusLine.set(error);
    }
  }

  // Middle-click a Recent card to close it — the universal tab gesture (browsers,
  // VS Code, terminals). It's an accelerator layered on the visible X button, so
  // it routes through handleCloseRecent and keeps the dirty-document guard. The
  // matching mousedown preventDefault kills the webview's autoscroll puck that a
  // middle-press would otherwise pop up.
  function handleRecentAuxClick(event: MouseEvent, recent: RecentCapture) {
    if (event.button !== 1) return;
    event.preventDefault();
    void handleCloseRecent(recent);
  }

  // Gap kept between the menu and the viewport edge when it has to be pulled
  // back on-screen.
  const RECENT_MENU_MARGIN = 8;

  async function openRecentMenu(event: MouseEvent, recent: RecentCapture) {
    event.preventDefault();
    // Right-clicking a member of the multi-selection acts on the whole group;
    // right-clicking anything else acts on just that capture (and doesn't alter
    // the current selection).
    const selected = recents.shown.filter(isRecentSelected);
    const targets = selected.length > 1 && isRecentSelected(recent) ? selected : [recent];
    // Open at the pointer, then pull the menu back on-screen once it exists and
    // can be measured — the last Recent item sits near the viewport bottom, so
    // a menu opened there would otherwise hang off the edge. Measuring rather
    // than assuming a size is what keeps the clamp honest: the item list is
    // conditional (a multi-selection menu is one row, a single capture four)
    // and the row height comes out of the stylesheet, so any hard-coded
    // estimate goes stale the next time either changes, silently and only for
    // right-clicks near an edge. `tick()` resolves after the DOM update but
    // before the browser paints, so the corrected position is the first one
    // ever drawn.
    recentMenu = { x: event.clientX, y: event.clientY, targets };
    await tick();
    const el = recentMenuEl;
    const menu = recentMenu;
    if (!el || !menu) return;
    const maxX = window.innerWidth - el.offsetWidth - RECENT_MENU_MARGIN;
    const maxY = window.innerHeight - el.offsetHeight - RECENT_MENU_MARGIN;
    recentMenu = {
      ...menu,
      x: Math.max(RECENT_MENU_MARGIN, Math.min(menu.x, maxX)),
      y: Math.max(RECENT_MENU_MARGIN, Math.min(menu.y, maxY)),
    };
  }

  function closeRecentMenu() {
    recentMenu = null;
  }

  async function handleRevealRecent() {
    const recent = recentMenu?.targets[0];
    closeRecentMenu();
    if (!recent) return;
    const error = await editor.revealCapture(recent);
    if (error) statusLine.set(error);
  }

  async function handleSaveRecent() {
    const recent = recentMenu?.targets[0];
    closeRecentMenu();
    if (!recent) return;
    const error = await editor.exportRecentCapture(recent);
    if (error) statusLine.set(error);
  }

  // "Save N images as..." for a multi-selection: save every selected capture
  // into one chosen folder. Always surfaces the batch result (count / failures);
  // the single-image path stays quiet on success.
  async function handleSaveSelected() {
    const targets = recentMenu?.targets ?? [];
    closeRecentMenu();
    if (targets.length === 0) return;
    const message = await editor.exportRecentCaptures(targets);
    if (message) statusLine.set(message);
  }

  async function handleCopyRecentImage() {
    const recent = recentMenu?.targets[0];
    closeRecentMenu();
    if (!recent) return;
    const error = await editor.copyCaptureImage(recent);
    statusLine.set(error ?? "Copied image to clipboard.");
  }

  async function handleCopyRecentPath() {
    const recent = recentMenu?.targets[0];
    closeRecentMenu();
    if (!recent) return;
    const error = await editor.copyCapturePath(recent);
    statusLine.set(error ?? "Copied path to the annotated image.");
  }

  // Close a Recent tab. Closing ends the annotation process and deletes the
  // document, so a tab carrying annotation work asks for confirmation first
  // (clean captures close without prompting — they're throwaway by default).
  async function handleCloseRecent(recent: RecentCapture) {
    if (editor.isDocumentDirty(recent)) {
      let confirmed: boolean;
      try {
        confirmed = await confirmDiscard(
          `"${recent.title}" has annotations. Discard them and remove this screenshot?`,
        );
      } catch (error) {
        // No answer is not consent: keep the document. Both callers fire this
        // without awaiting it, so the failure has to be handled here.
        logError("Could not ask before closing a capture", error);
        statusLine.set("Could not ask for confirmation, so the screenshot was kept.");
        return;
      }
      if (!confirmed) return;
    }
    editor.closeDocument(recent);
  }

  function selectTool(id: Tool) {
    if (editor.activeTool === "region" && id !== "region") editor.cancelRegion();
    if (editor.activeTool === "color" && id !== "color") {
      editor.clearColorSample();
    }
    editor.activeTool = id;
  }

  async function handleExport() {
    const error = await editor.exportCapture();
    if (error) statusLine.set(error);
  }

  // The copy itself takes a few milliseconds, so "Copying..." is gone before
  // it can be read and the button looked as if nothing had happened. After a
  // successful copy the button therefore says so for a moment. Long enough to
  // notice with the eyes elsewhere, short enough that a second copy right
  // after does not meet a stale confirmation.
  const COPIED_FEEDBACK_MS = 1600;
  let copyConfirmed = $state(false);
  let copyConfirmedTimer: ReturnType<typeof setTimeout> | null = null;

  function clearCopyConfirmed() {
    if (copyConfirmedTimer) clearTimeout(copyConfirmedTimer);
    copyConfirmedTimer = null;
    copyConfirmed = false;
  }

  async function handleCopy() {
    if (editor.clipboardBusy) return;
    clearCopyConfirmed();
    const error = await editor.copyToClipboard();
    statusLine.set(error ?? "Copied to clipboard.");
    // A failure is reported in the status line only: the button must never
    // confirm a copy that did not happen.
    if (error) return;
    copyConfirmed = true;
    copyConfirmedTimer = setTimeout(clearCopyConfirmed, COPIED_FEEDBACK_MS);
  }

  function handleFitZoom() {
    // setFitZoom already recomputes fitZoom and snaps zoom to it; no need to
    // call refreshFitZoom first (it would just rebuild the document twice).
    editor.setFitZoom();
  }

  // True when the event originated inside an editable field (the annotation
  // text input, a settings field, etc.). Every keyboard shortcut sub-handler
  // below MUST call this and bail when true, so typing never triggers a
  // shortcut; the Escape handlers in handleKeydown are the deliberate exception
  // (cancel/commit must work while editing). Also reused by the context-menu
  // suppressor. Event-to-EventTarget adapter over the shared predicate in
  // domUtils.ts (also used by EditorStage.svelte) — one implementation, so it
  // can't drift between the two call sites.
  function eventTargetIsEditable(event: Event): boolean {
    return targetIsEditable(event.target);
  }

  function handleZoomShortcut(event: KeyboardEvent): boolean {
    if (!editor.document || !(event.ctrlKey || event.metaKey)) return false;
    if (eventTargetIsEditable(event)) return false;
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      editor.setEditorZoom(editor.document.zoom * 1.1);
      return true;
    }
    if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      editor.setEditorZoom(editor.document.zoom / 1.1);
      return true;
    }
    if (event.key === "0") {
      event.preventDefault();
      handleFitZoom();
      return true;
    }
    return false;
  }

  // Works without an open document: the clipboard image becomes one. A held key
  // is one paste, not a row of documents.
  function handlePasteShortcut(event: KeyboardEvent): boolean {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return false;
    if (event.key.toLowerCase() !== "v" || eventTargetIsEditable(event)) return false;
    event.preventDefault();
    if (!event.repeat) void imageImport.paste();
    return true;
  }

  function handleCopyShortcut(event: KeyboardEvent): boolean {
    if (!editor.document || !(event.ctrlKey || event.metaKey)) return false;
    if (event.shiftKey || event.altKey) return false;
    if (eventTargetIsEditable(event)) return false;
    const key = event.key.toLowerCase();
    if (key === "x" && editor.activeTool === "region" && editor.regionRect) {
      event.preventDefault();
      if (editor.clipboardBusy) return true;
      void editor
        .copyRegion(true)
        .then((error) => statusLine.set(error ?? "Selection cut. Paste to place it."));
      return true;
    }
    if (key !== "c") return false;
    // Keep the native copy action for selected text (e.g. part of a QR result or
    // of a text that was read).
    // Consume this shortcut so the capture fallback cannot claim it either.
    if (window.getSelection()?.isCollapsed === false) return true;
    event.preventDefault();
    void handleCopy();
    return true;
  }

  function handleHistoryShortcut(event: KeyboardEvent): boolean {
    if (!(event.ctrlKey || event.metaKey)) return false;
    if (eventTargetIsEditable(event)) return false;
    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      editor.undo();
      return true;
    }
    if ((key === "z" && event.shiftKey) || key === "y") {
      event.preventDefault();
      editor.redo();
      return true;
    }
    return false;
  }

  function handleOrderShortcut(event: KeyboardEvent): boolean {
    if (!(event.ctrlKey || event.metaKey)) return false;
    if (eventTargetIsEditable(event)) return false;
    if (editor.activeTool !== "select" || editor.selectedAnnotationId === null) return false;
    if (event.code === "BracketRight") {
      event.preventDefault();
      if (event.shiftKey) editor.bringSelectedToFront();
      else editor.bringSelectedForward();
      return true;
    }
    if (event.code === "BracketLeft") {
      event.preventDefault();
      if (event.shiftKey) editor.sendSelectedToBack();
      else editor.sendSelectedBackward();
      return true;
    }
    return false;
  }

  // Enter opens the selected text, as a double-click does. Only from the stage or
  // with nothing focused: on a button Enter has to press it. Not while the key is
  // held, because the Enter that ends an edit would open the text again.
  function handleEditTextShortcut(event: KeyboardEvent): boolean {
    if (event.key !== "Enter" || event.repeat || event.isComposing) return false;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    if (event.target !== document.body && event.target !== window) return false;
    if (!editor.editSelectedText()) return false;
    event.preventDefault();
    return true;
  }

  // Dispatch order is intentional: Escape (menu → gesture) and Delete run first
  // and unconditionally; the remaining shortcut handlers are tried in priority
  // order and each returns true once it consumes the event. Every handler below
  // Escape must guard with eventTargetIsEditable so typing in a field can't
  // trigger a shortcut (Escape is the deliberate exception — it must cancel
  // while editing).
  function handleKeydown(event: KeyboardEvent) {
    if (capture.showRecordingIntro) return;
    if (event.key === "Escape" && recentMenu) {
      closeRecentMenu();
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && editor.cancelActiveGesture()) {
      event.preventDefault();
      return;
    }
    if (
      (event.key === "Delete" || event.key === "Backspace") &&
      editor.activeTool === "select" &&
      editor.selectedAnnotationId !== null
    ) {
      if (!eventTargetIsEditable(event)) {
        event.preventDefault();
        editor.deleteSelectedAnnotation();
        return;
      }
    }
    if (handlePasteShortcut(event)) return;
    if (handleCopyShortcut(event)) return;
    if (handleHistoryShortcut(event)) return;
    if (handleOrderShortcut(event)) return;
    if (handleEditTextShortcut(event)) return;
    if (handleZoomShortcut(event)) return;
    // Don't let the capture fallback fire while focus is in a text field /
    // shortcut recorder, matching the editable guard the handlers above use.
    if (!eventTargetIsEditable(event) && capture.handleFallbackShortcut(event)) return;
  }

  // Suppress the webview's native right-click menu app-wide. Its generic
  // "Reload / Save as" entries are meaningless in a desktop app (and "Save as"
  // offers to save the page markup as HTML). Editable fields keep their native
  // menu so copy/paste/select-all still work; the Recent list opens its own
  // menu via openRecentMenu, which preventDefaults before this listener runs.
  function suppressNativeContextMenu(event: MouseEvent) {
    if (!eventTargetIsEditable(event)) event.preventDefault();
  }

  $effect(() => update.scheduleStartupCheck(settingsStore));
  $effect(() => void trayRecents.show(trayRecentEntries(editor.recentCaptures)));

  function showRecordingIntro(dialog: HTMLDialogElement) {
    dialog.showModal();
  }

  onMount(() => {
    window.addEventListener("keydown", handleKeydown);
    window.addEventListener("contextmenu", suppressNativeContextMenu);
    const teardownImageDrop = imageImport.listen(window);
    // Unlock the audio context on the first user gesture *after* the sound is
    // enabled, so a later background-hotkey capture can play it. Users who never
    // enable the sound never spin up an AudioContext. Persistent (not `once`) so
    // it still fires once the persisted setting finishes loading.
    const maybeUnlock = () => {
      if (!settingsStore.settings.playCaptureSound) return;
      unlockCaptureSound();
      window.removeEventListener("pointerdown", maybeUnlock);
      window.removeEventListener("keydown", maybeUnlock);
    };
    window.addEventListener("pointerdown", maybeUnlock);
    window.addEventListener("keydown", maybeUnlock);
    editor.setupResize();
    void textReader.checkAvailable();
    // Repopulate the Recent strip from persisted annotation documents (the editor
    // opens empty; clicking a tab loads that document with its saved annotations).
    const teardownDocuments = imageImport.listenForDocuments(editor.loadPersistedDocuments());
    const teardownCapture = capture.setup();
    // Resolves the running version and whether this launch follows an update —
    // the latter changes what the Screen Recording notice tells the user to do.
    void update.loadTransition();
    const teardownTrayChecks = update.listenForTrayChecks();
    const teardownTrayRecents = trayRecents.listen(() => editor.recentCaptures, openFromTray);
    // Quit is held until the debounced document save has landed — without this
    // an annotation drawn within 500ms of quitting dies with the process.
    const teardownExit = listenForExit(() => editor.flushPendingSave());
    // Same flush before an update is installed: on Windows the installer ends
    // the process without the exit handshake.
    update.flushBeforeInstall(() => editor.flushPendingSave());

    return () => {
      clearCopyConfirmed();
      window.removeEventListener("keydown", handleKeydown);
      window.removeEventListener("contextmenu", suppressNativeContextMenu);
      window.removeEventListener("pointerdown", maybeUnlock);
      window.removeEventListener("keydown", maybeUnlock);
      teardownDocuments();
      teardownImageDrop();
      editor.teardownResize();
      teardownCapture();
      teardownTrayChecks();
      teardownTrayRecents();
      teardownExit();
    };
  });
</script>

<svelte:window
  onpointerup={endRecentPress}
  onpointercancel={endRecentPress}
  onblur={() => recentPress?.controller.abort()}
/>

<svelte:head>
  <title>ScreenPick</title>
</svelte:head>

<main class="app-shell">
  <aside class="capture-panel" aria-label="Capture modes">
    <div class="brand">
      <div class="brand-mark">
        <Scissors size={22} strokeWidth={2.4} />
      </div>
      <div>
        <h1>ScreenPick</h1>
        <span>{capture.status} • {settingsStore.shortcutStatus}</span>
      </div>
    </div>

    {#if capture.showRecordingIntro}
      <dialog
        class="recording-intro"
        aria-labelledby="recording-title"
        {@attach showRecordingIntro}
        oncancel={() => capture.finishRecordingIntro()}
      >
        <h2 id="recording-title">Before your first screenshot</h2>
        <p>
          macOS calls the permission to take screenshots Screen Recording. ScreenPick needs it to
          capture your screen or a window. You can open and edit pictures without it.
        </p>
        <p>
          Enable ScreenPick in Privacy &amp; Security &gt; Screen &amp; System Audio Recording. If
          ScreenPick is missing, use the + button to add it.
        </p>
        <button
          type="button"
          class="notice-action"
          onclick={() => {
            capture.finishRecordingIntro();
            void capture.openScreenRecordingSettings();
          }}
        >
          Open Screen Recording settings
        </button>
        <button type="button" onclick={() => capture.finishRecordingIntro()}>Later</button>
      </dialog>
    {:else if capture.showScreenRecordingNotice}
      <div class="permission-notice" role="alert">
        <div class="notice-header">
          <TriangleAlert size={16} />
          <span>Screen Recording is off</span>
          <button
            type="button"
            aria-label="Dismiss Screen Recording notice"
            onclick={() => capture.dismissScreenRecordingNotice()}
          >
            <X size={14} />
          </button>
        </div>
        <p>
          Enable ScreenPick under Privacy &amp; Security &gt; Screen &amp; System Audio Recording,
          then relaunch ScreenPick if captures still don't work.
        </p>
        {#if update.justUpdated}
          <p>If ScreenPick is already enabled, remove it from the list and add it again.</p>
        {/if}
        <button
          type="button"
          class="notice-action"
          onclick={() => void capture.openScreenRecordingSettings()}
        >
          Open Screen Recording settings
        </button>
      </div>
    {/if}

    {#if update.showBanner}
      <div class="update-notice" role="status">
        <div class="notice-header">
          <Download size={16} />
          <span>
            {#if update.phase.kind === "available"}
              Version {update.phase.version} is available
            {:else if update.phase.kind === "downloading"}
              Downloading {update.phase.version}
            {:else if update.phase.kind === "installing"}
              Installing {update.phase.version}
            {:else}
              Update failed
            {/if}
          </span>
          <button type="button" aria-label="Dismiss update notice" onclick={() => update.dismiss()}>
            <X size={14} />
          </button>
        </div>

        {#if update.phase.kind === "available"}
          <button
            type="button"
            class="notice-action"
            onclick={() => void update.installAndRestart()}
          >
            Install and restart
          </button>
          <button type="button" class="notice-link" onclick={() => void update.openReleases()}>
            Release notes
          </button>
        {:else if update.phase.kind === "downloading"}
          <!-- `total` is null until the Started event lands, and some servers
               omit the content length entirely — fall back to an indeterminate
               bar rather than showing a bogus 0%. -->
          <progress
            class="update-progress"
            max={update.phase.total ?? undefined}
            value={update.phase.total === null ? undefined : update.phase.downloaded}
          ></progress>
        {:else if update.phase.kind === "error"}
          <p>{update.phase.message}</p>
          <button type="button" class="notice-link" onclick={() => void update.openReleases()}>
            Download from GitHub
          </button>
        {/if}
      </div>
    {/if}

    {#if qrReader.result}
      <!-- Shares the informational look of the update notice. -->
      <div class="update-notice qr-notice" role="status">
        <div class="notice-header">
          <QrCode size={16} />
          <span>
            {#if qrReader.result.codes.length === 0}
              No QR code found
            {:else if qrReader.result.codes.length === 1}
              QR code
            {:else}
              {qrReader.result.codes.length} QR codes
            {/if}
          </span>
          <button type="button" aria-label="Dismiss QR result" onclick={() => qrReader.dismiss()}>
            <X size={14} />
          </button>
        </div>
        {#if qrReader.result.codes.length === 0}
          <p>
            Nothing readable as a QR code in the selected area. Select the whole code, including its
            corner squares.
          </p>
        {/if}
        {#each qrReader.result.codes as code, codeIndex (codeIndex)}
          <div class="qr-code">
            <p class="qr-text">{code.text}</p>
            <div class="qr-actions">
              {#if code.isUrl}
                <button
                  type="button"
                  class="notice-action"
                  onclick={() => void qrReader.openUrl(code)}
                >
                  Open link
                </button>
              {/if}
              <button
                type="button"
                class="notice-link"
                onclick={() => void qrReader.copyText(code)}
              >
                Copy
              </button>
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if textReader.result !== null}
      <div class="update-notice qr-notice" role="status">
        <div class="notice-header">
          <ScanText size={16} />
          <span>{textReader.result ? "Text" : "No text found"}</span>
          <button type="button" aria-label="Dismiss text" onclick={() => textReader.dismiss()}>
            <X size={14} />
          </button>
        </div>
        {#if textReader.result}
          <div class="qr-code">
            <p class="qr-text">{textReader.result}</p>
            <div class="qr-actions">
              <button type="button" class="notice-link" onclick={() => void textReader.copy()}>
                Copy
              </button>
            </div>
          </div>
        {:else}
          <p>Very small or handwritten text is often not recognized.</p>
        {/if}
      </div>
    {/if}

    <div class="capture-list">
      <!-- "screen-pick" is a hotkey-only mode (its own accelerator opens the
           display picker); the Screen button already opens the picker on click,
           so a separate button would be redundant. It still appears in the
           shortcut editor for rebinding. -->
      {#each capture.captureModes.filter((mode) => mode.id !== "screen-pick") as mode (mode.id)}
        {@const cancels = mode.id === "screen-delay" && capture.countdownRunning}
        {@const accelerator = capture.activeAccelerator(mode)}
        <button
          class:active={capture.activeCapture === mode.id}
          type="button"
          disabled={capture.capturePending && !cancels}
          onclick={() => void capture.requestCapture(mode.id, "button")}
        >
          <span>{cancels ? "Cancel countdown" : mode.label}</span>
          <!-- A mode without a default shortcut has none to miss. -->
          {#if accelerator !== null || mode.accelerators.length > 0}
            <kbd>{settingsStore.formatShortcut(accelerator)}</kbd>
          {/if}
        </button>
        {#if mode.id === "screen-delay"}
          <div class="delay-choice" role="radiogroup" aria-label="Delay before the capture">
            {#each CAPTURE_DELAYS as seconds (seconds)}
              <label>
                <input
                  type="radio"
                  name="capture-delay"
                  value={seconds}
                  checked={settingsStore.settings.captureDelaySeconds === seconds}
                  disabled={capture.capturePending}
                  onchange={() => void settingsStore.setCaptureDelay(seconds)}
                />
                {seconds} s
              </label>
            {/each}
          </div>
        {/if}
      {/each}
    </div>

    {#if import.meta.env.VITE_SCROLL_CAPTURE === "1"}
      <div class="capture-list">
        <button
          type="button"
          disabled={capture.capturePending && !capture.scrolling}
          onclick={() => void capture.requestCapture("region", "button", true)}
        >
          {capture.scrolling ? "Stop scrolling capture" : "Scrolling region (beta)"}
        </button>
        <small>
          Exclude fixed headers and scrollbars. Scroll down slowly within 5 seconds. If rows light
          up under the pointer, keep it beside the region. Pause for 2 seconds or use the Region
          shortcut to finish.
        </small>
      </div>
    {/if}

    {#if capture.failedShortcuts.length > 0}
      <div class="shortcut-conflicts" aria-label="Shortcut registration failures">
        <div class="conflicts-header">
          <TriangleAlert size={16} />
          <span>Shortcut conflicts</span>
          <button
            type="button"
            aria-label="Dismiss shortcut conflict notice"
            onclick={() => capture.dismissShortcutConflicts()}
          >
            <X size={14} />
          </button>
        </div>
        <ul>
          {#each capture.failedShortcuts as failure (settingsStore.statusKey(failure))}
            <li>
              <kbd>{settingsStore.formatShortcut(failure.accelerator)}</kbd>
              <span class="conflict-mode">{failure.mode}</span>
              <span class="conflict-error" title={failure.error ?? "Unknown error"}>
                {settingsStore.friendlyShortcutError(failure.error)}
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <button
      type="button"
      class="settings-toggle"
      class:active={capture.settingsPanelOpen}
      onclick={() => capture.toggleSettingsPanel()}
    >
      <Settings size={16} />
      <span>Settings</span>
    </button>

    {#if capture.settingsPanelOpen}
      <SettingsPanel />
    {/if}

    <section class="recents" aria-label="Recent captures" bind:this={recentsEl}>
      <div class="section-heading">
        <h2>Recent</h2>
        <small role="status">
          {#if recents.searching}{recents.found.length} of {recents.total}{/if}
        </small>
        <!-- A file input hands over the content of the chosen files, as a drop
             does. The dialog of the plugin would give paths. -->
        <button
          type="button"
          class="open-files"
          title="Open images or ScreenPick documents"
          onclick={() => openFilesInput?.click()}
        >
          <FolderOpen size={14} /> Open
        </button>
        <input
          type="file"
          multiple
          hidden
          accept={OPEN_FILE_TYPES}
          bind:this={openFilesInput}
          onchange={handleOpenFiles}
        />
      </div>
      {#if recents.searchable}
        <input
          class="recent-search"
          type="search"
          placeholder="Title or file name"
          aria-label="Search recent captures"
          autocomplete="off"
          spellcheck="false"
          bind:value={() => recents.query, (query) => (recents.query = query)}
          onkeydown={handleSearchKeydown}
        />
      {/if}
      {#if hiddenSelected > 0}
        <small class="hidden-selected">{hiddenSelected} selected, not shown</small>
      {/if}
      {#each recents.shown as recent, recentIndex (recentKey(recent))}
        <div class="recent-row">
          <button
            type="button"
            class="recent-item"
            class:active={editor.currentCapture != null &&
              recentKey(editor.currentCapture) === recentKey(recent)}
            class:selected={isRecentSelected(recent)}
            title={[recent.title, captureFileName(recent)].filter(Boolean).join("\n")}
            onclick={(event) => handleRecentClick(event, recent, recentIndex)}
            onpointerdown={beginRecentPress}
            onpointermove={(event) => moveRecentPress(event, recent)}
            onlostpointercapture={endRecentPress}
            use:suppressMiddleClickAutoscroll
            onauxclick={(event) => handleRecentAuxClick(event, recent)}
            oncontextmenu={(event) => void openRecentMenu(event, recent)}
          >
            <span class="thumb">
              <!-- crossorigin: the drag preview reads this image back from a
                   canvas (dragPreview.ts), which a plain asset image taints. -->
              <img
                draggable="false"
                src={recentThumbnailUrl(recent)}
                alt=""
                crossorigin="anonymous"
                loading="lazy"
                decoding="async"
              />
            </span>
            <span>
              <strong>{recent.title}</strong>
              <small>{recent.width} × {recent.height}{recent.dirty ? " • edited" : ""}</small>
            </span>
          </button>
          {#if recent.dirty}
            <span class="dirty-dot" title="Has annotations — baked into the copied/exported image"
            ></span>
          {/if}
          <button
            type="button"
            class="recent-close"
            aria-label="Close {recent.title}"
            title="Close"
            onclick={() => handleCloseRecent(recent)}
          >
            <X size={13} />
          </button>
        </div>
      {:else}
        <div class="empty-recents">
          <Image size={18} />
          <span>{recents.searching ? "No capture found" : "No captures yet"}</span>
        </div>
      {/each}
      {#if recents.next > 0}
        <button type="button" class="more-recents" onclick={showMoreRecents}>
          Show {recents.next} more
        </button>
      {/if}
    </section>
  </aside>

  <section class="workspace" aria-label="Editor workspace">
    <header class="topbar">
      <div class="document-title">
        <strong>{editor.document?.capture.title ?? "Untitled capture"}</strong>
        {#if editor.document}
          <span>
            PNG • {Math.round(editor.document.zoom * 100)}% •
            {editor.document.capture.width} × {editor.document.capture.height}
          </span>
        {/if}
      </div>
      <div class="window-actions">
        <button
          type="button"
          aria-label="Undo"
          title="Undo"
          disabled={!editor.canUndo}
          onclick={() => editor.undo()}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          aria-label="Redo"
          title="Redo"
          disabled={!editor.canRedo}
          onclick={() => editor.redo()}
        >
          <Redo2 size={17} />
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          disabled={!editor.document}
          onclick={() => editor.setEditorZoom((editor.document?.zoom ?? 1) - 0.1)}
        >
          <ZoomOut size={17} />
        </button>
        <button
          type="button"
          disabled={!editor.document}
          onclick={handleFitZoom}
          title="Fit to window"
        >
          <Maximize size={17} /> <span class="action-label secondary">Fit</span>
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          disabled={!editor.document}
          onclick={() => editor.setEditorZoom((editor.document?.zoom ?? 1) + 0.1)}
        >
          <ZoomIn size={17} />
        </button>
        <button
          type="button"
          disabled={!editor.document || qrReader.readPending}
          onclick={() => editor.document && void qrReader.readCapture(editor.document.capture.path)}
          title="Read QR codes in this capture"
        >
          <QrCode size={17} /> <span class="action-label reader">Read QR</span>
        </button>
        {#if textReader.available}
          <button
            type="button"
            disabled={!editor.document || textReader.pending}
            onclick={() => void textReader.read(() => editor.exportedPicture())}
            title="Copy the text in this screenshot, or in the selection"
          >
            <ScanText size={17} /> <span class="action-label reader">Read text</span>
          </button>
        {/if}
        <button
          type="button"
          class:confirmed={copyConfirmed}
          disabled={!editor.document || editor.clipboardBusy}
          onclick={handleCopy}
          title="Copy to clipboard"
        >
          {#if copyConfirmed}
            <Check size={17} />
          {:else}
            <ClipboardCopy size={17} />
          {/if}
          <span class="swap-label action-label">
            <span class="swap-sizer" aria-hidden="true">Copying...</span>
            <span>{editor.clipboardBusy ? "Copying..." : copyConfirmed ? "Copied" : "Copy"}</span>
          </span>
        </button>
        <button
          type="button"
          class="primary"
          disabled={!editor.document || editor.exportPending}
          onclick={handleExport}
          title="Export as PNG"
        >
          <Download size={17} />
          <span class="swap-label action-label">
            <span class="swap-sizer" aria-hidden="true">Exporting...</span>
            <span>{editor.exportPending ? "Exporting..." : "Export"}</span>
          </span>
        </button>
      </div>
    </header>

    <div class="editor-row">
      <nav class="tool-rail" aria-label="Annotation tools">
        {#each tools as tool (tool.id)}
          {@const Icon = tool.icon}
          <button
            class:active={editor.activeTool === tool.id}
            type="button"
            title={tool.label}
            aria-label={tool.label}
            onclick={() => selectTool(tool.id)}
          >
            <Icon size={20} />
          </button>
        {/each}
      </nav>

      <EditorStage />
    </div>
  </section>

  <aside class="properties" aria-label="Tool properties">
    <SettingsResetNotice />
    <ToolProperties />
    {#if editor.document}
      <EditableCopyPanel />
    {/if}
  </aside>

  <footer class="status-bar" aria-live="polite">
    <span class="status-message">
      {preparingRecentDrag ? "Drop the PNG when the drag preview appears." : statusLine.message}
    </span>
    {#if editor.persistError}
      <span class="status-persist-error" title={editor.persistError}>
        <TriangleAlert size={13} /> Not saved: {editor.persistError}
      </span>
    {/if}
    {#if settingsStore.shortcutLog.length > 0}
      <span class="status-shortcuts">{settingsStore.shortcutLog.at(-1)}</span>
    {/if}
  </footer>
</main>

{#if imageImport.dropActive}
  <div class="drop-hint">Drop to open in the editor</div>
{/if}

{#if recentMenu}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="recent-menu-backdrop"
    onpointerdown={closeRecentMenu}
    oncontextmenu={(event) => {
      event.preventDefault();
      closeRecentMenu();
    }}
  ></div>
  <div
    class="recent-menu"
    role="menu"
    bind:this={recentMenuEl}
    style="left: {recentMenu.x}px; top: {recentMenu.y}px;"
  >
    {#if recentMenu.targets.length > 1}
      <button type="button" role="menuitem" onclick={handleSaveSelected}>
        <Download size={15} /> Save {recentMenu.targets.length} images as...
      </button>
    {:else}
      <button type="button" role="menuitem" onclick={handleRevealRecent}>
        <FolderOpen size={15} /> Show in folder
      </button>
      <button type="button" role="menuitem" onclick={handleSaveRecent}>
        <Download size={15} /> Save image as...
      </button>
      <button type="button" role="menuitem" onclick={handleCopyRecentImage}>
        <Copy size={15} /> Copy to clipboard
      </button>
      <button type="button" role="menuitem" onclick={handleCopyRecentPath}>
        <ClipboardCopy size={15} /> Copy path
      </button>
    {/if}
  </div>
{/if}

<style>
  :global(*) {
    box-sizing: border-box;
  }

  :global(body) {
    margin: 0;
    min-width: 980px;
    overflow: hidden;
    color: var(--text);
    background: var(--window);
    font-family:
      Inter,
      ui-sans-serif,
      system-ui,
      -apple-system,
      BlinkMacSystemFont,
      "Segoe UI",
      sans-serif;
    letter-spacing: 0;
    /* Desktop-app feel: chrome text isn't selectable, so Cmd/Ctrl+A doesn't
       "select all" the UI labels/menu items. Re-enabled on editable fields and
       inputs, textareas and contenteditable elements (see the rule below). */
    -webkit-user-select: none;
    user-select: none;
  }

  :global(input),
  :global(textarea),
  :global([contenteditable="true"]) {
    -webkit-user-select: text;
    user-select: text;
  }

  button {
    font: inherit;
  }

  button {
    border: 0;
    cursor: pointer;
  }

  /* Keep button glyphs at their intended size; SVGs are flex children and would
     otherwise squish when their button is compressed in a narrow window. */
  button :global(svg) {
    flex-shrink: 0;
  }

  .app-shell {
    display: grid;
    grid-template-columns: 264px minmax(520px, 1fr) 256px;
    grid-template-rows: minmax(0, 1fr) auto;
    height: 100vh;
    background: var(--window);
  }

  .status-bar {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    height: 26px;
    padding: 0 14px;
    color: var(--text-muted);
    font-size: 12px;
    background: var(--surface);
    border-top: 1px solid var(--border);
  }

  .status-bar .status-message,
  .status-bar .status-shortcuts {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .status-bar .status-shortcuts {
    flex-shrink: 0;
    color: var(--text-muted);
  }

  .status-bar .status-persist-error {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 40%;
    color: var(--danger-text);
  }

  .capture-panel,
  .properties {
    display: flex;
    flex-direction: column;
    gap: 22px;
    padding: 20px;
    background: var(--panel);
    border-color: var(--border);
  }

  .capture-panel {
    border-right: 1px solid var(--border);
    /* Scroll the whole panel when content (incl. the never-auto-evicted dirty
       documents) exceeds the height, so the Recent list stays content-sized and
       anchored — it doesn't stretch/shift as the window is resized. */
    overflow-y: auto;
    min-height: 0;
  }

  .properties {
    min-height: 0;
    overflow-y: auto;
    border-left: 1px solid var(--border);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .brand-mark {
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    color: var(--on-accent);
    background: var(--accent);
    border-radius: 8px;
  }

  h1,
  h2 {
    margin: 0;
  }

  h1 {
    font-size: 18px;
    line-height: 22px;
  }

  h2 {
    font-size: 13px;
    font-weight: 700;
    text-transform: uppercase;
    color: var(--text-muted);
  }

  .brand span,
  .document-title span,
  small {
    color: var(--text-muted);
    font-size: 12px;
  }

  .capture-list,
  .recents,
  .window-actions {
    display: grid;
    gap: 8px;
  }

  .capture-list button,
  .recent-item,
  .window-actions button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-height: 38px;
    padding: 9px 10px;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  /* Same fixed-width-column discipline as the settings card: an auto track
     would be sized to the widest button, so a long accelerator label (macOS
     defaults carry an extra modifier) would push the list past the panel's
     right border. The mode name truncates; the key hint keeps its size. */
  .capture-list {
    grid-template-columns: minmax(0, 1fr);
  }

  .capture-list button {
    min-width: 0;
  }

  .capture-list button > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .capture-list button kbd {
    flex-shrink: 0;
  }

  .delay-choice {
    display: flex;
    gap: 14px;
    padding: 0 10px 4px;
    color: var(--text-muted);
    font-size: 12px;
  }

  .delay-choice label {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .delay-choice input {
    margin: 0;
    accent-color: var(--accent-line);
  }

  .capture-list button:disabled {
    cursor: wait;
    opacity: 0.78;
  }

  /* The mode that is running stays readable among the dimmed ones. */
  .capture-list button.active:disabled {
    opacity: 1;
  }

  .window-actions button:disabled {
    cursor: not-allowed;
    opacity: 0.62;
  }

  .capture-list button.active,
  .tool-rail button.active {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  kbd {
    color: var(--text-muted);
    font-size: 11px;
    line-height: 1;
    background: var(--control-strong);
    border: 1px solid var(--border);
    border-radius: 5px;
    padding: 4px 5px;
  }

  .capture-list button.active kbd {
    color: var(--on-accent);
    background: var(--accent-key);
    border-color: var(--accent-key-border);
  }

  .shortcut-conflicts {
    display: grid;
    gap: 8px;
    padding: 10px;
    background: var(--danger-tint);
    border: 1px solid var(--danger-edge);
    border-radius: 8px;
  }

  .recording-intro {
    max-width: min(26rem, 85vw);
    padding: 1.5rem;
    background: var(--panel);
    color: var(--text);
    border: 0;
    border-radius: 0.75rem;
    line-height: 1.5;
  }

  .recording-intro::backdrop {
    background: var(--shadow);
  }

  .recording-intro h2 {
    margin: 0;
    font-size: 1.2rem;
  }

  .permission-notice {
    display: grid;
    gap: 9px;
    padding: 12px;
    background: var(--danger-tint);
    border: 1px solid var(--danger-edge);
    border-radius: 8px;
  }

  .permission-notice .notice-header {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--danger-text);
    font-size: 12px;
    font-weight: 700;
  }

  .permission-notice .notice-header button {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin-left: auto;
    padding: 0;
    color: var(--danger-text);
    background: transparent;
    border: 0;
    border-radius: 4px;
  }

  .permission-notice .notice-header button:hover {
    background: var(--danger-wash);
  }

  .permission-notice p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 17px;
  }

  /* Informational, not a warning: an available update is good news, so this
     deliberately does not borrow the red of .permission-notice. */
  .update-notice {
    display: grid;
    gap: 9px;
    padding: 12px;
    background: var(--notice);
    border: 1px solid var(--accent-edge);
    border-radius: 8px;
  }

  .update-notice .notice-header {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--accent-text);
    font-size: 12px;
    font-weight: 700;
  }

  .update-notice .notice-header button {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin-left: auto;
    padding: 0;
    color: var(--accent-text);
    background: transparent;
    border: 0;
    border-radius: 4px;
  }

  .update-notice .notice-header button:hover {
    background: var(--accent-wash);
  }

  .update-notice p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 17px;
  }

  .qr-code {
    display: grid;
    gap: 6px;
  }

  /* Decoded text is arbitrary: wrap anything, keep it selectable, and cap a
     long payload so the sidebar stays usable. */
  .update-notice p.qr-text {
    max-height: 120px;
    overflow: auto;
    padding: 6px 8px;
    background: var(--surface);
    border: 1px solid var(--accent-edge);
    border-radius: 6px;
    font-family: ui-monospace, "Cascadia Mono", Menlo, monospace;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    -webkit-user-select: text;
    user-select: text;
  }

  .qr-actions {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .update-progress {
    width: 100%;
    height: 6px;
  }

  .notice-link {
    padding: 0;
    border: 0;
    color: var(--accent-text);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    text-align: center;
    text-decoration: none;
    background: none;
    cursor: pointer;
  }

  .notice-link:hover {
    text-decoration: underline;
  }

  .notice-action {
    min-height: 34px;
    padding: 8px 10px;
    color: var(--on-accent);
    background: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 8px;
    font-size: 12px;
    font-weight: 600;
  }

  .notice-action:hover {
    background: var(--accent-hover);
  }

  .conflicts-header {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--danger-text);
    font-size: 12px;
    font-weight: 700;
  }

  .conflicts-header button {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    margin-left: auto;
    padding: 0;
    color: var(--danger-text);
    background: transparent;
    border: 0;
    border-radius: 4px;
  }

  .conflicts-header button:hover {
    background: var(--danger-wash);
  }

  .shortcut-conflicts ul {
    display: grid;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .shortcut-conflicts li {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: baseline;
    gap: 4px 8px;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 17px;
  }

  .conflict-mode {
    color: var(--text-muted);
    text-transform: capitalize;
  }

  .conflict-error {
    grid-column: 1 / -1;
    color: var(--danger-text);
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .shortcut-conflicts kbd {
    color: var(--text-muted);
    font-size: 10px;
    padding: 2px 4px;
  }

  .recent-item,
  .window-actions button {
    justify-content: flex-start;
  }

  .section-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .section-heading small {
    margin-left: auto;
  }

  .open-files {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-left: 8px;
    padding: 3px 8px;
    color: var(--text-secondary);
    font-size: 11px;
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 6px;
  }

  .recent-search {
    width: 100%;
    min-height: 32px;
    padding: 0 9px;
    color: var(--text);
    font: inherit;
    font-size: 12px;
    background: var(--surface);
    border: 1px solid var(--border-field);
    border-radius: 8px;
  }

  .recent-search::placeholder {
    color: var(--text-muted);
  }

  .hidden-selected {
    display: block;
  }

  .more-recents {
    min-height: 34px;
    color: var(--text-secondary);
    font: inherit;
    font-size: 12px;
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
    cursor: pointer;
  }

  .more-recents:hover {
    color: var(--accent-text);
    background: var(--control-hover);
    border-color: var(--accent-line);
  }

  .recent-row {
    position: relative;
  }

  .recent-item {
    width: 100%;
    text-align: left;
  }

  .recent-item.active {
    border-color: var(--accent-line);
    box-shadow: inset 3px 0 0 var(--accent-line);
  }

  /* Multi-selection (CTRL/SHIFT click) tint. A teal-tinted fill distinguishes
     selected-but-not-open items from the open one's left border, and the two
     can coexist (the open capture may also be in the selection). */
  .recent-item.selected {
    background: var(--accent-tint);
    border-color: var(--accent-line);
  }

  .recent-item.active.selected {
    box-shadow: inset 3px 0 0 var(--accent-line);
  }

  /* Padding so the title/size text never slides under the dot / close button. */
  .recent-row .recent-item {
    padding-right: 30px;
  }

  /* Dirty marker: a teal dot in the top-right, shown when the document carries
     annotation work. Hidden on hover/focus so the close button can take its
     place in the same spot. */
  .dirty-dot {
    position: absolute;
    top: 8px;
    right: 10px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--accent-line);
    pointer-events: none;
  }

  .recent-close {
    position: absolute;
    top: 7px;
    right: 9px;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    color: var(--text-muted);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 6px;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.12s ease;
  }

  .recent-row:hover .dirty-dot,
  .recent-row:focus-within .dirty-dot {
    opacity: 0;
  }

  .recent-row:hover .recent-close,
  .recent-row:focus-within .recent-close {
    opacity: 1;
  }

  .recent-close:hover,
  .recent-close:focus-visible {
    color: var(--danger-text);
    border-color: var(--danger-edge);
    background: var(--danger-tint);
  }

  .recent-item > span:last-child {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .recent-item strong,
  .recent-item small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .recent-menu-backdrop {
    position: fixed;
    inset: 0;
    z-index: 90;
  }

  .recent-menu {
    position: fixed;
    z-index: 91;
    min-width: 180px;
    padding: 4px;
    display: grid;
    gap: 2px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 10px 28px var(--shadow);
  }

  .recent-menu button {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 7px 10px;
    text-align: left;
    font-size: 13px;
    color: var(--text);
    background: transparent;
    border: none;
    border-radius: 5px;
    cursor: pointer;
  }

  .recent-menu button:hover,
  .recent-menu button:focus-visible {
    background: var(--control-strong);
    outline-offset: -2px;
  }

  .recent-menu button :global(svg) {
    flex: 0 0 auto;
    color: var(--text-muted);
  }

  .thumb {
    display: grid;
    place-items: center;
    width: 40px;
    height: 32px;
    flex: 0 0 auto;
    color: var(--text-muted);
    background: var(--control-strong);
    border-radius: 6px;
    overflow: hidden;
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .empty-recents {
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

  /* Over the whole window, because the whole window takes the drop. */
  .drop-hint {
    position: fixed;
    inset: 8px;
    z-index: 95;
    display: grid;
    place-items: center;
    color: var(--accent-text);
    font-size: 18px;
    font-weight: 600;
    background: var(--panel-veil);
    border: 2px dashed var(--accent-line);
    border-radius: 8px;
    pointer-events: none;
  }

  /* minmax(0, ...) on every track down to the canvas: an auto track cannot get
     smaller than its content, so a toolbar or tool rail that does not fit would
     widen the canvas under the properties panel (or push it below the status
     bar), and Fit would be computed for the covered size. */
  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 62px minmax(0, 1fr);
    min-width: 0;
  }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 18px;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    /* The labels below collapse by the width of this bar, not of the window. */
    container-type: inline-size;
  }

  .document-title {
    display: grid;
    gap: 1px;
    min-width: 0;
  }

  .document-title strong,
  .document-title span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .window-actions {
    grid-auto-flow: column;
    grid-auto-columns: max-content;
    /* Never compress the action cluster; the document title (min-width: 0 +
       ellipsis) absorbs the width loss when the window narrows. */
    flex-shrink: 0;
  }

  .window-actions button {
    min-width: 38px;
    height: 38px;
    padding: 0 12px;
    white-space: nowrap;
    /* Anchor for a label that is hidden visually (see .action-label). */
    position: relative;
  }

  /* A label that swaps between an idle and a busy string ("Copy" ->
     "Copying..."). The cluster is grid-auto-columns: max-content, so a longer
     busy string would widen its button and shove every neighbour sideways for
     the duration of the action. Both strings share one grid cell and the longer
     one reserves the width, so the button keeps a single size throughout. */
  .swap-label {
    display: grid;
    justify-items: start;
  }

  .swap-label > * {
    grid-area: 1 / 1;
  }

  .swap-sizer {
    visibility: hidden;
  }

  /* A copy that just succeeded: the app's accent on a light tint, held for
     COPIED_FEEDBACK_MS. Colour, icon and word all change, so the state does
     not depend on colour alone. */
  .window-actions .confirmed {
    color: var(--accent-text);
    background: var(--accent-tint);
    border-color: var(--accent-line);
  }

  .window-actions .primary:not(:disabled) {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .editor-row {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    min-height: 0;
  }

  .tool-rail {
    display: grid;
    align-content: start;
    gap: 8px;
    padding: 12px 10px;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    scrollbar-width: thin;
    background: var(--surface);
    border-right: 1px solid var(--border);
  }

  .tool-rail button {
    display: grid;
    place-items: center;
    width: 38px;
    height: 38px;
    color: var(--text-secondary);
    background: var(--control);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  @media (max-width: 1120px) {
    .app-shell {
      grid-template-columns: 236px minmax(520px, 1fr) 220px;
    }

    .window-actions button {
      padding: 0 10px;
    }
  }

  /* 16 tools at full size need 752px, 635px in the first step and 556px in the
     second. The rail gets the window's content height minus 88px: 560px at the
     minimum on macOS, where the 680px include the title bar (content 648px). */
  @media (max-height: 840px) {
    .tool-rail {
      gap: 5px;
      padding: 8px 10px;
    }

    .tool-rail button {
      height: 34px;
    }
  }

  @media (max-height: 723px) {
    .tool-rail {
      gap: 4px;
    }

    .tool-rail button {
      height: 30px;
    }
  }

  /* Labels give way before the buttons do, the secondary actions first. They
     are hidden visually only, so they stay the buttons' accessible names. The
     widths are the bar's content box (36px less than its outer width): 724px
     in the default 1280px window, which keeps all but the labels of the two
     readers. Each step leaves the title 63px or more. */
  @container (max-width: 871px) {
    .action-label.reader {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }

  @container (max-width: 723px) {
    .action-label.secondary {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }

  @container (max-width: 697px) {
    .action-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  }

  .settings-toggle {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 38px;
    padding: 9px 10px;
    color: var(--text-muted);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    font-size: 13px;
  }

  .settings-toggle.active {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }
</style>
