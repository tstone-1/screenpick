# ScreenPick Agent Notes

<!-- docs-index: docs/lessons.md -->
Lines in the form `- *Title* - hook` are an index: the full entry is under that
heading in [docs/lessons.md](docs/lessons.md). Read it before working in its area.

## Project

ScreenPick is an open-source cross-platform screenshot, annotation, and screen utility app for macOS and Windows.

## Stack

- Tauri 2 desktop app.
- Rust backend in `src-tauri/`.
- Svelte 5 + SvelteKit 3 (static adapter) + TypeScript frontend in `src/`.
  SvelteKit 3 reads its configuration from the `sveltekit({...})` call in
  `vite.config.js`; there is no `svelte.config.js`. `vitest.config.ts` does not
  load the SvelteKit plugin and passes the preprocessor to `svelte()` itself.
- Modules under `src/lib` are imported as `#lib/<file>` with the real extension
  (`#lib/editor.svelte.ts`, `#lib/bindings.ts`). `#lib/*` is a subpath import in
  `package.json`'s `imports` field (SvelteKit 3 removed `$lib`), and an
  `imports` target is not extension-completed the way the old alias was.
  **Import `.svelte` components by relative path, never through `#lib`:** through
  `#lib` the tsgo pass of `npm run check` resolves the raw file and types the
  component as a generic module, so wrong props pass (measured: three errors
  appeared only for the one component whose callbacks needed its prop types;
  with relative imports a deliberate wrong prop fails the tsgo pass).
- Vite build tooling; Vitest for frontend unit tests, `cargo test` for Rust.
- npm is the JavaScript package manager for this repo.
- TypeScript 7 is installed as `@typescript/native` (npm alias); TypeScript 6
  remains installed because typescript-eslint 8.79 requires `<6.1.0`
  (typescript-eslint#10940). SvelteKit 3.7.0 and svelte-check 4.8.2 accept 7.1.
  TypeScript 7.1 reads `.svelte` files through `@sveltejs/ts-content-mapper`
  (`contentMappers` in `tsconfig.json`). `npm run check` runs both `--tsgo`
  and the classic checker. The gap that kept the classic pass, a missing
  `.svelte` import that passed tsgo, is closed: with 7.1.2 both passes report it
  (2026-12-21). Watch mode uses the classic checker. `--tsgo` blanks the ambient
  `*.svelte` module in `node_modules/svelte/types/index.d.ts` on purpose, so
  ESLint sees no type for the component `src/paint-probe.ts` mounts, and that
  file is in the `eslint.config.js` block without the no-unsafe rules.

### Typed IPC contract

- `specta` + `tauri-specta` (pinned `2.0.0-rc.26`, with `specta-typescript`
  `0.0.13`, the version tauri-specta rc.26 requires) generate `src/lib/bindings.ts`
  from the Rust commands/events, so **Rust is the source of truth** for IPC shapes.
- **A specta bump changes the generated file even when no Rust type changed.**
  rc.26 split every type whose serde shape differs by direction into
  `<Name>_Serialize` / `<Name>_Deserialize` plus a `<Name>` union (fields with
  `#[serde(default)]` are optional only on the Deserialize side), and added
  `emitTo` to events. Regenerate the bindings in the same change as the bump.
- Regenerate with `BINDINGS_UPDATE=1 cargo test export_typescript_bindings`. The
  default `cargo test` asserts `bindings.ts` matches the live contract and fails
  on drift. **Note:** this test is gated to macOS/Linux (`cfg(all(test, not(target_os = "windows")))`),
  so it does not run on Windows — regenerate/verify bindings on a Mac or in CI.
  From a Windows checkout: copy the changed Rust files into a fresh clone on a
  Mac, run the test there, and copy `bindings.ts` back with a plain `cat` over
  ssh (compare SHA-256 on both sides).
- **Gotcha:** `///` doc comments on a specta-exposed command, type, or field are
  emitted as JSDoc in `bindings.ts` (`captureScreenUnderCursor` carries one).
  Changing such a comment, or adding one, changes the bindings, and the drift
  failure only surfaces on the macOS/Linux CI check, not on a Windows
  `cargo test`. Use `//` on exposed items unless the JSDoc is wanted.
- *IPC errors are plain text, without a code* - an `error_code` and `tracing` spans were left out on purpose: one place reads an error text, and the plugin has already turned that error into a string.

### Key Rust crates

- `xcap` (pinned `=0.11.0`) — screen/window/region capture. Pin is load-bearing:
  `capture_window_at_point` relies on `Window::all()` front-to-back order on macOS.
  0.11.0 still iterates the CoreGraphics window list in order. Check that again
  before changing the pin. Tauri 2.13 returns a windows 0.62 HWND, so pass the
  underlying handle to the windows 0.101 bindings in `main_window.rs`.
- `arboard` — clipboard image read/write.
- `tauri-plugin-global-shortcut`, `tauri-plugin-dialog` — capture shortcuts and file dialogs.
- macOS-only: `objc2-core-graphics` for Screen Recording permission preflight.

## Commands

- Install dependencies: `npm install`
- Frontend dev server: `npm run dev`
- Tauri desktop dev app: `npm run tauri dev`
- Frontend build: `npm run build`
- Gate before every commit: `npm run check` runs `typecheck` (svelte-check, tsgo and classic,
  through `tools/svelte-check.mjs`, which fails a run that exits 0 without saying it finished),
  `lint` (ESLint, type-aware, `--max-warnings 0`), `format:check` (Prettier) and `deadcode`
  (knip). `npm run format` applies Prettier. `npm run check:rust` runs `cargo fmt --check` and
  clippy exactly as CI does.
- ESLint bans the global `confirm`/`alert`/`prompt`: in the Tauri WebView they return a Promise
  while lib.dom types them as synchronous, so `if (!confirm(...))` type-checks and never asks.
  Use `@tauri-apps/plugin-dialog`. Show a caught failure with `errorText(error, fallback)`
  (`src/lib/errorText.ts`); `String(error)` prints `[object Object]` for a serialized Tauri error.
- knip ignores `@typescript/native` because only `svelte-check --tsgo` uses it, and
  `src/lib/bindings.ts` because tauri-specta generates it; Prettier and ESLint skip that file too.

## Conventions

- Keep native OS integrations in Rust/Tauri commands or plugins.
- Keep direct frontend Tauri API imports in small adapter modules (for example
  `editorCommands.ts`), not in orchestration or editor state classes.
- Keep UI state and editor interactions in Svelte components unless native access is required.
- **Annotation geometry is in image pixels on the stage and in the export, with
  no zoom term.** Stroke widths, arrow heads and seams scale with the zoom on
  the stage, as text does. Do not put `vector-effect: non-scaling-stroke` or a
  `/ zoom` on anything that is exported: until 26.10.0 strokes kept their screen
  size at every zoom, so a 4 px pen on a capture shown at 25% covered 16 image
  pixels on the stage and exported at 4. Only editor chrome that is never
  exported (the blur outline, selection and crop frames) keeps a constant
  screen size.
- **Editor layout tracks are `minmax(0, 1fr)`, and a new toolbar button needs a
  width check at 980 x 648.** An implicit `auto` track cannot get smaller than
  its content: adding Read QR widened the canvas row under the properties panel
  in every window below about 1250 px (fixed in 26.11.3), and Fit was computed
  for the covered size. jsdom has no layout, so no unit test sees this; measure
  in a real WebKit. The label breakpoints are container queries on `.topbar` and
  count its content box, without its 36 px of padding.
  On macOS `minHeight` 680 includes the title bar, so the smallest content is
  980 x 648; a window on a locked Mac stays blank and proves nothing.
- **A trackpad pinch arrives differently per platform.** WKWebView sends
  `gesturestart`/`gesturechange` with a scale counted from the start of the pinch
  (tried on a real trackpad, 2026-12-27); WebView2 sends Ctrl+wheel in small
  deltas (not yet tried on Windows). Both go through `editor.zoomAt`, which must
  not round to whole percents: slow pinch steps are smaller than that.
- Support macOS and Windows as first-class targets.
- Use ASCII-only console output in scripts and app diagnostics.
- On Windows, `cargo test` excludes the GUI modules (they are gated
  `cfg(not(all(test, target_os = "windows")))`), so it does **not** compile
  `lib.rs`, `capture.rs`, `settings.rs`, `region.rs`, etc. A green Windows
  `cargo test` only covers the pure modules — verify the rest with `cargo check`
  (or a real build), not `cargo test`.
- *A jsdom stub installed only when the method is missing* - it stops applying the day jsdom gains the method; install it always. Read the exit code of `npm run test:unit`, not only the test count.
- *Never compare `$state` objects with `===`* - Svelte deep-proxies `$state`, so identity never holds in the app; node-mode tests compile SSR and cannot see it. Identity tests need the jsdom docblock and the live-proxy control.

## Building & verifying

- *Capture completion after timeout* - a picker can finish I/O after the watchdog admits a retry. Match terminal events and awaited continuations to the initiating request.

- *Paint order after deleting an image* - preserve group boundaries when removing or moving a paste. Check an opaque mark over text before and after the edit in both stage and export.

- For cumulative whole-codebase reviews, run `python3 tools/review-coverage.py
  --list remaining` before choosing the next batch. Each entry in
  `docs/review-coverage.json` records a dated review, the baseline revision,
  the Git blob ID of each fully reviewed path and its strategic recommendations.
  Credit requires both the same path and the same content. Review fixes before
  recording their new hashes. Run `--list excluded` to see the denominator's
  exclusions. Resolve findings each round and reassess the accumulated
  recommendations once the remaining count reaches zero.

- *Blur export probe in WKWebView* - a canvas can accept `filter` and export the original pixels; run `swift tools/blur-export-probe.swift` against the dev server when changing the blur renderer.

- *Blur has one renderer, and an edge is where it leaks* - `ctx.filter` and a repeated or cut-off edge both let the original through at the image border and beside erased areas; never draw a blur, write it.
- *Pixelate is a redaction, so it is written over the pixels* - `putImageData`, no leftover strip, a block minimum in the renderer, and a stage preview made by the export renderer; test every new export path.

- *Step numbers come from the page, not from a counter* - highest number plus one; what undo, delete, crop and an edited number do follows from that; the digits are placed by their ink.
- *Rotate, flip and resize draw from the first image again* - one matrix for pixels and annotations, what each annotation kind does, and which rectangles are rounded outward.
- *A crop preset constrains the drag, not the stored frame* - whole pixels inside the image, the screen's ratio and its fallback, and what a preset does after rotate and undo.

- *macOS screen shortcut, issue #2* - 26.12.1 captured the right display in all eight cases on a Retina plus 1x setup, focus behaviour included; the measured setups.

- *A full-screen window on macOS can be several windows* - Edge puts untitled toolbar strips in front of its page; `macos_window_parts.rs` joins them. How it was measured, and the live test.

- *Verify Recent drag-out at the receiver* - immediate drops of a large capture sent the preceding image on Windows, and an HTML dragstart could terminate macOS; start from a held pointer once the file is ready.

- *An incomplete annotation layer reads as a shorter valid list* - keep the restore status by document ID; copy, export, reveal and drag check it before exposing an image.

- Run dependency experiments in a directory outside the active dev checkout.
  Vite watches nested `tsconfig.json` and HTML files even when their modules are
  not imported: a nested staging build can reload the running editor or stop
  its dev server. A nested `.gitignore` does not isolate the watcher.
- Build, test-gate, and release procedures live in [BUILD.md](BUILD.md) — including
  two local-build gotchas: run `npm ci` first, and on Windows close every running
  ScreenPick instance before `npx tauri build` (a live process locks
  `target\release\screenpick.exe`; the failure only surfaces after the full compile).
- The maintainer's custody notes for the signing material and the export
  commands live in the untracked, gitignored `AGENTS.local.md` at the repo root.
- On Windows, `main()` removes every inherited `WEBVIEW2_*` variable before Tauri
  starts (`webview_env.rs`), because a launcher could otherwise choose the runtime
  and profile or open a debugging port on the page that holds the captures. Only a
  debug build with the `checks` feature keeps them, for local inspection; an
  `--all-features` release does not. `tests/webview_startup.rs` compiles the real
  `main.rs` with `run()` replaced, so it runs on Windows too.
- *Windows HDR capture* - advanced-color displays go through float scRGB WGC normalised by the SDR white level; xcap's 8-bit output clips; reproduce with the failing window, using the color probe.
- *Verifying capture-backend changes* - use the color probe through `capture_backend`, not the picker overlay or `Window::capture_image()`, and look at the output PNGs.
- *The updater's minisign private key* - the most safety-critical secret: losing it orphans every installed copy. Never print it; rotation is in BUILD.md.
- *A release with no `latest.json` updates nobody* - a missing signing secret makes `tauri-action` skip the manifest and stay green; the `manifest` job reads it back from the draft.
- *A signed-but-not-notarized macOS build looks green* - missing notarization credentials only log `skipping app notarization`; verify with `stapler validate` and `spctl`.
- *The signing identity is shared with `dblitz`* - one Developer ID certificate and `.p8` key for both repos, so rotating it means updating the Apple secrets in both.
- *Windows signing with the shared Certum certificate* - `ssign` from a pinned commit; never sign while another project signs; no `.msi`; run the rehearsal on `main` after changing `SSIGN_REV`.
- *Windows ships x64 and ARM64 builds* - an installed copy never changes architecture; ARM64 is cross-compiled and the release checks the PE machine type; nobody has run it on an ARM PC.
- *The release matrix stays `max-parallel: 1`* - parallel legs overwrite each other's `latest.json` entries, and nothing fails.
- *Post-release commits need a version bump* - a feature committed after the tag is not in the installed build; check `git log <latest-tag>..HEAD` before debugging.
- *Did the annotation save happen? Read the store* - an unsaved document still hands out a valid seed PNG; three on-disk signals, the crop probe, and the two log lines that mean a capture can never be saved.

- *A capture is unsaveable until `create_document` resolves* - a crop or cut in the first ~40 ms loses the document id for good; saves bind their snapshot before awaiting creation.

- *A drag or erase gesture must schedule a save when it ends* - history is recorded at the first change, so a gesture longer than the 500 ms debounce persisted only its middle.

- *macOS Cmd-Q never raises `ExitRequested`* - `macos_terminate.rs` adds `applicationShouldTerminate:` to tao's delegate; after a tao bump, look for `quit hook not installed` in the log.

- *Startup quarantines unindexed document folders* - a valid index can be a replacement written after corruption, so a folder missing from it never proves deleting is safe.

- *A base raster is flushed before the manifest names it* - `copy_synced`, and stale bases are pruned only behind a PNG that decodes.

- *A shortcut override of `[]` means disabled* - an absent key means defaults; every save path goes through `#overridesToStore`.

## Opening existing images

- *Dropped files arrive as content, not as paths* - `dragDropEnabled` stays off: Tauri's own drop handler puts dropped folders into the asset scope. The page must cancel every drop; `may_navigate` refuses `file:` as the second line.
- *What a paste means* - the clipboard change counter tells ScreenPick's own image from a foreign one, so the last copy wins; every clipboard image write must go through `set_clipboard_image`.
- *Bytes cross IPC as numbers unless they are the whole body* - a `Uint8Array` inside an arguments object becomes a JSON number array; `import_image` takes the raw body.
- *The `.screenpick` file* - a stored zip read as hostile input, whole or not at all; it holds the original under every redaction and the save button says so; a new annotation kind or field needs a new `VERSION`.

## Mouse pointer in captures

- *The mouse pointer is drawn into the finished image* - read before a picker opens, at the shot for an immediate capture, and never our own crosshair; the units and the size per platform.

## Loupe of the region overlay

- *The loupe reads a picture taken before the overlay is shown* - the overlay is a window over the live screen that a webview cannot read; the picture stays in memory, and the capture itself is still live.

## Colors and themes

- *Every color of the interface has a role in `theme.css` or `overlay.css`* - no color in a `.svelte` file, overlays never load the theme, a new pair needs a contrast line, and the native window has its own copy of the background.
- *Saved colors are settings, recent colors are not* - one notation, refused twice, 12 at most in Rust and in the page; removing one never chooses it, because choosing recolors the selected annotation.

## Recent list

- *The Recent list acts on what it shows* - search, pages of 50 and lazy thumbnails; a hidden selected capture stays selected but no batch action takes it; what limits the list, and why the store keeps the name of the capture file.

## Editing a placed text

- *A placed text is edited as a draft with the id of the text* - the layer keeps the old text until the commit, so every way out of the editor commits first; plus the field, scroll and baseline traps no jsdom test sees.

## Scrolling capture

- *Scrolling capture on a real screen* - what passed and what is refused, why an unchanged frame is not always a pause, and the pointer in lists; rerun `tools/scroll-capture-probe.py` and its `-mac` twin on an unused machine after a change.

## Tray menu

- *A capture from the tray menu is a source of its own* - same dispatch table as buttons and shortcuts, but no active window to capture; it waits for the menu to fade; the page owns the Recent list.

## Delayed capture

- *The countdown badge must never take the focus* - show and hide it only through `set_background_window_visible`; no Escape and no default shortcut on purpose; the waiting command alone ends the session.

## QR reader

- **The Scan QR mode (`qr`) is the region overlay with another purpose.**
  `RegionPickerSession` records a `RegionPurpose` at start, and
  `finish_region_selection` branches on it; the overlay page does not know
  which one it serves. A scan keeps its pixels in memory: no file in the save
  directory, no Recent entry, and it ends with `QrScanCompleted` instead of
  `CaptureCompleted`. Its cancel is `cancel_region_selection`.
- Decoding (`qr.rs`) is pure and runs in the Windows test build; the
  commands (`qr_scan.rs`) are gated like the other GUI modules. Rust copies
  the decoded text to the clipboard, because after a shortcut scan the main
  window is only coming forward and a webview clipboard write needs focus.
- **Only an `is_web_url` text is opened, and Rust checks again in
  `open_qr_url`**: the text came off a screen. On Windows links open through
  `ShellExecuteW`. `explorer <url>` reads commas as separators: measured with a
  local server, a URL with `?q=a,b,c` arrived intact through ShellExecute and
  not at all through explorer.

## Reading text

- *Reading text: what the two engines need* - the picture as exported, never a path; overlapping pieces, two passes on Windows and one at double size on macOS, with the measured errors; run `real_engine` with `--ignored` after a change.

## Command line

`cli.rs` parses (pure, tested on Windows too); `run()` and `cli_capture.rs` act.
The user-facing description is the README's *Command line* section.

- **`--output` decides where a capture command runs.** With it, the capture
  happens in the invoking process before Tauri is built (`run_without_app`), so
  there is no AppHandle, no settings, no logger and no Recent entry. Without
  it, the command is a request to the app: a second launch hands its argv to
  the running process, which emits the same `CaptureShortcut` event a global
  shortcut does (`handle_second_launch`). That is why `capture window` takes
  the active window and `capture screen` the display under the cursor.
- **A cold start cannot use that event**, because no webview listens yet. The
  mode waits in `StartupCapture` and the frontend collects it with
  `take_startup_capture` after its listeners exist. A second launch that
  arrives before that first collection is parked in the same slot instead of
  emitted (an event with no listener succeeds and reaches nobody); the last
  request wins. `take_startup_capture` is therefore also the moment Rust
  starts emitting: the frontend must register its listeners before calling it.
- **A release build prints nothing to a Windows terminal unless it attaches**
  (`attach_parent_console`): it is a GUI-subsystem program. Attach only on the
  paths that print, never on a normal launch. A terminal also does not wait for
  it, so read the exit code through `| Out-Host` or `Start-Process -Wait`.
- **Driving the app from a script without touching the installed copy:** build
  with another identifier, `npx tauri build --no-bundle --config <file>` where
  the file holds
  `{"identifier":"com.tstone1.screenpick.demo","productName":"ScreenPickDemo"}`.
  The identifier keys the data directory and the single-instance lock, so that
  build has its own settings and Recent list and does not hand its commands to
  the installed ScreenPick. The product name keys the Windows autostart entry:
  without it, startup refreshes the installed copy's entry to point at the demo.
  The demo takes every global shortcut the installed copy has not registered.
- **To drive that build's window over CDP**, build it with `--debug --features
  checks` and start it with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<n>`.
  The release build ignored the same variable (port closed, 2026-12-22).

## Platform Notes

- On macOS, window capture can enumerate only `Menubar`; this is the top-of-screen menu bar owned by ScreenPick next to the Apple menu.
