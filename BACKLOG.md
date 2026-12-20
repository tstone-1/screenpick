# ScreenPick Backlog

Live forward-looking plan for ScreenPick. Shipped work is tracked in the [CHANGELOG](CHANGELOG.md).

## Priority levels

- **P0 — Blocks the next release.** A security or data-loss defect, or a broken release or update path; nothing else should compete for time.
- **P1 — Next up.** Material user value or structural risk; sequence immediately after P0.
- **P2 — Later.** Useful features and quality investments; sequence by demand or when adjacent work touches the area.
- **P3 — Speculative.** Worth doing only if a real user asks; document so we do not forget the idea.

## In flight

Nothing in flight.

---

## P0 — Blocks the next release

### 23. Ignore inherited WebView2 settings on Windows

tpdf (commit `89b28460`) and dblitz (commit `73df0d6`), both unreleased as of
2026-12-20, remove every `WEBVIEW2_*` environment
variable before Tauri starts; ScreenPick does not. A program that launches
ScreenPick (a script running `screenpick capture ...`, a launcher, a terminal)
passes on its environment, and WebView2 reads these variables over what Tauri
asks for: they can choose the browser runtime and profile folder or enable
remote debugging. In tpdf an inherited
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9334` made a
normal release build serve its page on `127.0.0.1:9334`. Here that page holds
the captures and the Tauri commands. Values set by Windows policy (registry)
still apply and stay.

Reference implementation: dblitz `src-tauri/src/webview_env.rs`, its call in
`main.rs` and the `checks` cargo feature (commit `73df0d6`):

- `webview_env::remove_inherited()` as the first statement of `main()`,
  before `screenpick_lib::run()` starts threads. The prefix match is ASCII
  case-insensitive on the encoded bytes, so `webview2_user_data_folder` and a
  name that is not valid Unicode are removed too.
- Gated `#[cfg(all(windows, not(all(debug_assertions, feature = "checks"))))]`,
  so only a debug build with the `checks` feature keeps the variables for
  local WebView2 inspection; an `--all-features` release still removes them.
- Test: dblitz `src-tauri/tests/webview_startup.rs` builds the real `main.rs`
  with `run()` replaced by an observer and asserts the variables are gone (and
  kept in a debug checks build). It needs no desktop, so it runs in the Windows
  `cargo test` that skips the GUI modules. Prove it goes red with the call
  removed.
- CHANGELOG `### Fixed` entry in the wording dblitz used, and a line in
  `AGENTS.md` next to the Windows notes.

---

## P1 — Next up

### 1. Run a release build on the hardware nobody has tested
Releases build, sign and publish for macOS (universal) and Windows (x64 and ARM64),
and run on Apple Silicon Macs and Windows x64 PCs. No release has yet been run on
an Intel Mac or on a Windows ARM64 PC.

### 2. macOS screen-recording permission onboarding
On macOS, capture silently produces a black/empty image until the user grants Screen Recording permission. First-time users would otherwise see "ScreenPick is broken" and uninstall.

Remaining: proactive first-run onboarding *before* the first capture attempt (today the banner appears after the first denied capture / on the startup poll).

### 4. Drag-and-drop / paste image import
Today the only way to get an image into the editor is to capture one. Users routinely want to annotate an image they already have (downloaded PNG, screenshot from another tool, image from clipboard).

- Drop a file onto the editor stage to open it as a capture.
- `Cmd/Ctrl+V` to paste a clipboard image into a new editor document.
- Reuse the existing `recentCaptures` store and `editor.openCapture` path; the new entry point only needs to materialise a `Capture` payload from a `File`/`Blob`.

### 5. Capture-with-delay (countdown)
Standard feature in every competing tool (Snipping Tool, CleanShot, Shottr). Lets the user set up the UI state being captured — open a menu, hover a tooltip, scrub a video — before the overlay appears.

- New capture mode: "Delayed full screen" with a 3/5/10 s picker.
- Countdown badge in the corner during the wait.
- Reuse the existing `PickerSession` lifecycle; only the trigger differs.

### 6. Pixelate annotation tool
Blur is implemented but pixelate is the more common redaction style for screenshots showing sensitive data (the rounded blur leaves shape hints; mosaic does not). Recommended as a separate tool rather than a mode toggle on blur, because users reach for them differently.

- Implement as a new `Tool` registry entry alongside `blur`.
- Extract and share a rect-drag controller with blur/highlight/shape as part of
  the first pixelate commit, so a fourth rectangle tool does not add a fourth
  copied gesture lifecycle.
- Canvas export path renders a downsample-then-nearest-neighbor block; SVG preview renders a CSS-filter approximation.

### 7. Number / step annotation tool
Auto-numbered circles (1, 2, 3, …) are the second most-requested annotation in tutorial workflows after arrows. Doing this by hand with the text tool is awkward.

- New `Tool` for placing numbered markers; counter increments per placement, resets per document, user-editable.
- Style: filled circle with contrasting digit, configurable radius and color.

### 8. Capture mouse cursor
Tutorial and bug-report screenshots usually want the cursor included. Currently the cursor is invisible in every capture.

- Add a setting `includeCursor: bool` (default off to match current behavior).
- macOS: query `NSEvent.mouseLocation` and composite onto the bitmap.
- Windows: `GetCursorInfo` + `DrawIcon`.

### 9. Long / scroll capture
Capturing a full webpage or chat history is the biggest feature gap between ScreenPick and CleanShot/Shottr. Hard to do well — stitching algorithms are subtle — so scope it down: capture a fixed region while the user scrolls, stitch by matching pixel rows between frames.

- New capture mode "Scrolling region": user picks a region, then scrolls; capture runs at e.g. 10 fps until they hit Stop.
- Stitching pipeline: sliding-window pixel-row match between consecutive frames; reject low-confidence matches.
- This is multi-week work. Build behind a feature flag and ship to opt-in users first.

### 10. Structured logging fields + IPC error codes
Logging goes through the `log` facade to a rotating file (`tauri-plugin-log`).
What remains is optional:

- Include session ids, monitor ids, window labels as structured fields (the
  `log` facade carries plain messages today; this would want `tracing` spans).
- Add `error_code` to the IPC error boundary so the frontend can disambiguate
  retryable vs. terminal failures.
- Optionally also surface the settings reset in-app on next open (currently a
  system notification + log line; an in-app banner would need a new IPC command,
  i.e. a `bindings.ts` regen on macOS).

### 11. Remaining test-coverage leftovers
What is left:

- Color-sample race guards (`#sampleRequestId` staleness in `editor.svelte.ts`) are untested.
- `EditorStage` has no component-level coverage of paint-order parity with `annotationsInPaintOrder` or crop overlay geometry.
- The main `+page.svelte` has no component harness (the picker suites are the model), so its Recent-card wiring -- e.g. cancelling a pending drag when the pointer is released -- is covered only at the `EditorState` level.

---

## P2 — Later

### 12. Image post-processing: rotate, flip, resize
Common quick-edit operations that today force users to round-trip through another tool. Cheap to implement — the canvas export pipeline already owns the bitmap.

### 13. Aspect-ratio presets for crop
1:1, 4:3, 16:9, current screen ratio. Drives the crop tool from `ToolProperties`.

### 14. Editable ScreenPick document format
Today, once a capture is exported as PNG, annotations are flattened and unrecoverable. A `.screenpick` (JSON + base64 PNG, or a zip) lets users re-open and edit. Useful for iterative bug reports.

### 15. Cloud upload / share link
Imgur, S3, or a generic POST endpoint. One-click share is what makes CleanShot's free tier sticky. Scope down: ship a "POST PNG to webhook URL" first, integrate specific providers later if users ask.

### 16. OCR — extract text from selection
"Copy text from this screenshot" is a high-value workflow. macOS has Vision framework (free, accurate); Windows has Windows.Media.Ocr. Per-OS implementations behind a single `commands.ocrRegion` command.

### 17. System tray / menu-bar quick access
The tray icon (`src-tauri/src/tray.rs`) offers Show / Check for Updates... / Quit. Remaining: capture-mode entries directly on the tray menu (region/window/screen) and a recent-captures submenu — no capture can be started from the tray today, so it still has to go through the global shortcuts or the main window.

### 18. Recent-captures persistence + management
Remaining: pagination and search by filename for the Recent strip.

### 19. Color palette / swatches
The color picker now keeps auto-recents in the `ToolProperties` panel. Remaining gap: a saved/pinned palette for colors users want to keep across sessions.

### 20. Magnifier / loupe overlay during region selection
Pixel-perfect region selection currently has no magnifier. Hover loupe showing the pixel under the cursor at, say, 8x makes precise selections possible.

### 21. Dark theme
Single-theme apps feel dated. The first step is useful on its own: the UI
has no colour variables, and 55 distinct colours are hard-coded across 9
`.svelte` files (counted 2026-12-20). Move them into CSS custom properties, then
add a dark set behind `prefers-color-scheme`. Only editor chrome follows the
theme; annotation colours and the capture itself are exported and stay as they
are.

### 22. Telemetry and crash reporting
Sentry or a self-hosted PostHog. Opt-in. Without this, every released version is shipped blind.

---

## P3 — Speculative

- **Speech-bubble / callout shapes.** Common in marketing screenshots; low priority for a developer-tool audience.
- **Custom shapes library.** Same caveat.
- **Internationalisation.** Wait for actual non-English-speaking user demand; the UI surface is small enough to translate quickly when the time comes.
- **Open-with external app.** "Edit in Photoshop / Preview / Paint" handoff. Niche; rotate/flip/resize covers the common case.
- **Video capture.** A different product. Resist.
- **Browser-tab / window-content capture (DOM-aware).** A different product. Resist.

---

## Technical debt log

Cross-cutting cleanups that do not justify their own backlog entries but should be picked up when adjacent code is touched:

- **Extract `usePickerSession({ onConfirm, onCancel })`** to dedupe the `selectionPending` + Escape + try/finally-around-IPC scaffolding across the four picker routes. The fourth copy proves the pattern is stable, and capture-with-delay should not become a fifth copy.
- **Watch specta's `f64` TypeScript mapping for `WindowBounds`**. Rust already stores plain `f64`, but the generated bindings expose `number | null`, so `windowPickerCommands.ts`'s `StrictWindowBounds` narrowing is load-bearing until specta can emit non-null numeric fields here.
- **Schema versioning beyond `version: u32`.** Settings now have a version field, but no migration framework. The first time we rename or change a field, add a `migrate(old, version) -> CaptureSettings` function rather than just bumping the number.
- **Text annotation re-editing.** A placed text annotation's *content* cannot be edited after commit — only its style (color, font size). It needs its own draft/commit flow that re-enters the text input bound to the existing annotation. (Tracked from the `ToolProperties.svelte` text branch.)
