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

Nothing open.

---

## P1 — Next up

### 1. Run a release build on the hardware nobody has tested
Releases build, sign and publish for macOS (universal) and Windows (x64 and ARM64),
and run on Apple Silicon Macs and Windows x64 PCs. No release has yet been run on
an Intel Mac or on a Windows ARM64 PC.

### 9. Verify scrolling capture on Windows and macOS

Windows x64 passed on one SDR display at 100% and 150%, and macOS on Apple
Silicon at 1x and on a Retina display (2027-01-01, see docs/lessons.md, "Scrolling capture on a real screen"). Keep the feature opt-in
while these checks are open:

- The Region shortcut as the end of a capture on a Retina display; it passed at 1x.
- Two Windows displays with different scaling, and an HDR display, whose frames
  come from another capture path.
- A touchpad, and Excel on Windows; it passed on macOS, LibreOffice Calc on Windows.
- Preview at 1x; it passed on a Retina display.
- tpdf on Windows after a step that is not a whole pixel: it then draws its text between
  two pixel rows, and the capture is refused. The cause is in tpdf.
- Windows ARM64 and a Mac with an external display (second priority).

---

## P2 — Later

### 15. Cloud upload / share link
Imgur, S3, or a generic POST endpoint. One-click share is what makes CleanShot's free tier sticky. Scope down: ship a "POST PNG to webhook URL" first, integrate specific providers later if users ask.

### 22. Telemetry and crash reporting
Sentry or a self-hosted PostHog. Opt-in. Without this, every released version is shipped blind.

### 23. Try the trackpad pinch on a Windows Precision Touchpad
Component tests cover the Ctrl+wheel path (anchor, small deltas, limits, recentering), but no one has pinched in the real WebView2 yet. Open questions:

- Do pinch events reach the page at all? wry turns WebView2's own zoom and pinch zoom off (`zoom_hotkeys_enabled` is false by default), so the app itself should not zoom, but that Ctrl+wheel still arrives is not measured.
- Which `deltaY` sizes arrive in a slow and a fast pinch? Events above about 9.5 are capped at 10%, so a fast pinch in few large events zooms less than the same movement in many small ones. Change the formula only if this is noticeable.
- Pinch off-center, diagonally scroll, pinch while drawing, and switch to a mouse wheel, at 100% and 150% display scaling.

---

## P3 — Speculative

- **Speech-bubble / callout shapes.** Common in marketing screenshots; low priority for a developer-tool audience.
- **Custom shapes library.** Same caveat.
- **Internationalisation.** Wait for actual non-English-speaking user demand; the UI surface is small enough to translate quickly when the time comes.
- **Video capture.** A different product. Resist.
- **Browser-tab / window-content capture (DOM-aware).** A different product. Resist.

---

## Technical debt log

Cross-cutting cleanups that do not justify their own backlog entries but should be picked up when adjacent code is touched:

- **Watch specta's `f64` TypeScript mapping for `WindowBounds`**. Rust already stores plain `f64`, but the generated bindings expose `number | null`, so `windowPickerCommands.ts`'s `StrictWindowBounds` narrowing is load-bearing until specta can emit non-null numeric fields here.
- **Schema versioning beyond `version: u32`.** Settings now have a version field, but no migration framework. The first time we rename or change a field, add a `migrate(old, version) -> CaptureSettings` function rather than just bumping the number.
