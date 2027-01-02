# ScreenPick agent notes: full entries

The index is in `AGENTS.md`; each entry there names a heading here.

## Never compare `$state` objects with `===`

**Never compare `$state`-held objects with `===`, and never write a test that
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

## Blur export probe in WKWebView

A canvas in WKWebView can accept an assignment to `filter` and export the
original pixels, one reason why no renderer uses it. Start the Vite dev server and run
`swift tools/blur-export-probe.swift` when changing the blur renderer. It
decodes the production export and checks both sides of a black-white edge
inside and outside the selected area. The same command runs the blur border, paint
order, pixelate and stacking checks in `src/paint-probe.ts` at 980 x 648. Vite serves
the test module under src, while tools is outside its serving allowlist.

## Blur has one renderer, and an edge is where it leaks

People redact with blur too, so nothing of the original may come through there
either. `canvasBlur.ts` computes the pixels in every webview and `putImageData`
writes them over the old ones. Up to 26.12.7 Chromium used `ctx.filter` instead.

- `ctx.filter` counts what lies outside the image as transparent. The blurred
  border is then half transparent, and `drawImage` blends it over the sharp pixels.
  Measured with black and white stripes 4 px wide at radius 4: 24 to 231 at the
  border, 127 in the middle.
- Repeating the edge pixel outward, as the fallback did, or cutting the window off,
  gives the outermost pixels most of the weight: 67 to 188. The window is moved
  back inside instead, so each result is the average of a whole one: 119 to 136.
- Next to an erased area the few pixels left would be all there is to average. So
  an erased pixel counts with the average color of the rest, as far as it is
  transparent. The color of an almost transparent pixel can be read from the file,
  whether or not anybody can see it. The price is a slight tint at such an edge.
- The interior is the same within 5 of 255 at radius 4 and 2 at radius 10. The
  editor shows a CSS blur, which hides less at the border than the export does.
- It runs on the processor: a blur over a whole 3840 x 2160 capture takes about
  one second in WebView2 instead of a tenth, a normal one some milliseconds more.

`checkBlur` in `src/paint-probe.ts` repeats the measurement on real canvases; the
canvas of the unit tests has no `filter` and could not have shown the first point.

## Pixelate is a redaction, so it is written over the pixels

Pixelate is used to hide keys and names. Four things
keep the original out of the exported file, and each looks like a detail:

- Blocks are written with `putImageData`, which replaces pixels. Drawing them
  (`fillRect`, `drawImage`) blends, and a block over a transparently erased area
  has less than full opacity, so the original would show through.
- The remainder of a rectangle is spread over the blocks. The usual leftover
  strip can be one pixel wide, and its corner block one pixel: the original.
- A rectangle smaller than one block takes its color from a whole block around
  it. `PIXELATE_BLOCK_MIN` is a floor in the renderer, in image pixels, so a
  stored value, a small rectangle and the display scale cannot lower it. It is
  16 because a lowercase letter of body text is about that high at 200%.
- The stage shows the exported blocks themselves (`pixelatePreview.svelte.ts`
  runs the export renderer up to the last pixelate). A CSS blur in its place
  looks unreadable where the exported blocks may not be. The blur is only the
  state before the first blocks are ready.

Pixelate shares the paint layer of blur. Of two overlapping ones the later reads
the result of the earlier; text, arrows, shapes and highlights stay above both,
whatever the order they were added in, so a pixelate does not hide text that was
typed over the screenshot. A section pasted later covers it, as it covers a blur.

Every way out of the editor renders through `paintFlattened`: export, batch
export, clipboard, region copy and cut, and the saved `current.png` behind
drag-out, reveal and copy path. `editorPixelateExport.component.test.ts` runs
each of them; a new one belongs there. The document folder also holds the
original as `base*.png`, by design, so that the annotation stays editable.

## Step numbers come from the page, not from a counter

`nextStepNumber` is one more than the highest step among the annotations, so
there is no state that undo, redo, a crop, a restart or another document could
leave behind. What follows from the rule, and is meant:

- Deleting the last marker, or undoing it, gives its number out again. Deleting
  one in the middle leaves a gap and renumbers nothing.
- Changing a marker to 10 makes the next one 11. To start at 5, place one and
  change it to 5.
- A step cut off by a crop no longer counts; undoing the crop brings it back.
- Numbers may repeat, and a pasted section is a picture that counts for nothing.

The number field applies while typing. A press on another marker selects it at
`pointerdown`, before the field loses the focus, so a commit on `change` would
renumber the marker that was clicked.

The digits are placed by their measured ink (`stepMarker.ts`), one origin for
the SVG stage and the canvas export: `dominant-baseline: middle` and
`textBaseline = "middle"` center the font box, and digits do not fill its lower part.

## Rotate, flip and resize draw from the first image again

`EditorState.transformImage` ends like a crop (`#installRebased`): a new base
image, one undo step, a save with `replaceBase`. There is no command of its own.
The frontend draws the new image and stores it with `import_image`, which decodes
it once more and puts it into the app cache.

`RecentCapture.source` holds the image the first of these steps started from and
the orientation since. Every step is drawn from there, resize first, then the turn
with smoothing off. So four turns, two flips or a return to the first size are the
original file itself, and ten sizes in a row lose no more than the last one.
`source` lives in the session. A crop, a cut or a restart ends it, and the image of
that moment is the new start.

One matrix (`imageTransform.ts`) moves the pixels and the annotations:

- Pen, erase, arrow with its bend, shape, highlight, blur, pixelate, step, cut
  seam and pasted section move with the picture. The pixels of a pasted section
  turn too. A triangle keeps its direction in `apex`; without it the tip is up, as
  in documents saved before.
- Text and step numbers stay upright. The middle of a text moves with the picture,
  then the text is pushed back into the image. If the turned image is narrower than
  the text, the font shrinks to fit. Such a text does not grow again when turned
  back; undo restores it. A text box is not a redaction: after a turn it covers
  another area than before.
- Resize scales stroke widths, step radius, blur radius and block size by the
  larger of the two factors, because these can hide something. The font takes the
  smaller one, so that a text does not outgrow the picture. The radius does not go
  below 4 and the block not below 16 image pixels. Both may pass the slider's
  maximum: enlarged letters need larger blocks. The sizes stay fractions, the
  panel rounds them for display only.

Resizing leaves rectangles with fractional sides. `wholePixels` rounds pasted
sections, white covers, blur and pixelate outward, on the stage and in the export.
Otherwise the outermost pixels are only partly covered. Any new annotation that
hides something must go through it.

A section copied with the region tool is not turned with the image.

`testCanvas.ts` stands in for the canvas in the tests. It does not smooth, so a
pixel of the original is recognisable in an export, and its letters are an "F",
which shows a mirrored text.

## A crop preset constrains the drag, not the stored frame

`cropPresets.ts` turns a drag into a frame of the chosen ratio. The width is
rounded down and the height to the nearest pixel, and both stay inside the image:
`applyCrop` rounds position and size on their own, so a fraction at the edge could
ask for one pixel too many. The frame follows the side the pointer is further along
and stops when one of its sides reaches the edge. There are no handles; a frame is
changed by drawing it again.

- "Screen" reads `window.screen` each time, because the window can move to another
  display. Without a usable size it is 16:9.
- The preset is a setting of the tool. It is not saved, not part of undo, and stays
  after a crop, rotate, flip or resize, while the frame is dropped, since it
  was drawn on the image before. A portrait image does not turn 16:9 into 9:16.
- Choosing a preset fits a frame that is already there, in its middle and never
  larger. Undoing a crop brings back the exact frame of before, also when another
  preset is chosen by then.

## macOS screen shortcut, issue #2

macOS screen shortcut, issue #2 (2026-12-02). ScreenPick 26.12.1 at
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

## A full-screen window on macOS can be several windows

A full-screen window on macOS can be several windows (2026-12-27). In a
full-screen space on a 1920 x 1080 display, Microsoft Edge was four layer-0
windows, front to back: tabs (y 0, height 41), toolbar (41, 73), an untitled
strip over both (0, 150) with a transparent lower part, and the page (114, 966),
the only one with a title. The first two are below the minimum capture height, so
the active-window capture took the third and saved a 3840 x 300 picture.

`macos_window_parts.rs` joins a titled window with the untitled windows of the
same process in front of it that have the same left edge and width and touch it.
The rule is about geometry, not about full screen, so half of a Split View is
meant to work too (not tried). A page without a title is not joined.
`CGWindowListCreateImageFromArray` draws the pieces into one image; compared with
a picture of the display it differed only at the mouse pointer. Its array must be
created without callbacks, because it holds window ids in place of pointers.

After a change, run the ignored test `live_window_parts` (command above it in
the module) against a browser in full screen and look at the picture. The unit
tests use the measured rectangles and cannot see a new window layout.

## Verify Recent drag-out at the receiver

Verify Recent drag-out at the receiver. In 26.12.0 on Windows, immediate
drops of a 3840 x 2160 capture after the first and second marks both sent
the preceding image. Both passed after saving, and all four passed at
1400 x 900. On macOS, starting the native drag from HTML dragstart could
terminate the app. Start from a held pointer once the rendered file is ready.
With the fix applied to 26.12.0, an AppKit receiver on macOS (1500 x 1056)
and a TkinterDnD2 receiver on Windows (3840 x 2160) imported and saved
each drop. Both marks arrived in their respective immediate and settled
drops on both systems, pixel-identical to normal PNG exports. Releasing
early during either Windows render sent no file. Both retries matched.

## An incomplete annotation layer reads as a shorter valid list

Reading an incomplete annotation layer can yield a valid but shorter list.
Keep that restore status by document ID across opens and workspace switches.
Copy, export, reveal and drag must check it before exposing an image or
replacing the saved layer. A successful edit save establishes a new layer.

## Windows HDR capture

**Windows HDR capture:** `capture_backend` routes advanced-color displays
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

## Scrolling capture on a real screen

Measured 2027-01-01 on Windows 11 x64, one 1920 x 1080 SDR display, with
`tools/scroll-capture-probe.py`: real mouse drag in the region overlay, real wheel
events, the global Region shortcut, and the browser's own full-page picture as the
reference.

- **Exact at 100% and 150%**: slow scrolling, mixed wheel steps with fractional
  scroll positions, and the end by the Region shortcut. At 100% also pauses of more
  than a second. Copy from the editor gave the same pixels (up to 1350 x 2250).
- **Refused, no file written**: no scrolling, a jump, reverse movement, a fixed
  header, a zoom change, a blank stretch taller than the region, 30 seconds. The
  next capture after a refusal worked.
- **Identical cards lost rows without an error until this check.** An unchanged frame
  counted as a pause. Inside cards 220 px high in a 500 px region, a scroll by one
  card gives the same frame: 3 cards were missing (3300 px saved, 3960 scrolled).
  Only content repeating at about 25 to 50% of the region height got through; the
  overlap check had already refused shorter periods. Now nothing is joined after an
  unchanged frame that repeats within half its height, pauses included.
- **Explorer refuses with the pointer in the list**, because the highlighted row
  stays under the pointer while the rows move. With the pointer beside the region 36
  rows came out complete. Notepad worked both ways.
- Traps of the probe: any error message looked like a refusal until the expected text
  was required (a wrong save folder passed); `scrollY` read before the browser's
  easing ended was 11 px short; a pause of two seconds ends the capture, so a test
  that waits longer measures the idle end and nothing else.

**macOS, the same day**: all 14 cases passed on macOS 27.3.1, Apple Silicon, one
1920 x 1080 display at 1x, with `tools/scroll-capture-probe-mac.py` and a release
build signed with the Developer ID. The pixels equal the browser's picture, colors
included; a display with another color profile may shift them.

- **The Screen Recording switch is not the whole permission.** At the first capture
  macOS asked a second question ("bypass the system private window picker"), and its
  dialog stays above every window, also inside the region. The probe stops when
  another window covers the region; a person has to answer.
- The app is started with `open`, so its own permission counts and not the shell's.

**MacBook Pro, Retina 2x (3024 x 1964)**: before the fix every capture was refused at
the first scroll step, while the same cases passed on the 1x display.

- **The whole window changes by one color step when scrolling starts**, and back about
  a second after it ends. In 65 recorded frames every other pair matched exactly and no
  value was off by more than one. Still captures at two scroll positions are identical,
  so a test without movement cannot find this. That was Chromium.
- **Finder redraws the edges of its text differently at every scroll step.** In 74
  recorded frames of a list the backgrounds were equal and the text edges up to three
  steps off, and the picture still changed by two at rest. A limit of one step refused
  the first scroll.
- The stitcher tries the exact overlap first and allows four steps only when that fails.
  Replaying those 74 frames gave all 14 joins, and of the 5,476 ordered pairs none was
  placed wrongly and all 2,417 that overlap far enough were found.
- Safari (two cases) and a Finder list (60 rows, pointer inside and beside the region)
  passed on this display and at 1x.
- The fit must be unique, and **that check needs twice the limit**: two shifts that both
  fit the previous frame within four steps can be eight apart from each other. With the
  same limit in both places a gradient was joined one row off.
- The row whose sums differ most is compared first. Without that, one frame of a mostly
  blank 3000 x 1700 view with little text took three seconds, long enough to scroll past
  the next overlap; with it, 20 ms.
- 13 of the 14 cases passed then (the Region shortcut was held by the installed app).
  The captures are up to 7 steps from the browser's picture because of the display's
  color profile, hence `--color-tolerance 8`; a shift by one row gives 243.
- Refusals prove nothing while the plain cases fail: before the fix all refusal cases
  but the time limit passed, for the wrong reason.
- Once, in the first run after the permission was given, the overlay did not take the
  selection. Five tries with the same steps and all later runs worked; cause unknown.

**Spreadsheet and PDF viewers on Windows** (LibreOffice Calc 26.8, the PDF viewers of Edge
and Chromium, 100% and 150%): 24 of 24 captures held every row once and in order, across
a page break too, with the pointer inside and beside the region.

- The test files carried each row number as colored blocks, one marker and ten bits. The
  picture is then read back without a reference from the program that was scrolled.
- Calc paints some row borders one pixel lower after scrolling. The first 500 rows equal
  the screen before the capture, so this is Calc's drawing and not the stitching.
- ScreenPick's window returns to the front after a capture and can cover the source. Bring
  the source window forward before each one.

**On macOS, with the same kind of files**: Excel 16.118 and Preview on a Retina display,
and tpdf 26.12.8 there and at 1x, passed 3 of 3 captures each.

- tpdf on Windows passed with steps of 100 pixels and was refused after one of 33.33: it
  then showed text blurred vertically, as drawn between two pixel rows. The viewers of Edge
  and Chromium stay on whole pixels with the same steps. tpdf drew its page tiles at
  fractions of a pixel; with that rounded (after 26.12.8) 8 of 8 captures passed at 100%
  and 150%, and 3 of 3 on macOS at 1x. Any program that scrolls by fractions of a pixel
  is refused like this.
- Preview at 1x was refused 3 of 3 times when the gap between two pages scrolled through
  the region. The text and the colored blocks stayed identical, but Preview redraws the
  shadow in the gap with other noise after a scroll, up to 8 steps against the
  `COLOR_STEPS` of 4. With one long page, so no gap, 3 of 3 passed. Raising the limit to 8
  also raises the uniqueness check to 16, which refuses more faint patterns elsewhere.
- Two refusals came from the test itself. A region on Preview's thumbnails holds a moving
  scroll bar, and a crash report window of another program covered tpdf. The macOS probe
  now refuses to start when any other window lies over the region. Look at the recorded
  frames before blaming the source or the stitcher.

**Page shadow experiment (2027-01-02)**. Only tests compile
`src-tauri/src/scroll_capture/shadow.rs`. From `src-tauri`, run
`SCROLL_FRAMES=/path cargo test replay_recording -- --ignored --nocapture`
with contiguous `frame0.png` through `frameN.png` and an independent `full.png`.
Nine WKWebView frames matched all 640 x 1440 pixels. Replacing rows 355 through
360 with gray 160 in the reference and first view and alternating 152/168
by column in later views required two fallback matches and reproduced the
modified reference exactly. This is simulated noise. The 12-row band, 16-row
anchors and noise in each quarter of the width are uncalibrated.

- The previous view is the tail of the assembled strip. The first rendering
  of the gap stays there across later joins, even during a pause.
- A gap within 16 rows of either overlap edge lacks an anchor. Test a complete
  traversal with different step sizes in Preview at 1x before considering
  adoption. Two unique anchors alone still allow a changed digit between them.

**PNG size experiment (2027-01-02)**. With oxipng 10.2.1, parallel, preset 0,
the 640 x 1440 WKWebView reference went from 136030 to 51272 bytes in 8 ms
and the same pixels encoded by image 0.25.10 from 198878 to 51179 in 11 ms.
Preset 2 took about 70 ms for another 3 KB. A synthetic 1280 x 7200 tiled
version took 103 ms at preset 0 and 664 ms at preset 2. Times are additional
in-memory work, medians of seven interleaved release runs on Apple Silicon.
Decoded RGBA matched, as did the WebKit sRGB and eXIf chunks. The repeated
tiles favor compression.

Only explicit PNG saves and CLI `--output` go through `png_export.rs`. Keep
this work outside the 100 ms scroll sampling loop, clipboard and document
autosaves. The batch name check avoids recompression on a retry. It cannot
replace `create_new`, since another writer can take the name during compression.
Check the destination again after compression for the same reason. Keep the
original bytes on optimizer error or no size benefit.

After a PNG dependency update, review the licenses and regenerate the bundled
notices with `python3 tools/png-licenses.py --write`. Without the flag it checks
the committed file and Tauri resource mappings. The native libdeflate sources
have their own MIT notice in addition to the Apache license of the Rust wrappers.

## Verifying capture-backend changes

A synthetic Chromium page scrolled through nine frames produced a 640 by 1440
image matching all 921,600 pixels of the full-page reference. Repeat the last
frame until the idle timeout when replaying frames. This exercises the
stitcher separately from the native picker and monitor capture. The same
pixel comparison passed with nine Windows WebView2 and nine macOS WKWebView
snapshots, each set containing eight distinct frames and a final pause.

Check repeated content against the length of the matched strip. Comparing the
next possible overlap only to half the viewport accepts a blank strip exactly
half a viewport tall, even if the two screens are unrelated. Reject an overlap
whose shortest period fits at least twice in the strip.

On Windows the PNG editor can be installed only as the WindowsApps execution
alias. Checking only System32 misses Paint on such installations. Keep both
locations explicit and pass the saved PNG as one argument.


**Verifying capture-backend changes:** don't hand-drive the picker overlay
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

## The updater's minisign private key

**The updater's minisign private key is the most safety-critical secret here.**
It lives in the maintainer's own key store and in the `TAURI_SIGNING_PRIVATE_KEY` /
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repo secrets; the public key is committed
in `tauri.conf.json`. Losing it permanently orphans every installed copy — a
new key cannot sign for clients holding the old public key, so each user would
have to reinstall by hand. It is unrelated to OS code signing and is not fixed
by adding an Apple Developer ID or a Windows certificate. Never print, echo, or paste the private key
into a tool call; regeneration and rotation live in
[BUILD.md](BUILD.md#updater-signing-key).

## A release with no `latest.json` updates nobody

**A release with no `latest.json` updates nobody, and looks green.** When the
signing secret is missing or empty, `tauri-action` logs "Signature not found
for the updater JSON. Skipping upload..." and still succeeds. The release
ships with installers and no manifest, and the failure only surfaces as users
silently never updating. The `manifest` job in `release.yml` reads the file
back from the draft and fails without an entry for each platform; BUILD.md's
post-publish checks repeat that on the published release.

## A signed-but-not-notarized macOS build looks green

**A signed-but-not-notarized macOS build also looks green.** If notarization
credentials are missing or malformed the bundler logs `skipping app
notarization` and succeeds; Gatekeeper then rejects the app on any machine
that has never seen it. Never treat a successful signed build as verified —
run `xcrun stapler validate` and `spctl`. Note this is a *different* key from
the updater's minisign key, and losing it is recoverable. `release.yml`
verifies the artifact when the credentials are present, and in this
repository fails the macOS leg when they are absent (a fork builds ad-hoc).
Setup, env-var precedence, and verification live in
[BUILD.md](BUILD.md#macos-code-signing-and-notarization).

## The signing identity is shared with `dblitz`

**The signing identity is shared with `dblitz`, so rotating it is a two-repo
event.** A Developer ID Application certificate certifies the team
(`NVX72G8SJ8`), never one app, and Apple caps the account at 5 of them — so
`dblitz` reuses this certificate and the same App Store Connect `.p8`
notarization key rather than minting its own (since dblitz 26.7.6). Renewing
or revoking it means updating `APPLE_CERTIFICATE` /
`APPLE_CERTIFICATE_PASSWORD` / `APPLE_SIGNING_IDENTITY` in **both** repos'
secrets. Forget one and that repo silently drops to
signed-but-unverifiable on its next release — which, per the point above,
still looks green.

## Windows signing with the shared Certum certificate

**Windows releases are signed with a certificate shared with the maintainer's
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

## Windows ships x64 and ARM64 builds

**Windows ships two builds, x64 and ARM64, and an installed copy never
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

## The release matrix stays `max-parallel: 1`

**The release matrix must stay `max-parallel: 1`.** `tauri-action` builds
`latest.json` by read-modify-write against the release asset, so parallel legs
can clobber each other's platform entries and produce a manifest that updates
only one OS. Nothing fails; the manifest is just incomplete.

## Post-release commits need a version bump

**Post-release commits need a version bump.** A commit landing after a release
tag without bumping the CalVer version silently ships in the *next* build while
the titlebar still shows the old number. When a just-released feature "doesn't
work", check `git log <latest-tag>..HEAD` before debugging: if the feature
commit sits after the tag, the installed build simply predates it — it needs a
version bump + rebuild, not a code fix. The titlebar version alone never proves
a feature is present in the running build.

## Did the annotation save happen? Read the store

**"Did the annotation save actually happen?" is answered on disk, not in the UI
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

## A capture is unsaveable until `create_document` resolves

**A capture cannot be saved until its `create_document` resolves, ~40 ms after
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

## A drag or erase gesture must schedule a save when it ends

**A drag or erase gesture must schedule a save when it ends.** Saving is
scheduled by `#recordHistory`, and a gesture records history once, at its
first change. A gesture that outlasts the 500 ms debounce therefore persists
its mid-gesture state, and nothing writes the end state. No log line
appears, because no save fails. Any new gesture that changes `annotations`
after its first history entry needs the same end-of-gesture save, and a test
that spans the debounce inside one gesture.

## macOS Cmd-Q never raises `ExitRequested`

**On macOS, Cmd-Q, the Dock's Quit and a logout never raise `ExitRequested`.**
They arrive as AppKit's `terminate:`, and tao 0.37 has no
`applicationShouldTerminate:`; until 26.12.0 the last 500 ms of edits were
lost. `macos_terminate.rs` adds that method to tao's delegate class at
runtime and refuses (with a log line) when a tao update brings its own, so
after a tao bump look for `quit hook not installed` in the log. To test it,
edit in a timer shorter than the save debounce, so only the quit flush can
write, then read `annotations.json`; a build without the hook is the control.

## Startup quarantines unindexed document folders

Startup quarantines unindexed document folders under `documents/recovered/`.
A valid index can be a replacement written after corruption recovery, so its
omission of an old folder never proves that deleting the folder is safe.
Recovery tests must span corruption, a new capture, and a later startup.

**The same moment takes the list of documents and removes superseded base images**
(`document_store::StartupDocuments`, 2026-12-29). `list_documents` reads the annotation
files on a blocking thread and deletes nothing. Measured on Windows: the first read of 74
annotation files took 182 ms, every later one 2 ms, parsing them in the frontend about
1 ms; before, the main thread waited for that. So a paged or on-demand restore would save
nothing worth its risk. Two things must stay as they are:

- The cleanup stays in `setup`. A crop writes its new base image before the manifest
  names it, so a cleanup that runs beside a crop deletes the new image.
- The restore uses the list from startup, not the manifest of that moment. A capture
  taken while the list loads is in the manifest and in the strip already, and
  would be listed twice.

## A base raster is flushed before the manifest names it

**A base raster is flushed before the manifest names it, and old base files
are pruned only behind a readable PNG.** `replace_document_base` and
`create_document` copy through `document_store::copy_synced`; the manifest
write is durable, so a plain `fs::copy` before it could leave the manifest
pointing at a file with its length and no data after a power loss.
When older bases exist, `prune_stale_base_files` decodes the chosen PNG
before deleting them. A truncated file can retain its signature. Test
recovery with a real PNG and a replacement truncated after its signature.

## A shortcut override of `[]` means disabled

**A shortcut override of `[]` means "this mode is disabled"; an absent key
means "use the defaults".** Both sanitizers drop a mode whose entries are all
blank, which turns the first into the second. The settings state therefore
sends and compares overrides through `#overridesToStore`, which keeps `[]`
for a disabled mode whose draft holds only placeholder rows. Any new save
path must go through it. A test for this area has to start from a stored
`[]`: until 26.11.1 every test started from a mode with a chord, and a blank
row in a disabled mode re-registered its default global shortcuts.

## Capture completion after timeout

A picker releases its native session before writing a capture. The 60 second
watchdog can cancel during that write and another request can start. Keep the
request ID on every terminal event, including QR and cancellation. A start
reply and the watchdog's own cancel reply can also arrive late. In tests,
let cancellation emit first, start another capture, then settle the old
promise and deliver the old event. Only the retry can change the editor.

## Paint order after deleting an image

Pasted images split the marks into groups. Text paints above other marks in
its own group. Removing the image between text and an opaque shape used to
merge their groups and expose the text. Keep the boundary on the following
mark with `startsGroup` and move it forward if that mark is removed.
Older readers ignore this optional field. A JSON round trip cannot show
whether the text remains covered. Check the exported pixels and stage.

## A jsdom stub installed only when the method is missing

Three component tests stubbed `setPointerCapture` and its siblings behind
`if (!HTMLElement.prototype.setPointerCapture)`. jsdom 31.3.0 added its own
versions, which know one mouse and throw `NotFoundError` for every other pointer
id. The stubs stopped applying without a word, and a test using pointer id 7 hit
the real ones. The exception was uncaught inside an event handler, so all 652
tests passed and only the exit code was 1 (2026-12-22). The stubs are now
installed always. The app was not at fault: in a browser the pointer of a
running event is active.

## Dropped files arrive as content, not as paths

Tauri's own drop handler (on by default) gives the page file paths. Reading them
would need a file-system permission, and Tauri adds every dropped file, and every
dropped folder with everything below it, to the asset protocol scope without
asking (`allow_directory(path, true)` in `manager/window.rs`, Tauri 2.13.1). So
the main window has `dragDropEnabled: false`, the drop is an ordinary page event,
and the bytes go to `import_image`. No command takes a path from the page.

The price: a webview's own answer to a dropped file is to open it in place of the
app. `imageImport.svelte.ts` cancels every `dragover` and `drop` that carries
files, over text fields too, and the `no-file-navigation` plugin in `lib.rs`
refuses `file:` URLs for the time before the page's script has run.

A Recent card on its way out of the window is a file drag as well.
`isFileDragActive` keeps it from being dropped back in as a copy.

`image_decode.rs` reads the format from the content, checks the dimensions before
it decodes a pixel and turns a photo upright. Colour profiles are dropped, as for
captures. An imported image goes to the app cache even when a save folder is set:
that folder is for captures, and the user already has the image.

## What a paste means

A copied selection also lies on the system clipboard, so the app cannot tell from
the clipboard's content which of the two the user copied last. Windows
(`GetClipboardSequenceNumber`) and macOS (`NSPasteboard.changeCount`) count
clipboard changes. `clipboard_watch.rs` keeps the count right after ScreenPick's
own write. As long as it has not moved, a selection copied in the app is pasted
into the open screenshot; once it has moved and there is an image, that image
opens as a new document. With no copied selection, or no open document, any
clipboard image opens.

On Windows the count is final only after the clipboard is closed, so
`set_clipboard_image` drops its handle before it records the count. Reading the
clipboard does not change it (both measured on a separate window station). Any
new code that writes an image to the clipboard must go through
`set_clipboard_image`, or the next paste opens ScreenPick's own copy.

## Bytes cross IPC as numbers unless they are the whole body

Tauri sends a request as raw bytes only when the payload itself is a
`Uint8Array` or `ArrayBuffer`. Inside an arguments object, which is what the
generated `commands.*` build, the bytes become a JSON array of decimal numbers,
several times their size. `import_image` therefore reads the request body
(`ImageBytes`) and `importImage` in `editorCommands.ts` calls `invoke` directly.

## The countdown badge must never take the focus

`start_delayed_screen_capture` (`screen_picker.rs`) exists so that a menu or a
tooltip can be set up before the picture. Either closes when another window is
activated, so the badge is built with `focused(false)` and `focusable(false)` and
is shown through `set_background_window_visible`. It has to be hidden through the
same function: tao is not told that the window is visible, so `hide()` returns
without doing anything and the badge would be in the picture.

- There is no Escape. The page has no focus to receive it, and a global Escape
  would be taken from the menu that is being set up. A click on the badge or a
  second request for the same mode cancels.
- There is no default shortcut: a global chord is taken from every other program.
- The command waits for the end of the countdown itself. A cancel or a closed
  badge only releases the session; the waiting command puts the main window back
  and sends the terminal event. The mode has its own cancel command because
  `cancel_screen_selection` always brings the main window forward.
- The display is chosen when the picture is taken, not when the countdown starts,
  and the badge moves to the display under the cursor so that this is visible.
- On macOS the badge is placed in display points. tao converts a physical position
  with the scale of the display the window is still on, which is wrong when it
  moves between displays of different scale.

## The mouse pointer is drawn into the finished image

None of the capture calls in use can include the pointer, so with
`include_cursor` it is read from the system and drawn into the image before the
PNG is written. `cursor.rs` holds the geometry and the drawing without a system
call and is tested on every platform; `cursor_windows.rs` and `cursor_macos.rs`
only read the pointer.

- **When it is read.** An immediate capture (screen under the pointer, active
  window, the end of a countdown) reads it at the shot, after the windows were
  hidden. A picker (region, window, display) reads it when it is requested,
  before the main window is hidden and before the overlay exists. At the end of a
  pick the pointer is the picker's crosshair and stands where the drag ended, so
  that is never the one to draw. While any of our overlays is visible no pointer
  is drawn at all (`belongs_in_capture`), which covers a picker that is started
  over another one. Started from the button in the window, a picker keeps the
  pointer on that button: it is only seen if the picture includes that point.
- **The hot spot decides.** A pointer whose hot spot is outside the picture is
  left out, also when its edge would reach in; otherwise it is clipped.
- **Units.** Windows: physical pixels, for the process is aware of the scaling of
  each display; the image has the same pixels. macOS: display points for position
  and size, and the image size divided by the size of the captured area gives the
  scale, 2 on a Retina display. Both count from the primary display's corner, so
  a display to the left has negative positions.
- **Windows cursors have no single format.** A monochrome one has a mask of
  double height and no color bitmap, and some pixels invert what is below. GDI
  draws the cursor on black and on white, and the two results give color, alpha or
  "invert" for each pixel. The tests compare the result with GDI drawing the same
  system cursors directly on five grays.
- **GDI supplies the pixel pointer.** [CreateDIBSection](https://learn.microsoft.com/en-us/windows/win32/api/wingdi/nf-wingdi-createdibsection)
  initializes its output on success. CodeQL traced an initial null pointer to
  the write even after an explicit null check (0d1f1e7). Use `MaybeUninit`
  for the output and read it only after the handle check succeeds. Keep the
  bitmap guard alive through both accesses to the `NonNull` buffer.
- **Size on a display of another scaling (Windows).** The cursor handle keeps the
  bitmap for the primary display. A cursor of the standard size is scaled by the
  ratio of `SM_CXCURSOR` for the two displays, any other is used as it is. This is
  derived from the documentation; it was not compared on two displays of different
  scaling.
- **macOS limits.** `currentSystemCursor` gives the pointer of whichever program
  sets it. There is no supported way to ask whether it is hidden, for example
  during typing: `CGCursorIsVisible` is marked as unsupported and still answered 1
  after `CGDisplayHideCursor`. So a hidden pointer can appear in the picture. An
  enlarged pointer (accessibility settings) was not tried. `NSCursor.arrowCursor`
  is null in a test process, so the test makes its own cursor.
- **Linux** has no code for it: a capture stays without a pointer and the setting
  is not shown. QR scans and `--output` captures never have one.

## A capture from the tray menu is a source of its own

The entries emit `TrayCapture`, and the page runs `requestCapture(mode, "tray")`
through the same table as a button or a shortcut. `tray_menu.rs` holds the
entries, ids and labels without a menu and is tested on every platform;
`tray.rs` builds the menu.

- **Window opens the picker**, not the capture of the active window that the
  shortcut takes: a click in the menu takes the foreground from the user's
  window, on Windows the taskbar or a hidden window of ours has it then. Screen
  takes the display under the pointer like the shortcut, so on several displays
  it is the one whose menu was used.
- **The menu must not be in the picture.** Both systems fade it out after the
  click, so the request is sent 500 ms later (`MENU_FADE`), before the capture's
  own wait for its windows.
- **A click before the page listens** is parked like a command line request
  (`StartupCaptureState`), together with where it came from.
- **The page owns the Recent list**, so it sends the first ten entries whenever
  the list changes (`trayRecents.ts`): one call at a time and the latest list
  last. The id of a menu entry is the key of the capture, not its position,
  because the list can change while the menu is open. An entry whose capture is
  gone says so in the status line.
- **Labels are numbered** because titles repeat, and cleaned in Rust: a window
  title can hold line breaks, and an `&` would mark a letter.

## The loupe reads a picture taken before the overlay is shown

The region overlay is a transparent window over the live screen, and a webview
cannot read what is behind it. So `begin_region_selection` takes one picture of the
display, `loupe.rs` keeps it in memory for the session, and the page asks for a
small square of pixels per pointer move (`loupe_pixels`).

- **The overlay waits for that picture.** Taken later, it would show the overlay's
  own tint and lines. When the main window was visible, it gets 180 ms to leave the
  screen first. After 600 ms (`SNAPSHOT_LIMIT`) the overlay opens without a loupe,
  and a picture that arrives then is dropped (`SnapshotSlot::stop_waiting`).
- **The capture is still taken from the live screen** after the overlay is gone.
  So the loupe cannot be in it, and something that moves can look different in the
  loupe. The picture is never written to disk and goes with the session.
- **The marked pixel** is the one that a selection starting there has in its first
  corner. At the opposite corner it is the first one outside, because the end of a
  selection is not included. At the right and bottom edge it is the last pixel.
- **Units.** The page counts CSS pixels, a selection is rounded to desktop units
  (physical pixels on Windows, points on macOS), and the picture has its own
  pixels. `LoupeSnapshot::around` uses the rounding of `clipped_axis`; the numbers
  under the loupe are pixels of the picture, from the display's top left corner.
- **Eight screen pixels for each pixel** at every display scaling, so the squares
  are sharp and equally large. The number of pixels shown grows with the scaling
  and the loupe keeps its size. The box has a fixed caption height, so its place is
  known before it is drawn.
- **A QR scan has none**: a code is framed roughly, and its overlay opens without
  the wait.

## A placed text is edited as a draft with the id of the text

`editSelectedText` copies the placed text into `textDraft` with the same id, and
`commitTextDraft` replaces the text when that id is in the layer and adds a new one
otherwise. The stage hides the placed text while its draft is open.

- **The layer keeps the old text until the commit**, so an autosave during an edit
  writes the old text. Everything that gives the picture away commits first: export,
  copy, drag, opening another document and quitting. A new way out must do the same,
  or it leaves without what was typed.
- **Only the text and its measured width change.** The entry is replaced in place, so
  the id, the paint order and the group start stay. An unchanged text gives no undo
  step. An emptied one is removed with one step; the group start passes to the next
  mark, as with Delete.
- **It is one line, as at the first placement.** There is no multi-line text.
- **Enter opens it only when no control has the focus.** A focused button keeps its
  own Enter; a press on the stage takes the focus away from a toolbar button for it.
- **`ignoreNextTextBlur` belongs to one press** and is reset when the pointer goes up.
  It stayed set after a press whose blur never came, and then swallowed the blur of
  the following text, which was lost on the next Export, Copy or Undo.
- **The browser scrolls to a caret, also inside `overflow: hidden`.** That moved the
  picture against its marks. The image frame has `overflow: clip`, the field is
  focused with `preventScroll`, and a scroll of the canvas is turned into a pan.
- **The field has a taller line than the placed text**, with a negative margin of whole
  pixels against it. At 1.2 em an input clips the lower end of g and p. A margin with
  a fraction moved the glyphs by one pixel at some zoom levels.
- **The canvas draws text from the font box, not with `textBaseline = "top"`.** CSS
  centres the font's ascent and descent in the line; "top" starts at another line of
  the font, so the exported text was higher than on the stage, about a tenth of the
  size in Segoe UI. Text saved in an earlier `current.png` moves with the next save.

jsdom has no layout, so the tests cover none of the positions. Look at them in a real
browser at 50, 100 and 200 % after a change to the field, the stage or `drawText`.

## IPC errors are plain text, without a code

Every command returns `Result<_, String>` and the page shows the text. An error code
was planned and left out (2026-12-29) after a search of the frontend for places that
would behave differently for one:

- **One place reads an error text**: `friendlyShortcutError` looks for "already
  registered". A code would not help there. `tauri-plugin-global-shortcut` turns the
  typed error of `global-hotkey` into a string, so Rust would have to match the same
  words. Check the wording when either crate gets a new version; without a match the
  raw text is shown. macOS never says it: a taken chord fails there with
  "RegisterEventHotKey failed for ...", and that crate drops the status number.
- **Nothing decides between a retry and giving up by the error.** A failed document
  save is tried again with the next change, whatever failed. A failed capture always
  checks the macOS permission again, through its own command. The update states are
  separate phases, not errors that are told apart.
- **When a command needs one**, give that command its own error enum in place of
  `String`; specta makes a union of it. No general code for all commands.

`tracing` spans with session, monitor and window fields were left out too: the log is
read as text by a person, and the messages already name the document or the display
where it matters.

## Every color of the interface has a role in `theme.css` or `overlay.css`

The window follows `prefers-color-scheme` (since 2026-12-29). There is no setting for
it: Tauri hands the theme of the window to the webview when it is created and at every
change, so the preference reaches the page without one.

- **`theme.css` is what follows the theme**: the main window and the display picker.
  Its names are roles (`--surface`, `--text-muted`, `--border-field`), and only what
  differs is repeated in the dark set. `themeColors.test.ts` refuses a color in a
  `.svelte` file, a name nothing uses and a name that does not exist.
- **`overlay.css` is what lies over a capture or over the live screen**: handles,
  crop and cut frames, the loupe, the picker overlays, the countdown. It has one set,
  because what is below it does not follow the theme either. So do annotation colors,
  the checker pattern of transparent pixels, thumbnails and the capture itself.
- **The transparent windows do not load `theme.css`.** A `color-scheme` also colors
  what a webview paints behind the page, and over the live screen that has to stay
  empty. The test compares which page imports which file.
- **A new text on a new surface needs a line in `themeContrast.test.ts`**: 4.5 for
  text, 3 for a border, an icon or a fill that tells a state apart. The test finds a
  pair by itself only when one style rule sets both. One accent cannot do every job on
  dark: `--accent` is a fill below white text, `--accent-line` a line or a native
  control, `--accent-text` a text.
- **`--border` is below 3:1 on purpose.** It separates areas and buttons that are
  recognized by their text or icon. What has nothing else to show where it is, a
  field, a switched-off switch or a color, takes `--border-field`.
- **Disabled controls have no limit in WCAG.** They fade to 0.62 at the most, and
  their text stays above 3:1.
- **The open item in Recent has a bar on its left, the selected ones a tint**, because
  an item can be both. Do not give the open one a fill.
- **A window is white until its page is drawn**, in a dark theme a flash. Rust sets the
  background before the first show and on `ThemeChanged` (`main_window.rs`), the
  display picker in its builder. The two constants repeat `--window`, and the contrast
  test compares them.
- **Look at a white and at a dark screenshot in both themes.** `--stage-frame` is the
  only thing that shows where a dark screenshot ends on the dark canvas; the shadow
  does not do it.

## Saved colors are settings, recent colors are not

The recent colors live in the editor and end with the session. The saved ones are
`savedColors` in the settings file (since 2026-12-29), so they take the way of every
setting: through the queue in `settingsState.svelte.ts`, back when the write fails.

- **One notation, `#rrggbb` in lower case.** The page normalizes and says why it
  refuses (`#aabbcc is already saved.`); Rust normalizes, drops duplicates and
  what is no color, and cuts the list again without a word, for a file edited by hand.
  Both stop at 12: three rows of the panel at 980 x 648. A test compares the number.
- **The check for a duplicate runs inside the queued task**, not at the click, or a
  second press during the first write would save the color twice.
- **Removing has a button of its own on each color.** One switch for "save or remove the
  current color" would need no small button, but a color has to be the current one
  for that, and choosing it recolors the selected annotation. Delete and Backspace on a
  focused color remove it and must not reach the page, where they delete the annotation.
- **After a removal the focus goes to the color that takes the place.** The pressed
  button is gone, also when the write fails and the color comes back.
- The preset colors can be saved too. Somebody may want their own set in one place.

## The Recent list acts on what it shows

**What limits the list**: clean documents are evicted beyond 8, annotated ones never,
and `list_documents` returns all of them with their annotation layers at the start. So
only somebody who annotates a lot gets a long list. The tray menu takes the first ten.

- **A search looks at the title and the name of the capture file**, all words, in any
  order, in upper or lower case (`recentList.svelte.ts`). The files in a document's
  folder are all called `base.png` and `current.png`, so the store keeps the first
  name as `sourceName` (since 2026-12-29). Older documents have none and are found by
  title. It is never read from a path inside the documents folder, or "base" would
  find everything.
- **`recents.shown` is the list for every action on several captures**: the menu, a
  drag and a SHIFT range. A selected capture that is filtered out, or on a page not
  shown yet, stays selected, because selecting over two searches is useful, but it is
  left out of the action, and a line above the list says how many there are. Do
  not read `editor.recentCaptures` for a new batch action.
- **The open capture stays open when it is filtered out**, and the tray menu can open
  one that is.
- **A new capture ends the search**, or it would not be in the list, and with the
  editor set to stay closed nothing else would show it. A crop also moves its capture
  to the front but does not end it: it is known by its document id.
- **The field is there from 11 captures on**, and as long as it holds a query.
- **Thumbnails are the full images**, so 1000 captures of 2560 x 1440 were 1000 decoded
  pictures. With pages and `loading="lazy"` the first card is there after 0.9 s
  instead of 4.5 s, with 49 pictures asked for instead of 1000 (Chromium, mocked
  backend, 2026-12-29). A key in the search takes one frame, also with all 1000 cards
  shown.
- **The page itself must not scroll.** `overflow: hidden` on the body does not stop
  `focus()` or `scrollIntoView()`, and a body with `min-height: 680px` was 32 px higher
  than the smallest window on macOS: the whole app moved up. Nothing above the panels
  may be higher than the window.

## The `.screenpick` file

Save editable copy writes one document. Open, drop and double-click all import a
copy. See `document_format.rs` for the format, `document_files.rs` for the commands
and `readDocumentLayer` for the annotation rules.

- **Finder can deliver `RunEvent::Opened` before setup.** Emitting a typed event
  before the event registry is mounted crashed the packaged app on a cold open.
  Keep paths in `document_launch.rs` and only signal after the first take. The
  editor subscribes before that take and waits for session restore before import.
  Resolve forwarded Windows arguments against the launching process's working
  directory. Test the packaged app with a first file and then a second while
  running. Check the imported annotations in both copies.
- **A document can arrive during hidden login startup.** On Windows and macOS
  (2026-12-31) the copy and its annotations were saved but no window appeared.
  The first nonempty startup take must restore the window, after releasing the
  queue lock. An empty first take leaves it hidden. Later launches already
  restore it before signalling the editor.
- **Native launch check (2026-12-31).** Use an isolated test account. Build the
  26.12.8 tag and the candidate with the same separate identifier, product name
  and main binary name. Keep the real file association. Use a fresh installation
  and an upgrade in place. Run `tools/document-launch-probe.py` as described in
  its header. Launch Services needs an existing file to resolve the handler.
  The probe compares the original pixels and editable annotations, since an
  index entry alone can appear before the layer is saved.
  Packaged debug builds passed on Windows x64 (NSIS) and macOS (Apple Silicon).
  On 2026-12-31 the ad-hoc signed Apple Silicon release build passed a fresh
  installation and replacement of a 26.12.8 build under the same test identity.
  The saved session survived two quick opens and malformed and oversized files.
  Hidden startup showed a window only with a document. Register the copy under
  Applications. AppKit can name the same path under `/private/tmp` that Swift
  standardises to `/tmp`. Resolve both sides or the running process can be missed.
  Windows Sandbox refused the unsigned candidate. The signed x64 upgrade from
  26.12.8 to 26.12.9 passed. The shell opened three documents in one process,
  kept both earlier documents after a malformed file and preserved the pixels
  and editable annotations at every step. Sandbox had a broken WebView2
  registration. An app-specific BrowserExecutableFolder policy in the disposable
  guest selected a signed Microsoft runtime. A release build intentionally
  clears inherited WebView2 overrides. When Application Control blocks Pillow,
  create the documents and compare the saved layers on the host. Run the
  installer and shell opens inside the isolated guest.
  Also check a saved session, a minimised and a tray-hidden window, two quick
  opens in order, and a corrupt file and one over 256 MiB. Both errors must
  leave the current document intact. Start with `--hidden` and open a file
  immediately, then repeat without a file. Only the former should show a window.

- **A zip with three stored entries** (`document.json`, `annotations.json`,
  `image.png`), and not one JSON file: the image stays the PNG it is instead of
  growing by a third as base64 inside a text of up to 256 MB, and anybody can get the
  image out with any zip tool if ScreenPick is gone. The `zip` crate was in the tree.
- **Compressed entries are refused.** A PNG does not get smaller, and without
  compression no entry can unpack to more than the file is. The bomb that is left is
  the one inside a PNG, and `decode_image` has the limits for that. The pasted
  sections in the annotations are PNGs too: each is decoded in Rust, and all together
  may have as many pixels as one image.
- **The end record is read before the zip library sees the file**, because the library
  reserves memory by the numbers in it. A limit on those numbers is not enough: an
  offset or a count of all ones sends the library to a second record with 64-bit
  numbers. So the directory must also end exactly where the record starts. Nothing in
  the file is used as a path; the names are compared with ours.
- **The version is read before anything else**, so a newer file says "update
  ScreenPick" and not "damaged". **A new annotation kind, a new field that changes what
  is drawn, or a new entry needs a new `VERSION`**: with the same number an older
  ScreenPick calls the file damaged, or drops the field without a word.
- **Whole or not at all.** A layer from our own store loses a bad entry and keeps the
  rest. Here the file comes from somewhere else, and the entry that is dropped could be
  the one that covers something. Saving asks the same rules first, so no file is
  written that cannot be opened.
- **The file holds the original image**, that is its purpose. The sentence that says
  so stands under the button, in the title of the save dialog and in the status line
  after saving. A question at every save would be clicked away from the second time on.
  What a crop, cut or resize has removed is not in it, and neither is the undo history.
- **Opening makes a new document**, with a copy of the image in the app cache. The path
  of the file is not kept, so nothing writes to it later. A document that is not shown
  at once gets its workspace before it gets its place in the Recent list; in the other
  order the strip, an export or a drag has the image without its redactions until the
  store has answered.
- **The Open button is a file input**, not the dialog of the plugin: the page gets the
  content, as with a drop, and no command has to take a path to read. The field is
  emptied after each choice, because choosing the same file again is no change.

## Reading text: what the two engines need

`Windows.Media.Ocr` and Vision, both on the computer, no model of our own. Linux has
nothing comparable in the system, so `can_read_text` says no and the button is not
shown. Measured on synthetic pictures, 2026-12-29.

- **The page sends the picture, Rust takes no path.** `exportedPicture` renders it like
  an export, with every redaction in it; the original on disk would give a blurred
  password back. Transparent pixels are made white first, because an erased area can
  still hold its colors. Checked with the default blur and pixelate over 14 px text at
  100% and 200%: both engines read the lines around it and nothing of it.
- **Text is copied by Rust, and only if the editor still shows the same picture.** The
  webview may write to the clipboard only shortly after a click, and a large picture
  takes seconds. The text is never logged, only its length.
- **Windows reads one language**, the first of the user's list that has a language pack;
  no pack gives a message that says where to add one. German umlauts and the sharp s
  were read right with the German and with the English pack.
  This varies by system. On Windows with only en-GB and en-US installed,
  both 26.12.9 and 27.1.0 read `Änderung` as `Anderung` in the light sample
  (2027-01-02). Compare against the previous tag on the same system before
  attributing a native OCR failure to a dependency change. Keep the exact
  assertion so the difference stays visible.
- **One pass is not enough on Windows.** At its own size the engine misses most
  one-word menu lines; at three times the size it finds them but reads code worse. So
  the first pass decides and the second adds what it did not see: 75 wrong characters
  over all samples instead of 133 or 131 with one pass at 1 or 2. macOS is best with one
  pass at double size (55 against 69 at its own size) and without language correction.
- **Most of what is left is source code**: a space around a dot, `O` for `0`, `lxl` for
  `||`. On macOS one capital A came back as the Cyrillic letter that looks the same.
- **Pieces**: Windows takes 10,000 pixels a side (`MaxImageDimension`) but drops most
  words of a line wider than about 3,500. Vision has no stated limit, reads letters wrong
  from 3,400 and nothing from about 5,000. The pieces share 600 pixels; a word at a cut
  edge is taken from the neighbour. 500 numbered lines, 12,500 pixels high: none lost
  or doubled on either system.
- **Word places are not where they seem.** Windows gives them in a picture it has turned
  by `TextAngle`, and it sees one or two degrees in a level menu. Vision read a flat
  strip upside down until the piece was at least a quarter as high as wide.
- **Columns** come one after the other, in the order of the engine. There is no layout
  analysis on top of it: rows are only joined when the gap is small.
