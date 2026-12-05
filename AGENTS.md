# ScreenPick Agent Notes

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
  remains installed for Svelte's JavaScript compiler API. `npm run check` runs
  both `--tsgo` and the classic checker: with svelte-check 4.7.6, a missing
  `.svelte` import passes tsgo but fails the classic check (measured using an
  isolated synthetic component). Keep both until that gap is fixed; recheck
  with a failing control before removing the classic pass. Watch mode uses
  the classic checker.
  `typescript` itself cannot move to 7 yet (measured 2026-11-05 with SvelteKit
  3.1.1 and svelte-check 4.7.8): TS 7 has no JavaScript API, so `vite build`
  and `svelte-kit sync` die with `Cannot read properties of undefined (reading
  'readFile')`, svelte-check refuses to start without TS 6 installed, and both
  packages declare a `^6` peer range. The tsgo pass still missed a missing
  `.svelte` import that the classic pass caught. Recheck when those peer
  ranges admit 7.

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

### Key Rust crates

- `xcap` (pinned `=0.9.8`) — screen/window/region capture. Pin is load-bearing:
  `capture_window_at_point` relies on `Window::all()` front-to-back order on macOS.
  The 0.9.8 update retains byte-identical macOS/Windows implementations and the
  public Window API from 0.9.6; recheck ordering before changing the pin again.
- `arboard` — clipboard image read/write.
- `tauri-plugin-global-shortcut`, `tauri-plugin-dialog` — capture shortcuts and file dialogs.
- macOS-only: `objc2-core-graphics` for Screen Recording permission preflight.

## Commands

- Install dependencies: `npm install`
- Frontend dev server: `npm run dev`
- Tauri desktop dev app: `npm run tauri dev`
- Frontend build: `npm run build`
- Gate before every commit: `npm run check` runs `typecheck` (svelte-check, tsgo and classic),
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
- Support macOS and Windows as first-class targets.
- Use ASCII-only console output in scripts and app diagnostics.
- On Windows, `cargo test` excludes the GUI modules (they are gated
  `cfg(not(all(test, target_os = "windows")))`), so it does **not** compile
  `lib.rs`, `capture.rs`, `settings.rs`, `region.rs`, etc. A green Windows
  `cargo test` only covers the pure modules — verify the rest with `cargo check`
  (or a real build), not `cargo test`.
- **Never compare `$state`-held objects with `===`, and never write a test that
  depends on that comparison under the default `node` environment.** Svelte's
  client runtime deep-proxies `$state`, so an object read back out of a state
  field is a *proxy*: it is never `===` to the raw object it wraps, and two
  state fields holding the same object hand out two different proxies
  (`this.document.capture === this.recentCaptures[0]` is false even when both
  are the same capture). Match on a stable key instead — `path`, or
  `workspaceKeyFor`.

  The suite cannot see this by default. `.svelte.ts` modules imported under
  `environment: "node"` (vitest.config.ts's default) are compiled in **SSR
  mode**, where `$state` is a plain value and no proxy exists — measured, not
  assumed: `util.types.isProxy` reports `false` for every state value there and
  identity comparisons hold. This cost a real bug that shipped for months:
  `#attachDocumentIdentity` matched the new document against the open capture
  with `capture === original`, which passed every node-mode test and could
  never be true in the app, so every capture kept a null `documentId` and every
  annotation save and crop re-base returned before touching disk (26.9.1).

  Any test whose subject is object identity, proxy behaviour, or reactivity
  therefore needs a `// @vitest-environment jsdom` docblock, which selects the
  client runtime. `editorDocumentIdentity.component.test.ts` is the worked
  example: its assertions go red against the old code under jsdom, and the
  identical file with the docblock removed passes against that same broken code.

  **That docblock is a comment, so nothing enforces it** — a typo in it, a
  config edit, or a change in how the runner selects per-file environments
  would return the file to the blind default silently and while staying green.
  So the file opens with a test that asserts the proxy is live (`openCapture`
  puts a capture into `$state`; reading it back must NOT be `===` to the object
  passed in). Copy that control into any new file that depends on the client
  runtime — and verify it can fail, by running the file once with the docblock
  removed, rather than trusting that it passed.

## Building & verifying

- For cumulative whole-codebase reviews, run `python3 tools/review-coverage.py
  --list remaining` before choosing the next batch. Each entry in
  `docs/review-coverage.json` records a dated review, the baseline revision,
  the Git blob ID of each fully reviewed path and its strategic recommendations.
  Credit requires both the same path and the same content. Review fixes before
  recording their new hashes. Run `--list excluded` to see the denominator's
  exclusions. Resolve findings each round and reassess the accumulated
  recommendations once the remaining count reaches zero.

- A canvas in WKWebView can accept an assignment to `filter` and export the
  original pixels. Start the Vite dev server and run
  `swift tools/blur-export-probe.swift` when changing the blur renderer. It
  decodes the production export and checks both sides of a black-white edge
  inside and outside the selected area.

- macOS screen shortcut, issue #2 (2026-12-02). ScreenPick 26.12.1 at
  `8b51149` on macOS 27.2.1 captured the correct display in all eight cases
  with a physical 2x Retina display on the left (1512 x 982 points) and a
  temporary 1x virtual display on the right (1600 x 900, top-aligned).
  The global shortcut was triggered at each center and at (1511, 450) and
  (1513, 450). Distinct colored test windows identified the display in each
  saved PNG. With bring-to-front off, the foreground test window received
  the next keystroke. With it on, ScreenPick owned the focused window.
  Both focus checks also passed on the Retina display alone.
  Repeated all eight cases with a physical HP 727pq over HDMI (2560 x 1440,
  1x) to the right of the Retina display, with their top edges aligned.
  At the centers and one point either side of the seam, (1511, 491) and
  (1513, 491), every PNG showed the expected test window at the native
  resolution (3024 x 1964 or 2560 x 1440). In all four positions the
  foreground test window received the next keystroke with bring-to-front
  off, and ScreenPick gained keyboard focus with it on.

- Verify Recent drag-out at the receiver. In 26.12.0 on Windows, immediate
  drops of a 3840 x 2160 capture after the first and second marks both sent
  the preceding image. Both passed after saving, and all four passed at
  1400 x 900. On macOS, starting the native drag from HTML dragstart could
  terminate the app. Start from a held pointer once the rendered file is ready.
  With the fix applied to 26.12.0, an AppKit receiver on macOS (1500 x 1056)
  and a TkinterDnD2 receiver on Windows (3840 x 2160) imported and saved
  each drop. Both marks arrived in their respective immediate and settled
  drops on both systems, pixel-identical to normal PNG exports. Releasing
  early during either Windows render sent no file. Both retries matched.

- Reading an incomplete annotation layer can yield a valid but shorter list.
  Keep that restore status by document ID across opens and workspace switches.
  Copy, export, reveal and drag must check it before exposing an image or
  replacing the saved layer. A successful edit save establishes a new layer.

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
- **Windows HDR capture:** `capture_backend` routes advanced-color displays
  through `windows_capture` (float scRGB WGC), normalizes by the target display's
  live `DISPLAYCONFIG_SDR_WHITE_LEVEL / 1000`, then encodes sRGB. xcap's 8-bit
  WGC output can clip before the app receives it; changing the saved PNG's gamma
  cannot recover those pixels. A window and its monitor can behave differently:
  reproduce with the actual failing window, not just a monitor capture. A prior
  non-reproduction did not establish a driver glitch. Regression checks need
  both an affected window and known SDR colors; a merely darker image is not
  proof of correct normalization. HDR highlights beyond SDR white are clipped
  on SDR export; this is not a perceptual tone mapper for HDR video.
  `src-tauri/examples/capture-color-probe.rs` exercises the production backend
  and generates a known-color chart; its header has the commands. Keep captured
  desktop images outside the repository.
- **Verifying capture-backend changes:** don't hand-drive the picker overlay
  (clicking a target window in it isn't scriptable). Use the color probe above:
  it calls `capture_backend`, the same boundary as `write_window_capture`, and
  saves xcap's uncorrected output alongside the result. Calling only
  `Window::capture_image()` bypasses the HDR correction. Its `--verify` option
  checks known colors, and `--display` also checks screen and region capture.
  **Look at the actual output PNGs** — pixel-statistic heuristics mislead (a
  correct light-theme Task Manager capture is ~60% near-white; a blank GDI
  failure can read 0% if it grabbed dark frame chrome). Capture a known
  GPU-composited window (Task Manager, Settings); this is how the v26.6.23
  blank-capture fix was confirmed.
- **The updater's minisign private key is the most safety-critical secret here.**
  It lives in the maintainer's own key store and in the `TAURI_SIGNING_PRIVATE_KEY` /
  `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repo secrets; the public key is committed
  in `tauri.conf.json`. Losing it permanently orphans every installed copy — a
  new key cannot sign for clients holding the old public key, so each user would
  have to reinstall by hand. It is unrelated to OS code signing and is not fixed
  by adding an Apple Developer ID or a Windows certificate. Never print, echo, or paste the private key
  into a tool call; regeneration and rotation live in
  [BUILD.md](BUILD.md#updater-signing-key).
- **A release with no `latest.json` updates nobody, and looks green.** When the
  signing secret is missing or empty, `tauri-action` logs "Signature not found
  for the updater JSON. Skipping upload..." and still succeeds. The release
  ships with installers and no manifest, and the failure only surfaces as users
  silently never updating. The `manifest` job in `release.yml` reads the file
  back from the draft and fails without an entry for each platform; BUILD.md's
  post-publish checks repeat that on the published release.
- **A signed-but-not-notarized macOS build also looks green.** If notarization
  credentials are missing or malformed the bundler logs `skipping app
  notarization` and succeeds; Gatekeeper then rejects the app on any machine
  that has never seen it. Never treat a successful signed build as verified —
  run `xcrun stapler validate` and `spctl`. Note this is a *different* key from
  the updater's minisign key, and losing it is recoverable. `release.yml`
  verifies the artifact when the credentials are present, and in this
  repository fails the macOS leg when they are absent (a fork builds ad-hoc).
  Setup, env-var precedence, and verification live in
  [BUILD.md](BUILD.md#macos-code-signing-and-notarization).
- **The signing identity is shared with `dblitz`, so rotating it is a two-repo
  event.** A Developer ID Application certificate certifies the team
  (`NVX72G8SJ8`), never one app, and Apple caps the account at 5 of them — so
  `dblitz` reuses this certificate and the same App Store Connect `.p8`
  notarization key rather than minting its own (since dblitz 26.7.6). Renewing
  or revoking it means updating `APPLE_CERTIFICATE` /
  `APPLE_CERTIFICATE_PASSWORD` / `APPLE_SIGNING_IDENTITY` in **both** repos'
  secrets. Forget one and that repo silently drops to
  signed-but-unverifiable on its next release — which, per the point above,
  still looks green.
- **Windows releases are signed with a certificate shared with the maintainer's
  other projects, so its login is a multi-repo matter.** A Certum Open Source
  Code Signing certificate (`CN=Open Source Developer Timo Stein`, valid until
  2027-10-07) whose key stays in Certum's service; `release.yml` logs in with
  `ssign`, an unofficial client built from a pinned commit, using two secrets of
  the GitHub environment `signing`. One code is one login: every signing job
  here is in the concurrency group `certum-signing`, **which GitHub does not
  share between repositories**, so never start a release or a rehearsal here
  while another project signs. `tools/sign-windows.cmd` and
  `tools/sign-windows.ps1` look more complicated than they need to be and are
  not: each part answers a failure already paid for. There is **no `.msi`**,
  because the client cannot sign one; `bundle.targets` must not go back to
  `"all"`. Local builds never sign (the sign command is in an overlay only the
  Windows release leg passes). The built client is kept in the Actions cache
  under a key made of `SSIGN_REV`, and **a release tag reads the entry that
  `sign-rehearsal.yml` saved on `main`**: after changing `SSIGN_REV`, run the
  rehearsal on `main` once, and never add `restore-keys` to that cache. Rules,
  rehearsal and the fallback by hand:
  [BUILD.md](BUILD.md#windows-code-signing).
- **Windows ships two builds, x64 and ARM64, and an installed copy never
  changes between them.** The updater asks for the key of the architecture it
  was compiled for (`windows-x86_64` or `windows-aarch64`), so an x64 copy on
  an ARM PC stays x64 under emulation. The ARM64 leg is cross-compiled on the
  x64 runner (`--target aarch64-pc-windows-msvc`); `ring` needs `clang` for
  that target. A `--target` that silently did not apply would publish an x64
  binary under the ARM64 key, which is why the release reads the PE machine
  type of the installed `screenpick.exe`, and the manifest job checks that
  each key points at its own architecture's installer. The ARM64 leg has built,
  signed and published since 26.10.4 (2026-10-17; also 26.11.0): its log reads
  `screenpick.exe machine type: 0xAA64`, and `latest.json` points
  `windows-aarch64` at the `_arm64-setup.exe`. No test runs natively on
  ARM64, nobody has installed it on an ARM PC, and installing the ARM64 setup
  over an x64 copy is untried.
- **The release matrix must stay `max-parallel: 1`.** `tauri-action` builds
  `latest.json` by read-modify-write against the release asset, so parallel legs
  can clobber each other's platform entries and produce a manifest that updates
  only one OS. Nothing fails; the manifest is just incomplete.
- **Post-release commits need a version bump.** A commit landing after a release
  tag without bumping the CalVer version silently ships in the *next* build while
  the titlebar still shows the old number. When a just-released feature "doesn't
  work", check `git log <latest-tag>..HEAD` before debugging: if the feature
  commit sits after the tag, the installed build simply predates it — it needs a
  version bump + rebuild, not a code fix. The titlebar version alone never proves
  a feature is present in the running build.
- **"Did the annotation save actually happen?" is answered on disk, not in the UI
  and not in the log.** An unsaved document is invisible from the front: the
  Recent thumbnail and drag-out both read `current.png`, and `create_document`
  seeds that file as a byte copy of `base.png` — so a document whose save never
  ran hands other apps a real, openable, un-annotated PNG that looks like a
  correct file. Read the store instead
  (`%LOCALAPPDATA%\com.tstone1.screenpick\documents\<doc-id>\`, macOS
  `~/Library/Application Support/com.tstone1.screenpick/documents/<doc-id>/`);
  three signals each say "never saved", and they agree or something else is
  wrong:
  - `annotations.json` is 2 bytes — the `[]` written at creation.
  - `current.png` has the same size *and* mtime as `base.png` — still the seed
    copy, never re-rendered.
  - the entry in `documents/index.json` has `updatedAt == createdAt` and
    `dirty: false`.

  **An editor crop is the cheapest probe**, because `applyCrop` calls
  `#persistCurrentDocument({ replaceBase: true })` unconditionally on success and
  that rewrites `base.png`. A `screenpick-crop-*.png` in the save directory whose
  `base.png` still holds the pre-crop capture at its creation timestamp proves the
  persist path did not run — no annotation needed, and no reliance on what the
  editor was showing at the time.

  ⚠ **On a build before 26.9.0 an empty diagnostic log proves nothing about the
  save path.** Three exits returned without logging anything — a refused
  `create_document`, a refused `replace_document_base` / `save_document`, and the
  `documentId` check inside `#persistCurrentDocument` — so "no errors in
  `logs/ScreenPick.log`" was read as "the save ran and something else is at
  fault", which is backwards. All three log from 26.9.0 on; on anything older,
  go to the store.

  **The fault those log lines were added to catch was found on the first
  occurrence and fixed in 26.9.1**, so this section now reads as history plus a
  live tripwire. The cause was `#attachDocumentIdentity` matching the new
  document against the open capture by object identity — impossible under
  Svelte's state proxies (see the `$state` bullet under Conventions). The two
  log lines that named it are worth recognising verbatim, because together they
  are the signature of a capture that can never be saved:

  ```
  WARN document identity not attached to the open capture (id=..., path=...)
  WARN save skipped: open capture has no documentId (path=..., annotations=N, replaceBase=...)
  ```

  The first is a post-condition in `#attachDocumentIdentity` and stays in place.
  If it ever fires again, the capture on screen has no `documentId` and every
  save from that point is a silent no-op — go straight to that method, not to
  the IPC layer, because nothing failed there.

- **A capture cannot be saved until its `create_document` resolves, ~40 ms after
  it appears — and work started inside that window can be damaged permanently,
  not just delayed.** Every write path returns early without a `documentId`.
  For an annotation that is harmless (the identity arrives and
  `#attachDocumentIdentity` schedules the save), but a crop or cut is not:
  `rebasedCapture` copies the `documentId` forward, so one started too early
  produces a capture carrying no id **at a new path**, which the arriving record
  can no longer match by path — unsaveable for the rest of the session, and
  invisible to the post-condition above precisely because the paths differ.

  Saves bind their capture and annotation snapshot before waiting for creation;
  shutdown drains both those waits and the store's write queues. Never read the
  live document after an await to decide which document an earlier edit belongs
  to. Crop/cut also compare a document generation across awaits, so switching,
  undoing or editing discards stale completion. Persistence identity is kept
  outside undoable state and restored onto early snapshots/workspaces by path.

  `#pendingCreates` is keyed by capture path because rapid captures overlap;
  creation of one capture must not release another capture's operation.

- **A drag or erase gesture must schedule a save when it ends.** Saving is
  scheduled by `#recordHistory`, and a gesture records history once, at its
  first change. A gesture that outlasts the 500 ms debounce therefore persists
  its mid-gesture state, and nothing writes the end state. No log line
  appears, because no save fails. Any new gesture that changes `annotations`
  after its first history entry needs the same end-of-gesture save, and a test
  that spans the debounce inside one gesture.

- **On macOS, Cmd-Q, the Dock's Quit and a logout never raise `ExitRequested`.**
  They arrive as AppKit's `terminate:`, and tao 0.37 has no
  `applicationShouldTerminate:`; until 26.12.0 the last 500 ms of edits were
  lost. `macos_terminate.rs` adds that method to tao's delegate class at
  runtime and refuses (with a log line) when a tao update brings its own, so
  after a tao bump look for `quit hook not installed` in the log. To test it,
  edit in a timer shorter than the save debounce, so only the quit flush can
  write, then read `annotations.json`; a build without the hook is the control.

- Startup quarantines unindexed document folders under `documents/recovered/`.
  A valid index can be a replacement written after corruption recovery, so its
  omission of an old folder never proves that deleting the folder is safe.
  Recovery tests must span corruption, a new capture, and a later startup.

- **A base raster is flushed before the manifest names it, and old base files
  are pruned only behind a readable PNG.** `replace_document_base` and
  `create_document` copy through `document_store::copy_synced`; the manifest
  write is durable, so a plain `fs::copy` before it could leave the manifest
  pointing at a file with its length and no data after a power loss.
  When older bases exist, `prune_stale_base_files` decodes the chosen PNG
  before deleting them. A truncated file can retain its signature. Test
  recovery with a real PNG and a replacement truncated after its signature.

- **A shortcut override of `[]` means "this mode is disabled"; an absent key
  means "use the defaults".** Both sanitizers drop a mode whose entries are all
  blank, which turns the first into the second. The settings state therefore
  sends and compares overrides through `#overridesToStore`, which keeps `[]`
  for a disabled mode whose draft holds only placeholder rows. Any new save
  path must go through it. A test for this area has to start from a stored
  `[]`: until 26.11.1 every test started from a mode with a chord, and a blank
  row in a disabled mode re-registered its default global shortcuts.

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
  the file holds `{"identifier":"com.tstone1.screenpick.demo"}`. The identifier
  keys the data directory and the single-instance lock, so that build has its
  own settings, an empty Recent list, and does not hand its commands to the
  installed ScreenPick. The installed copy still owns the global shortcuts.

## Platform Notes

- On macOS, window capture can enumerate only `Menubar`; this is the top-of-screen menu bar owned by ScreenPick next to the Apple menu.
