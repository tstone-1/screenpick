# Security Policy

## Supported versions

Only the **latest release** is supported. ScreenPick uses CalVer (`YY.M.MICRO`)
with no maintenance branches, so fixes ship in the next release rather than as
backports. If you are running an older build, update before reporting: the
in-app updater (Settings → Check for updates, or the tray menu) will get you
current. Builds before 26.7.6 have no updater; install the latest release once
by hand.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Use GitHub's private vulnerability reporting:
[**Report a vulnerability**](https://github.com/tstone-1/screenpick/security/advisories/new).
It is private to the maintainer until an advisory is published, and it keeps the
report attached to the repository.

Useful things to include, roughly in order of value: what an attacker gains, the
steps to reproduce, the ScreenPick version and OS, and a sample file if the
issue depends on one (a minimal, non-confidential one, see below).

This is a personal project maintained in spare time. Expect an acknowledgement
within about a week. There is no bug bounty. If you would like credit in the
advisory and the changelog, say so and you will get it.

## What is in scope

ScreenPick is a tray app that captures the screen, lets you annotate the
capture, and copies or saves the result. On macOS it holds the Screen Recording
permission. It has no account and no telemetry, uploads no capture, and its
only network traffic is the update check and download from GitHub. The things
most worth reporting follow from that:

- **Anything that sends a capture off the machine**, or that takes a capture
  without a shortcut, a click in the app or its tray menu, or a
  `screenpick capture` command. The
  webview's CSP allows no network connection beyond the app's own IPC.
- **Reading or writing a file the app should not touch.** Every command that
  takes a source path from the webview (copy, reveal, crop, cut, QR decoding,
  document create and re-base) accepts only files this session created, the
  capture cache and the document store (`src-tauri/src/capture_trust.rs`).
  Exports must be PNG data with a `.png` name, may not be a symlink, and must
  land in Pictures, Documents, Desktop, Downloads, the configured save folder
  or the capture cache (`src-tauri/src/export_validation.rs`). The asset
  protocol serves the app cache and the folder new captures are written to.
  A way past any of these is a finding.
- **QR codes are untrusted input.** The text of a scanned code came off the
  screen, so a code shown by a web page or a document can be hostile. ScreenPick
  never opens a decoded link by itself, and opens only `http` and `https` links,
  checked again in Rust before the OS is asked. A crafted code that opens
  anything else, runs a command, or executes script in the webview is in
  scope.
- **The updater.** Anything that would cause ScreenPick to install a payload
  not signed by the project's key, or to accept a manifest it should reject.
  Update payloads are verified with minisign against the public key committed in
  `src-tauri/tauri.conf.json`.
- **The code signatures.** Windows releases after 26.10.2 are signed as *Open
  Source Developer Timo Stein*; macOS releases from 26.7.6 are signed with an
  Apple Developer ID and notarized. A file carrying either signature that this
  repository's release workflow did not build, or a way for a pull request or a
  fork to reach the signing material, is in scope. The
  [code signing policy](README.md#code-signing-policy) says what is signed and
  where. The signatures are separate from the updater's: an installed
  ScreenPick accepts an update by the minisign key alone.
- **Escaping the webview sandbox.** The app runs under a strict CSP
  (`script-src 'self'`) with a narrow set of Tauri capabilities
  (`src-tauri/capabilities/`); the capture overlays get the core set only.
  Injection that executes script in the webview, or that reaches a command
  outside the declared capability set, is in scope, including by way of a
  window title of another app, a QR code, a command line or a hand-edited
  settings file whose values reach the UI.

## What is out of scope

- **SmartScreen warnings on Windows.** The signing certificate is new, so
  SmartScreen can still warn the first time a signed build is run, and 26.10.2
  and the releases before it are unsigned on Windows. Both are known,
  documented states, not vulnerability reports.
- **Vulnerabilities in Tauri, the system webview, or other dependencies**,
  which belong upstream, unless ScreenPick's use of them makes the impact worse
  than upstream's own assessment, in which case please do report it.
- **What a capture contains.** ScreenPick captures what is on the screen, and a
  capture you save or copy holds whatever was visible, including other apps'
  windows. Blur is an annotation: it hides pixels in the exported or copied
  image, but the capture file ScreenPick wrote when it took the capture (in
  the save folder, or the app cache when none is set) is not blurred.
- **Findings that require an already-compromised account**, such as an
  attacker who can already run programs as you (including `screenpick
  capture`), edit your settings files or replace the application bundle.

## A note on sample files

If a report needs a file to reproduce, send the smallest one that shows the
problem, and make sure it holds nothing you would not publish. Screenshots
easily carry more than intended. Advisories become public once resolved, and
attachments go with them.
