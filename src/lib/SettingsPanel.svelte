<script lang="ts">
  import { FolderOpen, RotateCcw, X } from "@lucide/svelte";

  // `capture` supplies the capture-mode registry the shortcut rows are keyed by
  // (and the quit button); everything the panel edits lives on `settingsStore`.
  import { capture, settingsStore } from "#lib/captureOrchestration.svelte.ts";
  import { unlockCaptureSound } from "#lib/captureSound.ts";
  import { acceleratorFromKeyboardEvent, clearsShortcutRow } from "#lib/shortcutRecording.ts";
  import { update } from "#lib/updateState.svelte.ts";

  let recordingShortcut = $state<string | null>(null);
  // Resolved from the backend (see UpdateState.loadTransition); null until it
  // lands, and on a failed load, so the row degrades to a bare "Version" label
  // rather than printing "Version null".
  const version = $derived(update.currentVersion);

  function shortcutSlot(modeId: string, index: number) {
    return `${modeId}:${index}`;
  }

  function handleShortcutKeydown(event: KeyboardEvent, modeId: string, index: number) {
    event.stopPropagation();
    if (event.key === "Tab") return;
    event.preventDefault();
    if (event.key === "Escape") {
      (event.currentTarget as HTMLInputElement).blur();
      return;
    }
    if (clearsShortcutRow(event)) {
      settingsStore.setShortcutEntry(modeId, index, "");
      return;
    }
    const accelerator = acceleratorFromKeyboardEvent(event, settingsStore.isMac);
    if (accelerator) settingsStore.setShortcutEntry(modeId, index, accelerator);
  }

  function handleShortcutKeyup(event: KeyboardEvent, modeId: string, index: number) {
    if (event.code !== "PrintScreen") return;
    const accelerator = acceleratorFromKeyboardEvent(event, settingsStore.isMac);
    if (accelerator) {
      event.preventDefault();
      event.stopPropagation();
      settingsStore.setShortcutEntry(modeId, index, accelerator);
    }
  }
</script>

<section class="settings-panel" aria-label="Capture settings">
  <div class="section-heading">
    <h2>Capture Settings</h2>
  </div>

  <div class="settings-row">
    <span class="setting-label">Save folder</span>
    <div class="save-folder-input">
      <span class="folder-path">
        {settingsStore.settings.saveDirectory ?? "Default (app cache)"}
      </span>
      <button
        type="button"
        onclick={() => void settingsStore.pickSaveDirectory()}
        title="Choose folder"
      >
        <FolderOpen size={15} />
      </button>
    </div>
  </div>

  <div class="settings-row">
    <span class="setting-label">Open editor after capture</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.settings.autoOpenEditor}
      onclick={() => void settingsStore.toggleSetting("autoOpenEditor")}
      role="switch"
      aria-label={settingsStore.settings.autoOpenEditor
        ? "Disable auto-open editor"
        : "Enable auto-open editor"}
      aria-checked={settingsStore.settings.autoOpenEditor}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  {#if settingsStore.canCaptureCursor}
    <div class="settings-row">
      <span class="setting-label">Show mouse pointer in captures</span>
      <button
        type="button"
        class="toggle-switch"
        class:active={settingsStore.settings.includeCursor}
        onclick={() => void settingsStore.toggleSetting("includeCursor")}
        role="switch"
        aria-label={settingsStore.settings.includeCursor
          ? "Leave the mouse pointer out of captures"
          : "Show the mouse pointer in captures"}
        aria-checked={settingsStore.settings.includeCursor}
      >
        <span class="toggle-track"></span>
      </button>
    </div>
  {/if}

  <div class="settings-row">
    <span class="setting-label">Start ScreenPick at login</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.autostartEnabled}
      onclick={() => void settingsStore.toggleAutostart()}
      role="switch"
      aria-label={settingsStore.autostartEnabled
        ? "Disable start at login"
        : "Enable start at login"}
      aria-checked={settingsStore.autostartEnabled}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  <div class="settings-row">
    <span class="setting-label">Bring ScreenPick to front after hotkey capture</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.settings.bringToFrontOnHotkeyCapture}
      onclick={() => void settingsStore.toggleSetting("bringToFrontOnHotkeyCapture")}
      role="switch"
      aria-label={settingsStore.settings.bringToFrontOnHotkeyCapture
        ? "Disable bring to front after hotkey capture"
        : "Enable bring to front after hotkey capture"}
      aria-checked={settingsStore.settings.bringToFrontOnHotkeyCapture}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  <div class="settings-row">
    <span class="setting-label">Close to tray instead of quitting</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.settings.closeToTray}
      onclick={() => void settingsStore.toggleSetting("closeToTray")}
      role="switch"
      aria-label={settingsStore.settings.closeToTray
        ? "Disable close to tray"
        : "Enable close to tray"}
      aria-checked={settingsStore.settings.closeToTray}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  {#if settingsStore.settings.closeToTray}
    <div class="settings-row">
      <button type="button" class="quit-button" onclick={() => void capture.quitApp()}>
        Quit ScreenPick
      </button>
    </div>
  {/if}

  <div class="settings-row">
    <span class="setting-label">Check for updates at startup</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.settings.checkForUpdatesOnStartup}
      onclick={() => void settingsStore.toggleSetting("checkForUpdatesOnStartup")}
      role="switch"
      aria-label={settingsStore.settings.checkForUpdatesOnStartup
        ? "Disable update check at startup"
        : "Enable update check at startup"}
      aria-checked={settingsStore.settings.checkForUpdatesOnStartup}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  <div class="settings-row">
    <span class="setting-label">
      {#if version}
        Version {version}
      {:else}
        Version
      {/if}
    </span>
    <button
      type="button"
      class="check-updates-button"
      disabled={update.busy}
      onclick={() => void update.check("manual")}
    >
      {update.busy ? "Checking..." : "Check for updates"}
    </button>
  </div>

  {#if update.phase.kind === "upToDate" || update.phase.kind === "error"}
    <div class="settings-row">
      <span class="update-result">
        {update.phase.kind === "upToDate" ? "ScreenPick is up to date." : update.phase.message}
      </span>
    </div>
  {/if}

  <div class="settings-row">
    <span class="setting-label">Copy to clipboard after capture</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.settings.copyToClipboard}
      onclick={() => void settingsStore.toggleSetting("copyToClipboard")}
      role="switch"
      aria-label={settingsStore.settings.copyToClipboard
        ? "Disable copy to clipboard"
        : "Enable copy to clipboard"}
      aria-checked={settingsStore.settings.copyToClipboard}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  <div class="settings-row">
    <span class="setting-label">Play sound on hotkey capture</span>
    <button
      type="button"
      class="toggle-switch"
      class:active={settingsStore.settings.playCaptureSound}
      onclick={() => {
        unlockCaptureSound();
        void settingsStore.toggleSetting("playCaptureSound");
      }}
      role="switch"
      aria-label={settingsStore.settings.playCaptureSound
        ? "Disable capture sound"
        : "Enable capture sound"}
      aria-checked={settingsStore.settings.playCaptureSound}
    >
      <span class="toggle-track"></span>
    </button>
  </div>

  <div class="settings-row shortcut-section">
    <div class="section-heading">
      <span class="setting-label">Shortcut overrides</span>
      <button
        type="button"
        class="reset-shortcuts"
        title="Reset to defaults"
        onclick={() => void settingsStore.resetShortcuts()}
      >
        <RotateCcw size={14} />
      </button>
    </div>
    <!-- Without this the recorder just looks broken: macOS routes its own
         screenshot chords through the WindowServer, which consumes them before
         the webview gets a keydown, so pressing one here records nothing and
         fires Apple's screenshot picker instead. -->
    {#if settingsStore.isMac}
      <p class="shortcut-note">
        macOS keeps ⌘⇧3, ⌘⇧4 and ⌘⇧5 for its own screenshots. It takes those before ScreenPick sees
        them, so they cannot be recorded here — turn the matching one off under System Settings
        &rsaquo; Keyboard &rsaquo; Keyboard Shortcuts &rsaquo; Screenshots first.
      </p>
    {/if}
    {#each capture.captureModes as mode (mode.id)}
      <div class="shortcut-mode-group">
        <strong>{mode.label}</strong>
        {#each settingsStore.getModeAccelerators(mode.id) as accelerator, i (i)}
          <div class="shortcut-entry">
            <!-- The field shows the readable chord, not the raw
                 "CommandOrControl+Shift+Alt+4" accelerator, which does not fit
                 this column. It is readonly and recording writes state from the
                 key event, so nothing ever reads this value back. An empty slot
                 keeps its placeholder rather than rendering "Unavailable". -->
            <input
              type="text"
              readonly
              class="shortcut-input"
              class:recording={recordingShortcut === shortcutSlot(mode.id, i)}
              value={accelerator ? settingsStore.formatShortcut(accelerator) : ""}
              placeholder={recordingShortcut === shortcutSlot(mode.id, i)
                ? "Press a shortcut..."
                : "Click, then press keys"}
              onkeydown={(event) => handleShortcutKeydown(event, mode.id, i)}
              onkeyup={(event) => handleShortcutKeyup(event, mode.id, i)}
              onfocus={() => {
                recordingShortcut = shortcutSlot(mode.id, i);
                void settingsStore.beginShortcutRecording();
              }}
              onblur={() => {
                if (recordingShortcut === shortcutSlot(mode.id, i)) recordingShortcut = null;
                void settingsStore.endShortcutRecording();
              }}
            />
            <button
              type="button"
              aria-label={`Remove ${mode.label} shortcut`}
              onclick={() => void settingsStore.removeShortcutEntry(mode.id, i)}
            >
              <X size={13} />
            </button>
          </div>
          <!-- Answers "did that work?" on the row itself. Suppressed while the
               field is focused, where the status still describes the previous
               binding: recording suspends the global shortcuts, so nothing is
               registered until blur commits. -->
          {#if recordingShortcut !== shortcutSlot(mode.id, i)}
            {@const state = settingsStore.shortcutRowState(mode.id, accelerator)}
            {#if state === "registered"}
              <span class="shortcut-state ok">Active</span>
            {:else if state === "duplicate"}
              <span class="shortcut-state bad">Already used by another mode</span>
            {:else if state === "failed"}
              <span
                class="shortcut-state bad"
                title={settingsStore.shortcutRowError(mode.id, accelerator) ?? "Unknown error"}
              >
                {settingsStore.friendlyShortcutError(
                  settingsStore.shortcutRowError(mode.id, accelerator),
                )}
              </span>
            {/if}
          {/if}
        {/each}
        <button
          type="button"
          class="add-shortcut"
          onclick={() => settingsStore.addShortcutEntry(mode.id)}
        >
          + Add shortcut
        </button>
      </div>
    {/each}
  </div>
</section>

<style>
  button {
    border: 0;
    cursor: pointer;
    font: inherit;
  }

  button :global(svg) {
    flex-shrink: 0;
  }

  h2 {
    margin: 0;
    color: var(--text-label);
    font-size: 13px;
    font-weight: 700;
    text-transform: uppercase;
  }

  .section-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .settings-panel {
    display: grid;
    /* minmax(0, 1fr), not the implicit `auto` track: an auto track is sized to
       the widest min-content in the WHOLE column, so one wide row (the shortcut
       inputs, which carry a browser default intrinsic width) stretched the
       track past the card and every other row with it — buttons and wrapped
       labels then spilled over the card's right border. The panel column is a
       fixed 236-264px, so the card cannot grow to absorb that; the contents
       have to give instead. Every descendant that must be allowed to shrink
       below its content width carries a matching min-width: 0 below. */
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
    padding: 10px;
    background: var(--surface);
    border: 1px solid var(--border-control);
    border-radius: 8px;
  }

  .settings-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
    gap: 6px;
    min-width: 0;
  }

  .setting-label {
    color: var(--text-label);
    font-size: 12px;
    font-weight: 700;
  }

  .save-folder-input {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 4px 6px;
    background: var(--control);
    border: 1px solid var(--border-control);
    border-radius: 6px;
  }

  .save-folder-input .folder-path {
    color: var(--text-body);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .save-folder-input button {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--text-label);
    background: var(--control-strong);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
  }

  .toggle-switch {
    position: relative;
    width: 40px;
    height: 22px;
    padding: 0;
    background: var(--toggle-off);
    border: 0;
    border-radius: 11px;
    cursor: pointer;
    transition: background 0.15s;
  }

  .toggle-switch.active {
    background: var(--accent);
  }

  .toggle-track {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    background: var(--toggle-knob);
    border-radius: 50%;
    box-shadow: 0 1px 3px var(--toggle-knob-shadow);
    transition: transform 0.15s;
  }

  .toggle-switch.active .toggle-track {
    transform: translateX(18px);
  }

  .shortcut-section {
    gap: 8px;
  }

  .shortcut-note {
    margin: 0;
    color: var(--text-key);
    font-size: 11px;
    line-height: 15px;
  }

  .shortcut-mode-group {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
    min-width: 0;
  }

  .shortcut-mode-group strong {
    color: var(--text-body);
    font-size: 11px;
    text-transform: capitalize;
  }

  .shortcut-entry {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 4px;
    min-width: 0;
  }

  .shortcut-entry input {
    /* An <input> defaults to a ~20-character intrinsic width, which is wider
       than this column. This is the row that was widening the whole card. */
    min-width: 0;
    min-height: 28px;
    padding: 2px 8px;
    color: var(--text);
    background: var(--control);
    border: 1px solid var(--border-control);
    border-radius: 5px;
    font-family: inherit;
    font-size: 11px;
  }

  .shortcut-entry input.shortcut-input {
    cursor: pointer;
  }

  .shortcut-entry input.shortcut-input.recording {
    color: var(--accent-text);
    background: var(--surface);
    border-color: var(--accent-line);
    box-shadow: 0 0 0 2px var(--recording-halo);
    outline: none;
  }

  .shortcut-entry input.shortcut-input::placeholder {
    color: var(--text-placeholder);
  }

  .shortcut-entry button {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    padding: 0;
    color: var(--icon-quiet);
    background: transparent;
    border: 0;
    border-radius: 5px;
  }

  .shortcut-entry button:hover {
    color: var(--danger-text);
    background: var(--danger-wash);
  }

  .add-shortcut {
    min-height: 28px;
    padding: 4px 10px;
    color: var(--text-label);
    background: var(--control);
    border: 1px dashed var(--border-input);
    border-radius: 6px;
    cursor: pointer;
    font-size: 11px;
  }

  .shortcut-state {
    /* Sits directly under its row, inside the mode group's grid gap, so it
       reads as belonging to the entry above rather than to the next one. */
    margin-top: -2px;
    font-size: 10px;
    line-height: 13px;
  }

  .shortcut-state.ok {
    color: var(--accent-text);
  }

  .shortcut-state.bad {
    color: var(--danger-text);
  }

  .quit-button {
    min-height: 30px;
    padding: 5px 10px;
    color: var(--danger-text);
    background: var(--danger-wash);
    border: 1px solid var(--danger-edge);
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
  }

  .quit-button:hover {
    color: var(--on-danger);
    background: var(--danger);
    border-color: var(--danger);
  }

  .check-updates-button {
    min-height: 30px;
    padding: 5px 10px;
    color: var(--accent-text);
    background: var(--accent-wash);
    border: 1px solid var(--accent-edge);
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
  }

  .check-updates-button:hover:not(:disabled) {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .check-updates-button:disabled {
    opacity: 0.6;
  }

  .update-result {
    color: var(--text-result);
    font-size: 11px;
    line-height: 16px;
  }

  .reset-shortcuts {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    color: var(--icon-quiet);
    background: transparent;
    border: 0;
    border-radius: 4px;
    cursor: pointer;
  }

  .reset-shortcuts:hover {
    color: var(--accent-text);
    background: var(--accent-wash);
  }
</style>
