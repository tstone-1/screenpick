# Changelog

All notable changes to ScreenPick are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [CalVer](https://calver.org/) `YY.M.MICRO` versioning
(see [BUILD.md](BUILD.md#version-management)).

## [26.12.10] - Unreleased

### Added

- Save a flattened PNG and open it in Paint on Windows or Preview on macOS.
  Edits in the other app stay in the PNG.
- If ScreenPick restores default settings at startup, the editor shows the
  reason and the backup location when available. Dismiss the notice when done.
- Experimental builds can capture a scrolling region. Select the moving
  content, scroll down slowly and pause for two seconds to finish.

### Changed

- ScreenPick now compresses exported PNGs losslessly, including batch exports
  and command-line captures saved with `--output`.

### Security

- Updated the Linux-only dependency `zbus` to 5.19.3 and 6.12.0 for RUSTSEC-2026-0752.
  The macOS and Windows apps do not contain it.

## [26.12.9] - 2026-12-31

### Added

- On Mac, ScreenPick explains how to allow screenshots before the first capture if permission is missing.
- Double-click a `.screenpick` file in Explorer or Finder to open an editable copy, even when ScreenPick is already running.

### Changed

- Saved screenshots load in the background when ScreenPick starts. Before, the app could
  not react to shortcuts and clicks until all of them were read.

### Fixed

- Opening a `.screenpick` file while ScreenPick starts at login now brings the editor
  forward. Previously the document could open while the window stayed hidden.

### Security

- Updated the Linux-only dependencies `zbus` to 5.19.2 and 6.10.0 and `zvariant` to 5.15.2.
  The Windows and macOS installers do not include them.

## [26.12.8] - 2026-12-29

### Added

- **Pixelate** in the editor replaces an area with blocks of its average color.
  The exported image, the clipboard and a dragged file hold only the blocks, and
  the editor shows the same blocks while you work. A block is at least 16 pixels
  wide and high, also in a small area.
- **Step number** places circles numbered 1, 2, 3 on a screenshot. Each click
  takes one more than the highest number in it, so undo, delete and a changed
  number carry over to the next one. Number, color and radius can be changed
  later with Select.
- **Rotate, flip and resize** for the open image, in the properties panel.
  Annotations move with the picture: text and step numbers stay readable, and
  blur and pixelate keep covering what they covered. Turning or flipping back,
  or going back to the first size, gives the original pixels again.
- **Crop presets**: keep a crop at 1:1, 4:3, 16:9 or the proportions of the
  screen, in every drag direction and at the edges of the image.
- **The mouse pointer in captures**, on Windows and macOS: switch on "Show mouse
  pointer in captures" in Settings. It is off by default. A delayed capture
  shows the pointer as it is when the countdown ends; a region, window or display
  that you pick shows it where it was when you started the capture, if that point
  is in the picture.
- **Captures from the tray icon**: its menu starts a region, window or screen
  capture, and a submenu lists the ten latest captures and opens one in the
  editor.
- **A loupe for region selection**: the pixels around the pointer, eight times
  enlarged, with the middle one marked and its coordinates below. It shows the
  screen as it was when the selection opened and is never part of the capture.
- **Change a placed text**: double-click it, or select it and press Enter. Enter
  or a click elsewhere keeps the change, Escape brings the old text back, and an
  emptied text is removed. Each change is one undo step.
- **Dark theme**: ScreenPick follows the light or dark setting of the system, also
  while it is running. Captures, annotations and what you export do not change.
- **Saved colors**: the plus button in the color settings keeps the current color for
  every tool and for the next start, up to 12 of them. Point at a saved color, or
  reach it with the keyboard, to remove it.
- **Search in the Recent list**: from 11 captures on, a field above the list finds
  them by title and file name. Saving or dragging several captures takes only the
  selected ones that the list shows; it tells you how many others are selected.
  A capture made with an earlier version is found by its title only.
- A long Recent list shows 50 captures at a time, with a button for the next ones,
  and loads a thumbnail when you get near it. Point at a capture to read its full
  title and file name.
- **Read text** copies the text in the open image, or in an area selected with
  Rectangular selection, on Windows and macOS. The text recognition of the system
  reads it on your computer. It gets the image as you would export it, so what is
  blurred, pixelated or erased is not read.
- **Editable copies**: Save editable copy in the properties panel writes the open
  image with its annotations to one `.screenpick` file, and opening that file lets
  you change every annotation again. **The file holds the original image, also what
  you blurred, pixelated or erased.** To share a picture, use Export.
- **Open button** above the Recent list, for image files and editable copies. Both
  can also be dropped on the window.
- The light theme is easier to read: text, field borders, switched-off switches
  and disabled buttons have more contrast, and every control shows the same ring
  when you reach it with the keyboard.

### Fixed

- **A blur no longer shows a trace of the original at the border of the image.**
  Where a blurred area touched the edge or a corner of the image, or ran next to
  an area removed with Erase area, the outermost pixels came through weakly in
  the exported or copied image. Images saved by an earlier version keep that
  trace: if a blur in one of them reaches the border and hides something
  confidential, export it again with this version, or replace the image where you
  have shared it. A blur away from the border was not affected.
- In a window of the smallest width, the color settings no longer run out of the
  properties panel.
- After picking a color, its preview no longer comes back when the pointer has
  already left the image or moved on.
- A text in the exported or copied image is now at the same height as in the
  editor. It was a little too high, about a tenth of its size.
- A second text placed directly after a first one is no longer lost when the next
  click is on Export, Copy or Undo.
- A text you are still typing is no longer lost when a new capture opens or when
  you quit.
- The image no longer moves out of place while you type a text that reaches past
  its edge.

## [26.12.7] - 2026-12-27

### Added

- The editor follows the trackpad: two fingers move the view when the image is
  larger than the canvas, and a pinch zooms. A mouse wheel moves the view up and
  down, with Shift sideways.

### Changed

- Zooming with a pinch or Ctrl+wheel keeps the point under the pointer in place.
  On Windows a pinch now zooms as far as the fingers move, not 10% per event.
- Updated frontend and Rust dependencies within their ranges.

### Fixed

- On macOS, a window capture of a browser in full screen contains the whole
  window. Microsoft Edge shows its tabs and toolbar as separate windows there,
  and only that strip was captured.

## [26.12.6] - 2026-12-26

### Added

- **Delayed screen** captures the display under the cursor after a countdown of 3,
  5 or 10 seconds, so that a menu or a tooltip can be opened first. The countdown
  is shown in the corner of that display and is not in the picture. Click it, or
  request the capture again, to cancel. It has no default shortcut; Settings can
  give it one. On the command line it is `screenpick capture screen-delay`.
- Images you already have can be annotated. Drop image files on the window, or
  press Ctrl/Cmd+V to open the image on the clipboard as a new document. PNG,
  JPEG, GIF, WebP, BMP and TIFF files up to 256 MB and about 67 megapixels are
  accepted, 8 files at a time. The first one opens, the others go to Recent.

### Changed

- Ctrl/Cmd+V pastes what was copied last. A copied selection still goes into the
  open screenshot; once another program puts an image on the clipboard, that
  image opens as a new document.

- The type check fails when `svelte-check` stops without saying that it finished.
  Its exit code alone could report such a run as passed.

## [26.12.5] - 2026-12-22

### Fixed

- On Windows, ScreenPick ignores WebView2 environment settings inherited from the
  program that opened it. They could enable remote debugging or change the
  browser runtime or profile. Administrator policies still apply.

### Changed

- Updated Tauri to 2.13, with the dialog plugin 2.9 and the drag plugin 2.2.
- The macOS update archive on the release page carries the version in its name,
  and an installed ScreenPick downloads updates through GitHub's API address for
  the file. The signature check is unchanged.
- Type checking runs on TypeScript 7.1.
- Updated frontend and Rust dependencies within their ranges.

## [26.12.4] - 2026-12-12

### Fixed

- Region capture and QR scans stop at the edge of the display. Cancelling a
  selection discards the drag even if the overlay stays open.
- A late capture result no longer clears a newer request. Repeated clipboard
  shortcuts no longer confirm work that was skipped.
- Removing pasted images keeps the remaining marks in paint order. Crop and
  cut controls stay above pasted images, and ellipse selection follows the outline.
- Sharing checks the selected document for save failures and incomplete blur
  layers. Releasing a drag or editing during preparation stops the handoff.
- Manual update results remain visible and folder dialog failures are reported.

### Changed

- Updated frontend and Rust dependencies within their ranges, including jiff
  1.1.1, rand 0.10.5 and unicode-segmentation 1.14.0.

## [26.12.3] - 2026-12-11

### Security
- serde_json 1.0.157 (RUSTSEC-2026-0649, RUSTSEC-2026-0650, RUSTSEC-2026-0659): a `RawValue`
  read from a map skipped JSON validation, deeply nested input could overflow the stack, and a
  `bool` map key could produce an error message that is not UTF-8
- serde 1.0.230; 1.0.229, which the lockfile held, was yanked

### Changed

- Updated frontend and Rust dependencies within their ranges, including Svelte
  5.60.2, SvelteKit 3.5.1, Vite 8.4.2, rustls 0.23.48 and clipboard-win 5.5.0.
  Tauri stays on 2.12 (see BUILD.md, Dependency Pin Notes).

## [26.12.2] - 2026-12-05

### Changed

- Updated Rust and frontend dependencies.

### Fixed

- The crop dimensions stay on one line even when the selection is narrow or the image is zoomed out.
- When an export, copy, crop, cut or drag fails with an error from the app's native side, the status line shows that error's message instead of `[object Object]`.

## [26.12.1] - 2026-12-02

### Fixed

- Dragging an edited screenshot from Recent now delivers the latest annotations.
  If you release before the PNG is ready, ScreenPick prompts you to drag again.
- Fixed a macOS crash when starting a drag from Recent.
- Updated the Rust dependency `pin-project-lite` to 0.2.19, which fixes a
  memory-safety bug in the withdrawn 0.2.18 release.

## [26.12.0] - 2026-12-02

### Changed

- Updated Rust and frontend dependencies.

### Fixed

- macOS: quitting with Cmd-Q or from the Dock, and logging out, no longer lose
  an edit made in the last half second. Those quits skipped the save that
  closing the window already waited for.
- A blur now appears in exported and copied PNGs on macOS. Batch export keeps
  the annotations that belonged to each selected image when export began.
- If a saved annotation layer cannot be fully restored, viewing or sharing
  the capture preserves its files. ScreenPick explains why it cannot share
  that image.
- Cropping and cutting keep visible arrowheads and thick strokes. Selecting
  or erasing a freehand line follows its painted curve.
- Window capture now identifies ScreenPick by its process. Other windows with
  ScreenPick in their title can be captured. On macOS, the screen picker
  locates the cursor correctly across displays with different scales.
- A QR scan can return both light-on-dark and dark-on-light codes from the
  same selection. Selected text in the QR result can be copied normally.
- Rapid shortcut edits keep their order, and startup update checks respect
  the saved preference even when loading settings takes longer.
- Document recovery checks that a replacement PNG decodes before pruning
  the previous base image. A custom capture folder that becomes available
  after launch can be used again without restarting.

## [26.11.3] - 2026-11-28

### Changed

- Dependency updates (Rust crates and npm packages, patch and minor releases).

### Fixed

- In a window narrower than about 1250 px the canvas and the toolbar ran under
  the properties panel: the grid showed through it, the fitted capture was
  partly covered and Export was cut off. The toolbar now drops its labels as
  the window narrows (Read QR and Fit first, then Copy and Export), and every
  button stays visible down to the minimum size.
- At the minimum window height the canvas ran below the status bar and the last
  annotation tools were out of reach. The tool rail now fits, and scrolls if
  the window is lower still. The properties panel scrolls too.

## [26.11.2] - 2026-11-17

### Added

- QR reader. The new **Scan QR** mode (button, and Ctrl+Shift+Alt+R on
  Windows, Cmd+Shift+Option+R on macOS) opens the region selector; drag
  around a QR code and its text is copied to the clipboard and shown in the
  sidebar. The scan saves no image and adds nothing to Recent. **Read QR** in
  the editor reads the codes in the open capture. A link gets an **Open link**
  button; only http and https links can be opened, and nothing opens by
  itself. Light-on-dark codes and several codes in one selection are read.
- `screenpick capture qr` starts a scan from the command line.
- Hold Shift while drawing an arrow to lock it to horizontal, vertical or
  45 degrees, and while drawing a shape to give it equal width and height (a
  square, a circle). Pressing or releasing Shift mid-drag takes effect at once.

### Changed

- Dependency updates (Rust crates and npm packages, patch and minor releases).

### Fixed

- "Release notes" and "Download from GitHub" open the browser through the
  Windows shell instead of `explorer`, which drops links that contain a comma.

## [26.11.1] - 2026-11-10

### Fixed

- Adding an empty shortcut row to a capture mode whose shortcuts you had all
  removed no longer turns that mode's default global shortcuts back on.
  Neither does changing a setting while that empty row is shown.
- After a power cut shortly after a crop or cut, the next start could delete
  the document's previous image and leave a document with no readable image.
  The new image is now written to disk before the document points at it, and
  older images are only removed once the current one reads as a valid PNG.
- Closing a document whose folder could not be fully deleted left it
  half-deleted and still indexed. Its entry is now removed first, and whatever
  stays behind is moved to `documents/recovered` at the next start.
- A "Save N images as..." export that failed partway through writing a file no
  longer leaves a broken PNG under the export name.
- `screenpick capture ... -o shot.png` with a bare file name now also flushes
  the folder entry, so a power cut right after the capture cannot lose the new
  file's name.
- Shortcuts that use Delete with a modifier, such as Ctrl+Delete, can now be
  recorded. A plain Backspace or Delete still clears the field.
- Undo no longer reverts two property edits at once when the selection was
  cleared while a slider or colour edit was still held.
- A right-click on the canvas while typing a text annotation no longer leaves
  the text unfocused and uncommitted.
- Crop and cut screenshots again get filenames with the size separated, such
  as `cut-100-x-80.png`; since 26.11.0 they came out as `cut-100-80.png`.
- A cut is refused when pasting the cut area back would not fit next to the
  cover the cut leaves behind.
- The diagnostic log now names a document whose annotations could not be read
  or were partly invalid at startup, and says "cut" rather than "crop" when a
  cut result is discarded.

### Changed

- Building from source needs Node.js 26 or newer. The requirement moved with
  26.11.0; the README still said 24.
- Document titles are limited to 256 characters.
- CI pins GitHub's own actions by commit, as the release workflows do, and the
  release build no longer uploads a Rust build cache that no later run could
  read.
- Updated frontend and Rust dependencies within their ranges, including Vite
  8.3.7, wry 0.57.2 and zip 9.5.0. The test environment moves to jsdom 31.

## [26.11.0] - 2026-11-05

### Added

- *Flip direction* for a selected arrow swaps its tail and head. A bent arrow
  keeps its curve, and the flip is one undo step.

### Changed

- Image sizes show a multiplication sign: `1028 × 642` instead of `1028 x 642`.
  This covers the Recent list, the title bar, the side panel, the crop and
  selection readouts, the screen picker, and the titles of new crops and cuts.
  Command-line output keeps the ASCII `x`.
- Updated frontend and Rust dependencies within their ranges, including Tauri
  2.12.5, Svelte 5.57.3, Vite 8.3.6 and Vitest 5.1. The typed IPC generator
  moves to specta / tauri-specta 2.0.0-rc.26, which regenerates the TypeScript
  bindings with separate serialize and deserialize types.

### Security

- The updater plugin 2.14.1 uses `zip` 9, which fixes RUSTSEC-2026-0367,
  RUSTSEC-2026-0368 and RUSTSEC-2026-0369. They had been accepted since
  26.10.4 as unreachable behind the updater's signature check.

## [26.10.4] - 2026-10-17

### Added

- A native Windows ARM64 build, `ScreenPick_<version>_arm64-setup.exe`, signed
  like the x64 one and updated through its own entry in the updater manifest.
  ARM PCs that installed the x64 build keep running it emulated and keep
  updating it; install the `_arm64-setup.exe` to switch.

### Changed

- The *Copy* button confirms a successful copy: for about a second and a half
  it shows a check mark and *Copied* in the accent colour. A failed copy is
  reported in the status line and the button does not confirm it.
- Installing an update no longer waits indefinitely for pending edits to be
  saved: after five seconds it goes ahead and logs that the save did not
  finish.
- The release workflow pins GitHub's own actions to commit hashes, like the
  third-party ones, and updates `rustls` to 0.23.46 for four advisories.

### Fixed

- A slider or colour edit still being dragged when a new capture opened was
  saved with its value from half a second into the edit, not the final one.
- Exporting over an existing file writes a temporary file and renames it, so a
  failed export no longer destroys the image it was replacing. The command
  line's `--output` does the same and now also flushes the file to disk
  before the rename.
- A cut that could not be pasted back, because the document already holds
  large pasted images, is refused up front. It used to remove the pixels and
  then refuse the paste.
- The four stacking-order buttons sit in their grid, the display you just
  picked in the screen picker is no longer dimmed, and the recent-colour
  swatches wrap instead of running off the panel.
- The region and window selectors react to the left mouse button only, and a
  region drag interrupted by the system ends cleanly.

## [26.10.3] - 2026-10-09

### Changed

- The Windows installer, `screenpick.exe` and the uninstaller are code-signed.
  Windows shows the publisher as *Open Source Developer Timo Stein*. The
  certificate is new, so SmartScreen can still warn the first time the
  installer runs. See *Code signing policy* in the README.
- The release workflow no longer repeats the tests when CI has already passed
  the tagged commit, takes `cargo-audit` as a released binary instead of
  compiling it, and keeps the built Windows signing client in a cache.
- The release workflow fails when `latest.json` is missing or lacks a
  platform, and when the Apple signing secrets are not set.
- A command-line option given twice is an error. `--help` now lists `-o` and
  the `--option=value` form.
- The unused `@tauri-apps/plugin-global-shortcut` npm package and the unused
  notification permission of the main window were removed.

### Fixed

- After a crop or cut was undone or redone, *Save image as...* on the Recent
  entry saved the wrong image, with the annotations in the wrong place. The
  Recent entry now follows undo and redo.
- Installing an update on Windows could lose annotations made in the last
  moments before the installer started. The open screenshot is saved before
  the install begins.
- When the chosen save folder had been deleted or renamed, every settings
  change and every capture failed. Settings can be changed again, and a
  missing save folder inside the user profile is created at the next capture.
- A settings file that cannot be read is kept as a backup instead of being
  overwritten at startup.
- `screenpick capture <mode>` sent while ScreenPick was still starting did
  nothing. The capture now starts once the window is ready.
- Picking a display in the screen picker could, rarely, be reported as
  cancelled.
- Undo and redo no longer reset zoom and pan.
- Copying a large selection failed with "Selection is too large". It now
  reaches the clipboard; only pasting it into the screenshot or cutting it is
  refused.
- Pressing a slider or the colour input without changing the value left an
  undo step that did nothing.
- A strongly bent arrow whose ends are close together lost its shaft.
- `--output` no longer leaves a truncated file when writing fails.
- A failed copy to the clipboard after a capture is reported in the status
  line.
- Dragging a capture out of Recent showed the whole screenshot at full size
  under the pointer. The preview is now a small thumbnail.

### Removed

- The Windows `.msi` package. The `-setup.exe` is the only Windows installer:
  the signing service used cannot sign an `.msi`. If you installed ScreenPick
  from an `.msi`, uninstall it once in Windows *Settings* → *Apps* and install
  the `-setup.exe`; otherwise the next update installs a second copy beside
  it.

## [26.10.2] - 2026-10-07

### Added

- Bent arrows. A selected arrow shows a round handle on the middle of its
  shaft; dragging the handle bends the arrow into a curve through that point,
  and the head turns with the curve. Dragging the handle back onto the straight
  line makes the arrow straight again. Dragging the arrow anywhere else moves
  it, as before.

### Changed

- Pen strokes are drawn as a smooth curve. A slow stroke no longer shows the
  steps of single pixels and a fast one no longer shows a corner at every
  point. This applies to strokes in existing documents too, on the stage and
  in the exported image; the stored points are unchanged.

## [26.10.1] - 2026-10-06

### Added

- Command line. `screenpick capture region`, `window`, `screen` and
  `screen-pick` start a capture in the running app as the mode's shortcut does,
  and start the app in the tray first when it is not running.
  `screenpick capture screen --output <file.png>` and
  `screenpick capture region --rect <x,y,width,height> --output <file.png>`
  capture without any window and without the app running; `--display <n>`
  selects the display and `screenpick displays` lists them. See the README.

### Changed

- Starting ScreenPick with an unknown command word, such as a mistyped
  `captur`, prints an error and exits with code 2. Before, every argument was
  ignored and the window opened. Unknown options starting with `-` are still
  ignored.

## [26.10.0] - 2026-10-06

### Fixed

- Dragging an annotation, or erasing several annotations in one stroke, for
  longer than half a second now saves the final result. Before, the saved
  screenshot kept the position from half a second into the drag, or still
  contained the annotations erased later in the stroke, until the next edit.
- Closing a capture immediately after taking it no longer leaves a document
  behind that reappears at the next start.
- The "Download from GitHub" and release-notes links in the update notice open
  the releases page in the default browser. Before, they did nothing on macOS
  and opened a bare in-app window on Windows.
- Keyboard shortcuts such as Ctrl+Z and Delete keep working after using a
  slider, checkbox or color control in the tool panel.
- A screenshot whose saved annotations contain a shape with a negative size or
  a pen stroke with a single point now opens and exports; the invalid
  annotation is dropped.

### Changed

- Pen strokes, arrows, shape outlines and cut seams on the editing stage now
  scale with the zoom, as text already did, so the stage shows the thickness the
  exported image will have. Exported images are unchanged. A stroke on a
  zoomed-out capture looks thinner on the stage than before.
- A global shortcut can only be recorded without a modifier for the function
  keys and Print Screen. A bare punctuation or arrow key is no longer accepted;
  shortcuts already saved are not changed.
- The diagnostic log keeps up to 1 MB per file and the last three files instead
  of a single 40 KB file.
- A failed capture is written to the diagnostic log with the call that failed.
- The public-safe push check also applies the commit-message rules of the shared
  policy to pushed commits and tags, and scans UTF-16 text files.
- Updated to SvelteKit 3 and adapter-static 4, and to Tauri 2.12.1 with its
  plugins. SvelteKit's configuration moved from `svelte.config.js` into
  `vite.config.js`, and library modules are imported through the `#lib` subpath
  import instead of the removed `$lib` alias. The `cookie` override is gone;
  SvelteKit 3 depends on a fixed version directly.
- CI compiles the Windows capture code on every push, the release workflow runs
  `cargo audit`, and both workflows pin third-party actions to commit hashes.

## [26.9.3] - 2026-09-25

### Fixed

- Windows captures of Edge and other windows on HDR displays no longer rely on
  an 8-bit capture that can wash out colors and clip text. Capture now preserves
  float pixels until conversion to SDR, using the target display's current SDR
  white level. Screen and region captures use the same correction.
- Switching captures during autosave preserves the outgoing annotations;
  pending crop/cut results cannot overwrite a different document.
- Undo and reopening captures edited before initial document creation preserve
  their identity, so later changes continue to save.
- Startup preserves unindexed document folders under `documents/recovered/`
  instead of deleting screenshots left behind by an earlier index recovery.
- Failed settings writes leave runtime settings unchanged, and failed shortcut
  edits restore the previously registered hotkeys.
- Region capture keeps its original display when the primary display changes
  while the selection is open.
- Updated rustls to 0.23.45 for RUSTSEC-2026-0285.
- The public-safe push check now examines the committed objects being pushed,
  including history and other refs, instead of scanning working-copy files.

### Changed

- Updated compatible frontend and Rust dependencies, including Tauri 2.11.6
  and the updater plugin 2.12.0.
- Added TypeScript 7 checking through Svelte's tsgo mode, alongside the classic
  TypeScript 6 check that still catches missing Svelte component imports.

## [26.9.2] - 2026-09-14

### Added

- Rectangular selection for copying or cutting a screenshot section and pasting
  it elsewhere in the same screenshot. Pasted sections can be moved, undone,
  saved, and exported with annotations. Cutting leaves a white source area.
- Copy, Cut, and Paste controls and Ctrl/Cmd+C, X, and V shortcuts for selected
  screenshot sections.

### Fixed

- Zoomed screenshots now stay centered within the viewport, allowing every edge
  to be reached by panning, including the bottom of tall captures at 131% zoom.
- Screenshot pixels and annotation overlays now align at the image edges.

### Changed

- Updated frontend and Rust dependencies, including Vite 8.3, Lucide 1.46, and
  xcap 0.9.8. Removed obsolete `time` and `alloc-stdlib` compatibility pins after
  verifying the current dependency versions build together.

- Vitest 4 to 5 (test tooling only — nothing in the shipped app changes).
  `clearMocks` is on by default there, hoisted `vi.mock`/`vi.hoisted` calls must
  be top level, and `test.sequential` is gone; none of those affected this
  suite. The per-file `// @vitest-environment jsdom` docblock still selects the
  client runtime, which matters because one test file's correctness depends on
  it — verified by running that file both ways rather than by reading the
  release notes.
- Test runs reuse Vite's module transforms between invocations
  (`fsModuleCache`), which takes the full suite from 4693 ms to 4071 ms and a
  single file from 3413 ms to 2900 ms (medians of five interleaved A/B pairs;
  the two distributions do not overlap). The cache invalidates on a source
  edit — verified by mutating a source file after priming it and watching the
  right seven tests go red — and lives inside `node_modules`, so it needs no
  new gitignore entry.
- The document-identity regression test now opens with a check that Svelte's
  `$state` really is proxying. The docblock that selects that runtime is a
  comment, so nothing enforced it: a typo or a config change would have
  returned the file to the blind default silently, and every assertion in it
  would have gone on passing against code that is broken in the app.

## [26.9.1] - 2026-09-04

### Fixed

- **Annotations were never written to disk, so dragging a capture out of the
  Recent strip handed over the un-annotated original.** This is the fault
  26.9.0 added logging for, caught on its first occurrence: draw on a fresh
  capture, drag it into another app, and the receiving app got the pristine
  screenshot without the pen strokes. Crops behaved the same way — the cropped
  PNG reached the save folder and never reached the document behind it.

  A capture is upgraded with its document identity when `create_document`
  resolves a few milliseconds after the capture appears. That upgrade matched
  the new record against the open capture by object identity
  (`capture === original`), and Svelte's client runtime deep-proxies reactive
  state: an object read back out of a `$state` field is a proxy, never `===` to
  the object it wraps. The match therefore failed every single time, the
  capture kept a null document id, and every later save and crop re-base
  returned before touching disk. The match is now on the capture's path, which
  is unique per capture.

  The reason this shipped is that the test suite could not express it:
  `.svelte.ts` modules imported under Vitest's `node` environment compile in
  SSR mode, where `$state` is a plain value and identity comparisons hold. The
  regression test runs under jsdom, where the client runtime is used; the same
  file with that one line removed passes against the broken code.

- **A crop or cut in the first moments after a capture left that screenshot
  unsaveable for the rest of the session.** A capture becomes a document about
  40 ms after it appears, and a re-base started before that carried no document
  identity forward — the record, when it arrived, could no longer find the
  cropped image, so every later annotation on it was silently dropped. Crop and
  cut now wait for that round trip before re-basing.

  Quitting in the same window could also lose an annotation: nothing had
  scheduled a save yet, so the exit handshake found no pending work and let the
  process go. It now waits for the same round trip before deciding there is
  nothing to write.

## [26.9.0] - 2026-09-03

### Fixed

- **A save that quietly did nothing now says so.** A document can reach a state
  where every annotation save and every crop re-base returns before touching
  disk — the annotation layer stays empty, `current.png` stays the pristine copy
  made at capture time, and dragging that capture into another app therefore
  hands over the un-annotated original. Seen in the wild: an editor crop wrote
  its cropped PNG to the save folder and never reached the document behind it,
  four times across four days, with nothing on screen and nothing in the
  diagnostic log to show for it.

  The reason it left no trace is that three separate exits on the save path
  reported nothing at all: a refused `create_document` (which leaves the capture
  with no document identity, so it can never be saved), a refused
  `replace_document_base` or `save_document`, and the identity check inside the
  persist itself. All three now write to the diagnostic log, and a refused
  `create_document` also raises the status bar's "Not saved" badge instead of
  failing invisibly.

  **This release does not fix the underlying fault** — it has not been
  reproduced, and the code path involved is unchanged across every release back
  to 26.7.7. It makes the next occurrence name itself in
  `logs/ScreenPick.log`, which is what a diagnosis needs.

### Changed

- Rust and npm dependencies refreshed within their existing ranges
  (`tauri-plugin-updater` 2.10.1 to 2.11.0, `tauri-plugin-notification` 2.3.3 to
  2.4.0, `uuid` 1.24.1 to 1.26.0, and others). No major versions taken:
  TypeScript 7 is excluded by `@sveltejs/kit@2.70.3`'s peer range
  (`^5.3.3 || ^6.0.0`), and `@types/node` stays on 24 to match the Node version
  pinned in `.nvmrc` and every CI job.

## [26.8.1] - 2026-08-18

### Fixed

- **A crash between a crop/cut's two save steps could restore annotations in
  the wrong places.** Re-basing the image and writing the annotation layer are
  two separate steps, and a crash, full disk, or forced quit between them left
  the cropped image beside the pre-crop annotations — which then restored
  offset by the crop origin, silently. The annotation layer is now stamped
  with the image it was drawn against; on restore, a layer whose image no
  longer matches is dropped (the screenshot itself is kept) and the mismatch
  is logged, instead of placing every annotation wrongly. Documents saved by
  older versions restore unchanged.
- **A document creation that failed partway left an invisible folder behind
  forever.** Startup now removes document folders that no manifest entry
  references — and refuses to remove anything whenever the manifest could not
  be read, so a recovered-from-corruption session never loses folders the
  recovery promised to keep.
- **Saves are now durable against power loss on macOS one step further:** the
  atomic-write primitive syncs the containing directory after the rename, so a
  completed save can no longer be rolled back to the previous file content by
  a power cut. (Windows has no equivalent directory handle; behavior there is
  unchanged.)

- **The Recent pane now shows your annotations, and dragging a capture out
  delivers them.** The strip's thumbnail always rendered the un-annotated
  original instead of the annotated image, and dragging a capture out right
  after editing could hand the OS a copy missing the newest marks (the
  annotated file is written on a short delay, and the drag could win the
  race). Thumbnails now show the annotated image as of the last save and
  refresh after every save; pressing a Recent card flushes any pending save
  before a drag can begin. A drag completing before an in-flight save still
  gets the previous save's content — the window is now much smaller, not gone.

### Changed

- The capture-trust check (which paths the app accepts as its own captures)
  was consolidated into one pure, parameter-driven module with the trust
  decision fully unit-tested; behavior is unchanged.
- All four picker windows (region, screen overlay, screen list, window
  picker) now have behavior tests covering cancel, confirm, and double-submit
  guards.
- Settings and shortcut-editor state moved out of the capture orchestrator
  into a dedicated `settingsState` store, mirroring the editor/document-store
  split; consumers were re-pointed, behavior is unchanged.
- The status line is now its own `statusLine` module written to by both the
  capture and editor surfaces, so editor components no longer import the
  capture orchestrator to report results.
- A newly added tool now gets a properties panel by default (the panel check
  is an exclusion list instead of an enumeration that silently missed
  additions).
- BUILD.md's release checklist now matches CI: the macOS bindings drift guard
  runs automatically on every push and as a tag gate; README describes the
  diagnostic log accurately (failures and key lifecycle events); ROADMAP #11
  trimmed to the genuinely open picker-route test gap.

## [26.8.0] - 2026-08-06

### Fixed

- **Quitting immediately after an edit could lose that edit.** The exit
  handshake waited only for a document save whose debounce timer had not fired
  yet; a save already in flight was invisible to it, so quitting during the
  write let the process die mid-save. Saves for one document could also overlap
  and land out of order, leaving an older annotation layer on disk. Saves are
  now serialized per document and the exit handshake waits for all of them.
- **A finished picker selection could act on the wrong session.** Confirming a
  selection whose session had already been cancelled (for example via Escape
  racing the click) was treated as an unconditional cancel — if a new picker
  session had started in the meantime, the stale confirmation tore it down and
  captured with the old selection. A finish on a dead session now just reports
  it was cancelled.
- **The screen-capture hotkey ignored "Bring to front on hotkey capture".**
  With ScreenPick closed to the tray and the setting off, capturing the screen
  under the cursor popped the main window to the foreground anyway; it now
  honors the setting the same way the window-capture hotkey does. A main window
  that was visible before the shot still comes back afterwards.
- **Flipping a setting during the first moments after launch could reset the
  others.** A settings save that raced the initial settings load wrote built-in
  defaults over the stored save folder and shortcuts, and could clear the
  stored "last run" version that drives the macOS screen-recording re-grant
  notice after updates. The backend now keeps its own fields regardless of what
  a save sends, and the app refuses to save until settings have loaded.
- **A hand-edited or truncated annotations file no longer breaks the editor.**
  Structurally incomplete annotation entries (missing points, malformed
  geometry) are dropped on load instead of crashing the document open on every
  attempt; oversized document manifests and annotation layers are set aside and
  reported the same way corrupt settings already were.
- **Releases are now type-checked.** The release pipeline ran tests but not the
  TypeScript/Svelte check, so a type error that still produced valid JavaScript
  could ship installers while regular CI failed in parallel.
- **A chord bound twice under different modifier spellings now surfaces in the
  editor** instead of only as a registration failure. `Cmd+Alt+Shift+4` and
  `Cmd+Shift+Alt+4` are one chord to the OS but two different strings, so a
  duplicate went unnoticed until the second registration was refused — with an
  error that names no owner. Accelerators are now compared in a canonical form
  (modifiers deduplicated and ordered, `CommandOrControl` resolved per platform).
- **Moving between two shortcut fields could swallow the next chord.** The old
  field's re-register and the new field's suspend were independent async
  handlers, so the re-register could land last and leave the global shortcuts
  armed while recording — at which point the OS consumed the chord instead of
  the recorder. Those steps now run strictly in order.

### Changed

- **A recorded shortcut now takes effect when you click away from the field.**
  Recording used to write to a draft that did nothing until you found the
  "Apply shortcuts" button at the bottom of the section — so the natural way to
  check a new binding, pressing it, always failed, and the assignment looked
  broken rather than unsaved. Blur is now the commit point and the Apply button
  is gone. Removing a row saves itself, because the click that removes it also
  blurs the field and that blur runs first, on the pre-removal draft.

### Added

- **Each shortcut row says whether it is live**: `Active` once the OS accepted
  it, the reason if it refused, or `Already used by another mode` when the same
  chord is bound twice. The status is hidden while a field is focused, where it
  would describe the previous binding — recording suspends the global shortcuts,
  so nothing is registered until blur.

## [26.7.7] - 2026-07-26

### Fixed

- **macOS: the picker overlay bled into the capture.** Region captures came out
  with the selection rectangle's teal tint baked in (and the window/screen
  paths could keep their overlay or the main window in the shot). The pickers
  hid the overlay and then slept to let it leave the compositor, but a
  synchronous Tauri command runs on the main thread — the same thread that has
  to apply the hide — so the sleep blocked the very work it was waiting for.
  The hide/settle/capture sequence now runs off the UI thread.
- **macOS: the default capture shortcuts were unusable or harmful.** Region
  defaulted to `Cmd+Shift+4`, which is the system screenshot hotkey — the
  WindowServer handles it first, so ScreenPick never saw the press. Screen and
  window defaulted to `Cmd+Shift+S` and `Cmd+Alt+W`, which a global hotkey takes
  away from every other app ("Save As", "Close All Windows"). The macOS defaults
  now add Option: `Cmd+Shift+Alt+4` / `+S` / `+W`, with `Cmd+Shift+Alt+D` for
  "Pick display". Windows defaults are unchanged, and existing custom shortcut
  overrides are untouched.
- The editor's Copy and Export buttons no longer change width while the action
  runs, which nudged the whole button cluster sideways on every click.
- **The shortcut recorder could not record a chord ScreenPick already owned.**
  A registered global shortcut is consumed by the OS system-wide, including
  while ScreenPick has focus, so the recording field never received a key event
  for it — pressing a mode's current binding, or one another mode held, did
  nothing at all. The global shortcuts are now released while a shortcut field
  has focus and re-armed when it loses focus.
- **Every log record was written to the log file twice.** `tauri-plugin-log`'s
  builder defaults to `[Stdout, LogDir]` and `target()` *appends* to that, so
  adding `LogDir` and `Stderr` that way produced `Stdout + LogDir + LogDir +
  Stderr` — a doubled log file (halving the rotation threshold) and output on
  both stdout and stderr. It now uses `targets()`, which replaces the list.
- **Settings card contents spilled over its right border.** The card is a
  single-column grid whose track was sized to the widest row in it — the
  shortcut inputs, which carry a browser default intrinsic width — so every
  other row inherited that width and overflowed the card, buttons and wrapped
  labels alike. The card's column is a fixed 236-264px and cannot grow, so its
  contents now shrink to fit. The capture-mode list is hardened the same way.

### Changed

- macOS renders shortcut chords as modifier glyphs (`⌘⇧⌥4`) instead of running
  the names together (`CmdShiftOption4`). The shortcut editor shows that
  rendering too, instead of the raw `CommandOrControl+Shift+Alt+4` accelerator,
  which did not fit its column.
- The shortcut editor notes on macOS that `⌘⇧3/4/5` belong to the system
  screenshot service and cannot be recorded — pressing one there fires Apple's
  screenshot picker rather than registering, because the WindowServer consumes
  the chord before ScreenPick receives a key event.

## [26.7.6] - 2026-07-25

### Added

- **In-app updater.** ScreenPick checks GitHub Releases for a newer version,
  verifies the download's signature, installs it and restarts. A banner offers
  the update; a "Check for updates" button and an opt-out toggle live in
  Settings, and the tray menu has a "Check for Updates..." item. Update
  payloads are signed and verified before install.
- Settings now shows the running version.
- **macOS builds are signed with an Apple Developer ID and notarized by Apple.**
  No Gatekeeper bypass on first launch, and no more "ScreenPick is damaged"
  message. Windows remains unsigned.

### Fixed

- **macOS Screen Recording permission now survives updates.** Ad-hoc-signed
  builds had no stable identity, so macOS treated every update as a different
  app and silently dropped the grant, leaving captures black. A Developer ID
  identity is stable across versions, so the grant persists. Updating *to* this
  version breaks it one final time, because the signing identity itself changes.

### Note for existing installs

Builds before 26.7.6 have no updater and cannot be reached by it — install this
version manually, once. Updates from 26.7.6 onward are offered in-app.

## [26.7.5] - 2026-07-23

### Fixed

- Documents-manifest writes now hold an explicit lock, preventing a race
  between concurrent saves.
- Settings and documents now share a unified atomic-write path (fsync plus a
  Windows-specific fallback), closing a window where a crash mid-write could
  corrupt either file.
- Frontend errors are now forwarded to the on-disk diagnostic log file
  instead of only the browser console.
- Failed document deletions are no longer silently ignored.
- Startup restore no longer drops a capture completed while the persisted
  document list was still loading.
- Release workflow now runs the frontend and Rust test suites before
  building installers, so a tag on a broken commit can no longer produce
  release artifacts.

### Added

- Tests covering recent-captures retention and eviction logic.

### Changed

- Removed unused SvelteKit/Tauri template assets.
- Added public-repo package metadata (license, repository, homepage).
- Corrected documentation that still described the repo as private or
  described shipped features (published builds, the system tray, persisted
  recent captures) as not yet built.

## [26.7.4] - 2026-07-21

### Added

- Initial public release of ScreenPick — a cross-platform screenshot,
  annotation, and screen-capture utility for macOS and Windows. Region, window,
  and full-screen capture; an annotation editor (arrows, shapes, text,
  highlighter, blur, crop); clipboard and file export; global capture shortcuts;
  and a system-tray workflow.
