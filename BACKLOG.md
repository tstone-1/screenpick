# ScreenPick Backlog

Planned work not yet scheduled in [ROADMAP.md](ROADMAP.md). A finished item
leaves this file in the commit that finishes it.

## Ignore inherited WebView2 settings on Windows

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
