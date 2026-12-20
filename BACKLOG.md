# ScreenPick Backlog

Live forward-looking plan for ScreenPick. Shipped work is tracked in the [CHANGELOG](CHANGELOG.md).

## Priority levels

- **P0 — Ship-blocking.** Required before any public release; nothing else should compete for time.
- **P1 — Next up.** Material user value or structural risk; sequence immediately after P0.
- **P2 — Later.** Useful features and quality investments; sequence by demand or when adjacent work touches the area.
- **P3 — Speculative.** Worth doing only if a real user asks; document so we do not forget the idea.

## In flight

Nothing in flight.

---

## P0 — Ship-blocking

### 1. Package and release workflow
ScreenPick now has published builds — installers ship via tagged GitHub Releases (first cut: v26.7.4). What remains is hardening that release path, not creating it.

**Decision (2026-05-30): ship unsigned.** *Superseded for macOS on 2026-07-25
and for Windows on 2026-10-08 — see below.* No $99/year Apple Developer ID and no
Windows code-signing cert. Builds are ad-hoc-signed so they run on Apple
Silicon; users bypass Gatekeeper / SmartScreen on first launch (steps in
`README.md`). Channel is **GitHub Releases**, built by
`.github/workflows/release.yml` on tag push. Remaining work below.

- Validate `npm run tauri build` end-to-end on macOS (Apple Silicon and Intel) and Windows (x64; ARM64 from 26.10.4).
- App metadata, icons, version strings, bundle identifiers.
- ~~Decide and document the distribution channel~~ — done: GitHub Releases, unsigned.
- ~~Wire CI to build on tag pushes and upload artefacts~~ — done: `release.yml`.
- Verify the published draft release attaches both the universal macOS `.dmg` and the Windows installers.

**macOS signing — decision reversed 2026-07-25, and now done.** Apple Developer
Program enrolment (Individual, $99/yr) paid; the recurring TCC breakage below is
what justified the cost, not Gatekeeper.

- [x] Developer ID Application certificate created and installed, valid to
      2031-07-26.
- [x] `.p12` exported, restore-tested, and backed up.
- [x] App Store Connect API key for notarization created and authenticated.
- [x] Signed + notarized **locally first** — notarization Accepted, stapled,
      `spctl` reports `source=Notarized Developer ID`, universal (x86_64 +
      arm64). Necessary because notarization failure is a *warning*, not a build
      error, so an unverified "successful" build proves nothing.
- [x] Confirmed the updater's `.app.tar.gz` inherits the staple, which is the
      whole point — that is what makes the TCC grant survive an update.
- [x] Six repo secrets added; `release.yml` exports them conditionally (forks
      without secrets still build ad-hoc) and gates the macOS leg on the
      verified result.
- [x] `README.md`'s *macOS first launch* section rewritten; the `xattr -dr
      com.apple.quarantine` workaround is now collapsed under a note for 26.7.5
      and earlier.
- [x] Release notes and `README.md` warn that this build breaks the Screen
      Recording grant one final time, because the signing identity changes.
- [x] Released to users as **26.7.6** on 2026-07-25.

Procedure and gotchas: [BUILD.md](BUILD.md#macos-code-signing-and-notarization).

**Windows signing — wired into `release.yml` on 2026-10-08, first used by the
release after 26.10.2.** A Certum Open Source Code Signing certificate, subject
*Open Source Developer Timo Stein*, valid until 2027-10-07; the same certificate
signs the maintainer's other projects. It is not an EV certificate, so
SmartScreen can keep warning until the certificate has built reputation. There
is no `.msi` any more, because the signing client cannot sign one. Procedure and
rules: [BUILD.md](BUILD.md#windows-code-signing).

- [x] First release with a signed installer, `screenpick.exe` and uninstaller,
      read back by the Windows leg: 26.10.3 (2026-10-09).

**~~Concrete recurring cost of staying ad-hoc-signed — the macOS Screen Recording
grant dies on every version bump.~~ Resolved by signing, from 26.7.6.** Kept here
because it is the reason the cert was bought and the reason the #2 banner exists.
macOS TCC keys the Screen Recording
permission to the app's code-signature Designated Requirement. Under ad-hoc
signing (`bundle.macOS.signingIdentity: "-"`) that DR is a per-build cdhash, so
each new release is a *different app* to TCC: System Settings still shows the
toggle ON, but capture is denied until the user **removes ScreenPick from the
list and re-adds it** (re-granting via the in-app banner alone does not always
take without a relaunch). A stable Developer ID identity + notarization yields a
fixed DR anchored to the Team ID, so the grant survives version bumps. This — not
Gatekeeper first-launch friction — is the main day-to-day reason to revisit the
deferral, and it's why the #2 permission banner tells users a relaunch may still
be needed.

**The updater (#3) made this recurring rather than occasional.** Before, a user
only lost the grant when they went and reinstalled; now every accepted update
does it, automatically, without them connecting cause and effect. The
post-update banner variant added in v26.7.6 explains the remove-and-re-add fix,
but that is a mitigation, not a fix. Signing is what actually removed the
problem — landing in the same 26.7.6 release, which itself breaks the grant one
final time since it changes the signature identity. Keep the banner: it is still
correct for that update, and for anyone arriving from an older unsigned build.

### 2. macOS screen-recording permission onboarding
On macOS, capture silently produces a black/empty image until the user grants Screen Recording permission. First-time users would otherwise see "ScreenPick is broken" and uninstall.

**Largely delivered in v26.7.1.** The denied state is now detected and surfaced
with an actionable banner:
- ~~Detect `CGPreflightScreenCaptureAccess` state on startup and before each capture.~~ — done. `screen_recording_access` command (non-prompting preflight) polled on startup, on window focus, and after every failed capture; `ensure_screen_capture_access` still guards each capture command in Rust.
- ~~Onboarding card that explains the permission, deep-links into System Settings, and re-checks on window focus.~~ — done. Banner in the capture panel with an "Open Screen Recording settings" button (`open_screen_recording_settings` deep-links via `x-apple.systempreferences`), re-checked on focus so it clears on return.
- ~~Surface a clear error (not a blank image) when capture runs without permission.~~ — done. The permission `Err` propagates to the UI and re-surfaces the banner instead of a silent no-op.

Remaining: proactive first-run onboarding *before* the first capture attempt (today the banner appears after the first denied capture / on the startup poll), and the relaunch caveat that will disappear once signing is stable (see #1).

### 3. Auto-update channel
**Delivered in v26.7.6.** Without an updater, every released version was the last
version a user ran. Releases v26.7.4/v26.7.5 shipped without one, so this landed
as a retrofit: those two builds can never be reached by the updater and must be
replaced manually once.

- ~~Adopt `tauri-plugin-updater`.~~ — done, plus `tauri-plugin-process` for the relaunch.
- ~~Sign update packages with a Tauri update key.~~ - done. The public verification key is in `tauri.conf.json`.
- ~~Host manifests on GitHub Releases or a static endpoint.~~ — done. `tauri-action` generates `latest.json` per release; the endpoint is `releases/latest/download/latest.json`, which only resolves once the draft is published.
- ~~UI: passive update banner; optional "Check for updates" in settings.~~ — done, plus a tray item and a startup-check opt-out.

Verified end-to-end with locally signed packages before release (the recipe is
in [BUILD.md](BUILD.md#verifying-the-updater-locally)).

Installed copies on macOS and Windows x64 updated through GitHub Releases
from 26.11.3 to 26.12.0 and again to 26.12.1. Both versions relaunched
successfully on both platforms.

---

## P1 — Next up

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

### 10. Structured logging fields + IPC error codes (file sink shipped)
The core of this item, from the 2026-05-30 review, is **done**: `eprintln!` was replaced
with the `log` facade behind `tauri-plugin-log`, writing to a rotating file in
the platform log dir (plus stderr), and a settings-load failure now surfaces a
system notification instead of silently resetting to defaults. What remains is
the richer, optional work:

- Include session ids, monitor ids, window labels as structured fields (the
  `log` facade carries plain messages today; this would want `tracing` spans).
- Add `error_code` to the IPC error boundary so the frontend can disambiguate
  retryable vs. terminal failures.
- Optionally also surface the settings reset in-app on next open (currently a
  system notification + log line; an in-app banner would need a new IPC command,
  i.e. a `bindings.ts` regen on macOS).

### 11. Remaining test-coverage leftovers
The 2026-05-30 review's test-coverage gap is closed: orchestration, editor state, `EditorStage`, and (since 2026-08-18) all four picker routes have direct behavior tests -- `regionSelectorPage` / `screenOverlayPage` / `screenPickerPage` / `windowSelectorPage` `.component.test.ts` mount the real routes with the IPC boundary mocked and cover Escape-cancels, confirm-commits, the `selectionPending` double-submit guard, the region minimum-size rule, the overlay's `monitorId` parse guard, and the window-query single-flight rule. What is left:

- Color-sample race guards (`#sampleRequestId` staleness in `editor.svelte.ts`) are untested.
- `EditorStage` has no component-level coverage of paint-order parity with `annotationsInPaintOrder` or crop overlay geometry.
- The main `+page.svelte` has no component harness (the picker suites are the model), so its Recent-card wiring -- e.g. cancelling a pending drag when the pointer is released -- is covered only at the `EditorState` level.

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
**Delivered in part.** `src-tauri/src/tray.rs` ships an always-present tray icon (Show / Check for Updates... / Quit menu, left-click restores the window) so the app is reachable without the main window open. Remaining: capture-mode entries directly on the tray menu (region/window/screen) and a recent-captures submenu — no capture can be started from the tray today, so it still has to go through the global shortcuts or the main window.

### 18. Recent-captures persistence + management
**Persistence and delete-from-list are done.** The document store
(`src-tauri/src/documents.rs` + `src/lib/documentStore.svelte.ts`) persists the
strip across restarts, with retention/eviction of clean documents, and
`editor.closeDocument` removes an entry from the list and disk. Remaining:
pagination and search by filename for the strip.

### 19. Color palette / swatches
The color picker now keeps auto-recents in the `ToolProperties` panel. Remaining gap: a saved/pinned palette for colors users want to keep across sessions.

### 20. Magnifier / loupe overlay during region selection
Pixel-perfect region selection currently has no magnifier. Hover loupe showing the pixel under the cursor at, say, 8x makes precise selections possible.

### 21. Dark theme
Single-theme apps feel dated. Defer until packaging is done — theming churn during an active design phase wastes work.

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
