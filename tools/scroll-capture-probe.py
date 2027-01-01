"""Scroll a known page under a real ScreenPick window and compare the PNG.

This file is for Windows; scroll-capture-probe-mac.py runs the same cases on
macOS. It moves the mouse, covers the primary display and replaces the clipboard,
so run it on a machine nobody is using, in the signed-in desktop session. Build a demo copy with its own identifier first (PowerShell):

  $env:VITE_SCROLL_CAPTURE = "1"; $env:CARGO_PROFILE_DEV_OPT_LEVEL = "3"
  npx tauri build --debug --no-bundle --features checks --config demo.json

demo.json is described in AGENTS.md, "Command line". Without the optimised dev
profile a frame takes so long that ordinary scrolling counts as a jump. Then:

  uv run --with playwright --with pillow python tools/scroll-capture-probe.py \
      APP IDENTIFIER OUT [--scale 100|150] [--only CASE ...]

OUT must be inside the user profile; ScreenPick refuses to save elsewhere.

Every expected image comes from the browser's own full-page picture at the same
scale, never from ScreenPick. A case passes when the PNG equals the reference
pixel for pixel, or when ScreenPick refused and wrote no file. OUT receives
actual, expected and difference images plus report.json.
"""

import argparse
import ctypes
import functools
import io
import json
import os
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

from PIL import Image, ImageChops, ImageGrab
from playwright.sync_api import sync_playwright

WINDOWS = sys.platform == "win32"
user32 = ctypes.windll.user32 if WINDOWS else None
PORT = 9333
# CSS pixels inside the page. Multiples of 20 stay whole at 125 and 150 %.
REGION = (100, 200, 900, 500)  # x, y, width, height

FIXTURE = """<!doctype html><meta charset=utf-8><title>Scroll fixture</title>
<style>
body{margin:0;background:#fff;font:18px/24px Arial}
.row{height:40px;box-sizing:border-box;padding:8px 120px;border-bottom:1px solid #999}
.card{height:220px;box-sizing:border-box;padding:20px 120px;border:10px solid #47a}
.sticky{position:fixed;top:0;left:0;right:0;height:260px;background:#fd6;padding-left:120px}
</style><body><script>
const q = new URLSearchParams(location.search);
const row = n => `<div class=row style="background:hsl(${n * 47 % 360} 60% 88%)">` +
  `${String(n).padStart(4, '0')} reference row at ${n * 40} px</div>`;
let html = '';
for (let n = 0; n < 150; n++) {
  // Row 30 to 50 make room for the awkward content, which is taller than the region.
  if (n === 30 && q.has('cards')) html += '<div class=card>The same card</div>'.repeat(12);
  if (n === 30 && q.has('blank')) html += '<div style="height:1600px"></div>';
  html += row(n);
}
if (q.has('sticky')) html += '<div class=sticky>Fixed header</div>';
document.body.innerHTML = html;
</script>"""


# --- native input -----------------------------------------------------------


class KeyInput(ctypes.Structure):
    _fields_ = [
        ("vk", wintypes.WORD),
        ("scan", wintypes.WORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("extra", ctypes.c_size_t),
    ]


class MouseInput(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("data", wintypes.LONG),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("extra", ctypes.c_size_t),
    ]


class InputUnion(ctypes.Union):
    _fields_ = [("mouse", MouseInput), ("key", KeyInput)]


class Input(ctypes.Structure):
    _fields_ = [("kind", wintypes.DWORD), ("u", InputUnion)]


def send(event):
    if user32.SendInput(1, ctypes.byref(event), ctypes.sizeof(Input)) != 1:
        raise RuntimeError("SendInput was refused; is the session locked?")


def mouse(flags, data=0):
    send(Input(0, InputUnion(mouse=MouseInput(0, 0, data, flags, 0, 0))))


def drag(x1, y1, x2, y2):
    user32.SetCursorPos(x1, y1)
    time.sleep(0.1)
    mouse(0x2)
    for step in range(1, 11):
        user32.SetCursorPos(x1 + (x2 - x1) * step // 10, y1 + (y2 - y1) * step // 10)
        time.sleep(0.02)
    time.sleep(0.1)
    mouse(0x4)


def wheel(delta):
    mouse(0x800, delta)


def region_shortcut():
    keys = [0x11, 0x10, 0x34]  # Ctrl+Shift+4, the Windows default
    for vk in keys:
        send(Input(1, InputUnion(key=KeyInput(vk, 0, 0, 0, 0))))
    for vk in reversed(keys):
        send(Input(1, InputUnion(key=KeyInput(vk, 0, 2, 0, 0))))


def window_under_pointer():
    point = wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(point))
    user32.WindowFromPoint.argtypes = [wintypes.POINT]
    user32.WindowFromPoint.restype = wintypes.HWND
    name = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(wintypes.HWND(user32.WindowFromPoint(point)), name, len(name))
    return name.value


# --- display scale ----------------------------------------------------------


class DpiGet(ctypes.Structure):
    _fields_ = [
        ("kind", ctypes.c_int32),
        ("size", ctypes.c_uint32),
        ("adapter", ctypes.c_int64),
        ("id", ctypes.c_uint32),
        ("low", ctypes.c_int32),
        ("current", ctypes.c_int32),
        ("high", ctypes.c_int32),
    ]


class DpiSet(ctypes.Structure):
    _fields_ = DpiGet._fields_[:4] + [("relative", ctypes.c_int32)]


def set_scale(percent):
    """Set the primary display's scale as the Settings app does; return the old one."""
    steps = [100, 125, 150, 175, 200, 225, 250, 300, 350]
    paths, modes = ctypes.c_uint32(), ctypes.c_uint32()
    user32.GetDisplayConfigBufferSizes(2, ctypes.byref(paths), ctypes.byref(modes))
    path_data = (ctypes.c_byte * (72 * paths.value))()
    mode_data = (ctypes.c_byte * (64 * modes.value))()
    if user32.QueryDisplayConfig(
        2, ctypes.byref(paths), path_data, ctypes.byref(modes), mode_data, None
    ):
        raise RuntimeError("QueryDisplayConfig failed")
    if paths.value != 1:
        raise RuntimeError("--scale supports one active display only")
    adapter = ctypes.c_int64.from_buffer(path_data, 0).value
    source = ctypes.c_uint32.from_buffer(path_data, 8).value
    get = DpiGet(-3, ctypes.sizeof(DpiGet), adapter, source)
    if user32.DisplayConfigGetDeviceInfo(ctypes.byref(get)):
        raise RuntimeError("Reading the display scale failed")
    # Steps are relative to the recommended scale, which sits -low above 100 %.
    old = steps[get.current - get.low]
    if percent != old:
        request = DpiSet(
            -4, ctypes.sizeof(DpiSet), adapter, source, steps.index(percent) + get.low
        )
        if user32.DisplayConfigSetDeviceInfo(ctypes.byref(request)):
            raise RuntimeError("Setting the display scale failed")
        time.sleep(3)
    return old


# --- cases ------------------------------------------------------------------


def notches(count, pause, delta=-120):
    def run(_page):
        for _ in range(count):
            wheel(delta)
            time.sleep(pause)

    return run


def varied(_page):
    for delta, pause in [(-40, 0.1), (-120, 0.3), (-20, 0.05), (-80, 0.15)] * 5:
        wheel(delta)
        time.sleep(pause)


def pauses(_page):
    for _ in range(4):
        notches(3, 0.3)(_page)
        time.sleep(1.2)


def then_shortcut(page):
    notches(5, 0.3)(page)
    time.sleep(0.5)
    region_shortcut()


def jump(page):
    notches(2, 0.3)(page)
    page.evaluate("scrollBy({top: 1500, behavior: 'instant'})")


def reverse(page):
    notches(4, 0.3)(page)
    notches(2, 0.3, 120)(page)


def resize(page):
    notches(3, 0.3)(page)
    page.evaluate("document.body.style.zoom = 1.25")
    notches(3, 0.3)(page)


def whole_cards(page):
    """Reach the cards, then move by exactly one card while nothing looks changed."""
    while page.evaluate("scrollY") < 1200:
        page.evaluate("scrollBy({top: 100, behavior: 'instant'})")
        time.sleep(0.35)
    # Stay below the two seconds that end a capture.
    for _ in range(3):
        page.evaluate("scrollBy({top: 220, behavior: 'instant'})")
        time.sleep(0.35)
    for _ in range(16):
        page.evaluate("scrollBy({top: 100, behavior: 'instant'})")
        time.sleep(0.35)


def endless(_page):
    until = time.monotonic() + 33
    while time.monotonic() < until:
        wheel(-20)
        time.sleep(0.4)


NO_MATCH = "Could not match the scroll"
# name: (query, action, expected refusal). None: only the exact image will do.
# A tuple: the exact image is fine too, a wrong one never is.
CASES = {
    "slow": ("", notches(10, 0.35), None),
    "varied": ("", varied, None),
    "pauses": ("", pauses, None),
    "shortcut": ("", then_shortcut, None),
    "still": ("", lambda _: None, "No scrolling detected"),
    "jump": ("", jump, NO_MATCH),
    "after-failure": ("", notches(4, 0.35), None),
    "reverse": ("", reverse, NO_MATCH),
    "sticky": ("sticky", notches(6, 0.35), NO_MATCH),
    "cards": ("cards", notches(40, 0.3), (NO_MATCH,)),
    "cards-hidden": ("cards", whole_cards, NO_MATCH),
    "blank": ("blank", notches(32, 0.3), (NO_MATCH,)),
    "resize": ("", resize, NO_MATCH),
    "time-limit": ("", endless, "exceeded 30 seconds"),
}


def worst(a, b):
    """The largest difference of one color value between two pictures."""
    return max(high for _low, high in ImageChops.difference(a, b).getextrema())


class Probe:
    def __init__(self, args, playwright):
        self.write_fixture(args, Path(os.environ["APPDATA"]) / args.identifier)
        self.browser = playwright.chromium.launch(headless=False, chromium_sandbox=True)
        self.page = self.browser.new_context(no_viewport=True).new_page()
        # Full screen puts page pixel (0, 0) at screen pixel (0, 0).
        session = self.page.context.new_cdp_session(self.page)
        window = session.send("Browser.getWindowForTarget")["windowId"]
        session.send(
            "Browser.setWindowBounds",
            {"windowId": window, "bounds": {"windowState": "fullscreen"}},
        )
        time.sleep(1)
        place = self.page.evaluate("[screenX, screenY, innerWidth, screen.width]")
        if place[:2] != [0, 0] or place[2] != place[3]:
            raise RuntimeError(f"The page does not fill the screen: {place}")
        environment = dict(
            os.environ,
            WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={PORT}",
        )
        self.app = subprocess.Popen([args.app], env=environment)
        self.main = self.connect(playwright)

    def write_fixture(self, args, config):
        self.tolerance = args.color_tolerance
        self.out = Path(args.out).resolve()
        self.saves = self.out / "saved"
        self.saves.mkdir(parents=True, exist_ok=True)
        config.mkdir(exist_ok=True)
        (config / "capture-settings.json").write_text(
            json.dumps(
                {
                    "version": 1,
                    "saveDirectory": str(self.saves),
                    "checkForUpdatesOnStartup": False,
                }
            ),
            encoding="utf-8",
        )
        fixture = self.out / "fixture.html"
        fixture.write_text(FIXTURE, encoding="utf-8")
        self.url = fixture.as_uri()

    def connect(self, playwright):
        deadline = time.monotonic() + 30
        while True:
            try:
                webview = playwright.chromium.connect_over_cdp(
                    f"http://127.0.0.1:{PORT}"
                )
                page = webview.contexts[0].pages[0]
                page.locator(".status-message").wait_for(timeout=5000)
                return page
            except Exception:
                if self.app.poll() is not None or time.monotonic() > deadline:
                    raise
                time.sleep(0.5)

    def close(self):
        self.app.terminate()
        self.browser.close()

    def status(self):
        return self.main.locator(".status-message").inner_text().strip()

    def reference(self, query):
        """The whole page, drawn by the browser without any scrolling."""
        self.page.goto(f"{self.url}?{query}")
        return Image.open(io.BytesIO(self.page.screenshot(full_page=True))).convert(
            "RGB"
        )

    def capture(self, action):
        """Select the region, scroll, and wait until ScreenPick is done."""
        ratio = self.page.evaluate("devicePixelRatio")
        x, y, width, height = (round(v * ratio) for v in REGION)
        before = set(self.saves.iterdir())
        button = self.main.get_by_role("button", name="Scrolling region (beta)")
        button.click()
        # The overlay is a page of its own in the same webview process.
        contexts = self.main.context.browser.contexts
        deadline = time.monotonic() + 10
        while not any("region-selector" in p.url for c in contexts for p in c.pages):
            if time.monotonic() > deadline:
                raise RuntimeError(f"No region overlay: {self.status()}")
            self.main.wait_for_timeout(50)
        self.main.wait_for_timeout(1200)
        drag(x, y, x + width, y + height)
        user32.SetCursorPos(x + width // 2, y + height // 2)
        time.sleep(0.6)
        under = window_under_pointer()
        if under != "Chrome_RenderWidgetHostHWND":
            raise RuntimeError(f"{under} covers the page")
        started = time.monotonic()
        action(self.page)
        # The button's label returns once the capture is no longer pending.
        button.wait_for(timeout=45000)
        seconds = round(time.monotonic() - started, 1)
        # Read only now: the browser eases out after the last wheel event.
        scrolled = self.page.evaluate("scrollY")
        time.sleep(0.5)
        files = sorted(set(self.saves.iterdir()) - before)
        self.under = under
        return (x, y, width, height), round(scrolled * ratio), files, seconds

    def disabled(self):
        """A normal build offers neither the button nor the native command."""
        # Control: wait for the list the button would follow.
        modes = self.main.locator(".capture-list button")
        modes.first.wait_for()
        others = modes.count()
        # The full label: Recent entries are buttons named "Scrolling region" too.
        buttons = self.main.get_by_text("Scrolling region (beta)").count()
        answer = self.main.evaluate(
            """() => window.__TAURI_INTERNALS__.invoke('start_scrolling_region', {id: 1})
            .then(() => 'started', error => String(error))"""
        )
        ok = buttons == 0 and others > 0 and "disabled in this build" in answer
        return {"case": "flag-off", "buttons": buttons, "native": answer, "ok": ok}

    def clipboard(self):
        """What the user gets from Copy, through the editor's own renderer."""
        self.main.get_by_role("button", name="Copy", exact=True).first.click()
        self.main.wait_for_timeout(1500)
        image = ImageGrab.grabclipboard()
        return image.convert("RGB") if isinstance(image, Image.Image) else None

    def run(self, name):
        query, action, expected = CASES[name]
        reference = self.reference(query)
        (x, y, width, height), scrolled, files, seconds = self.capture(action)
        result = {
            "case": name,
            "expected": expected,
            "scrolled": scrolled,
            "seconds": seconds,
            "under_pointer": self.under,
            "status": self.status(),
            "files": [f.name for f in files],
        }
        if not files:
            message = expected[0] if isinstance(expected, tuple) else expected
            # Any other error (save folder, permission) is not a refusal.
            result["ok"] = message is not None and message in result["status"]
            result["outcome"] = "refused"
            return result
        actual = Image.open(files[0]).convert("RGB")
        actual.save(self.out / f"{name}-actual.png")
        want = reference.crop((x, y, x + width, y + height + scrolled))
        want.save(self.out / f"{name}-expected.png")
        result.update(actual=actual.size, want=want.size)
        same = actual.size == want.size and worst(actual, want) <= self.tolerance
        if same and self.tolerance:
            # Control: one row off must not pass as a color difference.
            box = (0, 1, *want.size)
            off = worst(actual.crop(box), want.crop((0, 0, width, want.height - 1)))
            result["worst"], result["one_row_off"] = worst(actual, want), off
            same = off > 4 * self.tolerance
        if not same:
            size = tuple(map(min, actual.size, want.size))
            box = (0, 0, *size)
            difference = ImageChops.difference(actual.crop(box), want.crop(box))
            difference.point(lambda v: min(255, v * 8)).save(
                self.out / f"{name}-diff.png"
            )
            result["difference"] = difference.getbbox()
        result["outcome"] = "exact" if same else "WRONG IMAGE"
        result["ok"] = same and not isinstance(expected, str)
        if name == "slow":
            copied = self.clipboard()
            result["export"] = bool(
                copied
                and copied.size == actual.size
                and not ImageChops.difference(copied, actual).getbbox()
            )
            result["ok"] = result["ok"] and result["export"]
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("app")
    parser.add_argument("identifier")
    parser.add_argument("out")
    parser.add_argument("--scale", type=int, choices=[100, 125, 150, 200])
    parser.add_argument("--only", nargs="+", choices=CASES)
    parser.add_argument(
        "--color-tolerance",
        type=int,
        default=0,
        help="steps of 255; a display with its own color profile needs about 8",
    )
    parser.add_argument(
        "--flag-off", action="store_true", help="APP was built without the flag"
    )
    args = parser.parse_args()
    names = ["flag-off"] if args.flag_off else args.only or list(CASES)
    if args.identifier == "com.tstone1.screenpick":
        parser.error("use a demo identifier; this probe replaces the settings file")
    if WINDOWS:
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    restore = None
    if args.scale:
        restore = functools.partial(set_scale, set_scale(args.scale))
    results = []
    try:
        with sync_playwright() as playwright:
            probe = Probe(args, playwright)
            try:
                for name in names:
                    result = probe.disabled() if args.flag_off else probe.run(name)
                    results.append(result)
                    print(
                        "[PASS]" if result["ok"] else "[FAIL]",
                        json.dumps(result),
                        flush=True,
                    )
            finally:
                probe.close()
    finally:
        if restore:
            restore()
        Path(args.out, "report.json").write_text(
            json.dumps(results, indent=2), encoding="utf-8"
        )
    failed = sum(not r["ok"] for r in results)
    print(f"{len(results) - failed} of {len(results)} cases passed")
    return 1 if failed or len(results) != len(names) else 0


if __name__ == "__main__":
    raise SystemExit(main())
