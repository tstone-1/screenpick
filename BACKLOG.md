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

### 24. Verify native document opening in packaged builds before 26.12.9

Allow 1-2 hours for manual checks. The Finder cold-start crash is fixed
([launch ordering](docs/lessons.md)). Test the installed application through
Explorer and Finder. Confirm the file association after a fresh NSIS installation
and after installing the Mac app. Use two distinct images with different annotations.
Verify the editable copies, their annotations and a single running instance.

| Test | Windows | macOS |
| ---- | ------- | ----- |
| Cold start with a saved session. Restore it and open A. | [ ] | [ ] |
| Open B while A is open. Keep both. | [ ] | [ ] |
| Open while minimised. Restore the window and show the document. | [ ] | [ ] |
| Open while hidden in the tray or menu bar. Bring the editor forward. | [ ] | [ ] |
| Open A and B in quick succession. Keep both in order. | [ ] | [ ] |
| Reject corrupt and oversized files with an error. Preserve the existing editor state. | [ ] | [ ] |
| Open a path containing spaces, umlauts and special characters. | [ ] | [ ] |
| Upgrade from 26.12.8 and open a document through its file association. | [ ] | [ ] |

Also try opening a document during hidden login startup, before the editor first
drains the queue. Check that the window becomes visible. This is an unconfirmed risk.

For a repeatable smoke test, open the documents through the OS (`Start-Process`
on the file or `open`), then check both documents and their annotations and try a
malformed file. A process count alone misses dropped requests.

### 9. Long / scroll capture
Capturing a full webpage or chat history is the biggest feature gap between ScreenPick and CleanShot/Shottr. Hard to do well — stitching algorithms are subtle — so scope it down: capture a fixed region while the user scrolls, stitch by matching pixel rows between frames.

- New capture mode "Scrolling region": user picks a region, then scrolls; capture runs at e.g. 10 fps until they hit Stop.
- Stitching pipeline: sliding-window pixel-row match between consecutive frames; reject low-confidence matches.
- This is multi-week work. Build behind a feature flag and ship to opt-in users first.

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
- **Open-with external app.** "Edit in Photoshop / Preview / Paint" handoff. Niche; the built-in rotate, flip and resize cover the common case.
- **A notice in the app after a settings reset.** Today a system notification and the log say that the settings file could not be read, and where the old file is kept. A banner needs a new IPC command. Worth it if someone misses the notification.
- **Video capture.** A different product. Resist.
- **Browser-tab / window-content capture (DOM-aware).** A different product. Resist.

---

## Technical debt log

Cross-cutting cleanups that do not justify their own backlog entries but should be picked up when adjacent code is touched:

- **Watch specta's `f64` TypeScript mapping for `WindowBounds`**. Rust already stores plain `f64`, but the generated bindings expose `number | null`, so `windowPickerCommands.ts`'s `StrictWindowBounds` narrowing is load-bearing until specta can emit non-null numeric fields here.
- **Schema versioning beyond `version: u32`.** Settings now have a version field, but no migration framework. The first time we rename or change a field, add a `migrate(old, version) -> CaptureSettings` function rather than just bumping the number.
