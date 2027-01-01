"""The cases of scroll-capture-probe.py on macOS, with the same page and checks.

It moves the mouse and replaces the clipboard, so use a Mac nobody is working
at, unlocked. WKWebView has no debugging port here, so the app is driven through
Accessibility. An ssh session works when sshd has that permission; the app needs
Screen Recording, which only a person can grant, once per identifier and team.

  export VITE_SCROLL_CAPTURE=1
  npx tauri build --bundles app --config demo.json   # signed, or the grant is lost
  uv run --with playwright --with pillow --with pyobjc-framework-Quartz \
      --with pyobjc-framework-ApplicationServices \
      python tools/scroll-capture-probe-mac.py APP IDENTIFIER OUT [--only CASE ...]
"""

import importlib.util
import json
import subprocess
import time
from pathlib import Path

import ApplicationServices as AS
import Quartz

spec = importlib.util.spec_from_file_location(
    "scroll_capture_probe", Path(__file__).with_name("scroll-capture-probe.py")
)
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)

MESSAGES = ("Scrolling region captured", "No scrolling", "Could not", "exceeded")


def post(event):
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, event)


def pointer(kind, x, y):
    post(Quartz.CGEventCreateMouseEvent(None, kind, (x, y), 0))


def drag(x1, y1, x2, y2):
    pointer(Quartz.kCGEventMouseMoved, x1, y1)
    time.sleep(0.1)
    pointer(Quartz.kCGEventLeftMouseDown, x1, y1)
    for step in range(1, 11):
        x, y = x1 + (x2 - x1) * step / 10, y1 + (y2 - y1) * step / 10
        pointer(Quartz.kCGEventLeftMouseDragged, x, y)
        time.sleep(0.02)
    time.sleep(0.1)
    pointer(Quartz.kCGEventLeftMouseUp, x2, y2)


def wheel(delta):
    # Chromium on Windows moves 100 CSS pixels for a notch of 120.
    post(
        Quartz.CGEventCreateScrollWheelEvent(
            None, Quartz.kCGScrollEventUnitPixel, 1, round(delta * 100 / 120)
        )
    )


def region_shortcut():
    flags = (
        Quartz.kCGEventFlagMaskCommand
        | Quartz.kCGEventFlagMaskShift
        | Quartz.kCGEventFlagMaskAlternate
    )
    for down in (True, False):  # Cmd+Shift+Option+4, the macOS default
        event = Quartz.CGEventCreateKeyboardEvent(None, 21, down)
        Quartz.CGEventSetFlags(event, flags)
        post(event)


def attribute(element, name):
    return AS.AXUIElementCopyAttributeValue(element, name, None)[1]


def walk(element):
    yield element
    for child in attribute(element, "AXChildren") or ():
        yield from walk(child)


class MacProbe(base.Probe):
    def __init__(self, args, playwright):
        self.identifier = args.identifier
        self.stop_app()
        self.write_fixture(
            args, Path.home() / "Library/Application Support" / args.identifier
        )
        self.browser = playwright.chromium.launch(headless=False, chromium_sandbox=True)
        self.page = self.browser.new_context(no_viewport=True).new_page()
        session = self.page.context.new_cdp_session(self.page)
        window = session.send("Browser.getWindowForTarget")["windowId"]
        screen = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID()).size
        height = min(980, int(screen.height) - 50)  # a MacBook has 982 points
        bounds = {"left": 0, "top": 30, "width": 1300, "height": height}
        session.send("Browser.setWindowBounds", {"windowId": window, "bounds": bounds})
        # Through LaunchServices, or the permission of the shell would count.
        subprocess.run(["open", args.app], check=True)
        deadline = time.monotonic() + 20
        while not (self.pid() and self.button("Scrolling region (beta)")):
            if time.monotonic() > deadline:
                raise RuntimeError(f"No beta button; visible: {self.texts()[:20]}")
            time.sleep(0.3)

    def pid(self):
        found = AS.NSRunningApplication.runningApplicationsWithBundleIdentifier_(
            self.identifier
        )
        return found[0].processIdentifier() if found else None

    def stop_app(self):
        for app in AS.NSRunningApplication.runningApplicationsWithBundleIdentifier_(
            self.identifier
        ):
            app.terminate()
        time.sleep(1.5)

    def close(self):
        self.stop_app()
        self.browser.close()

    def elements(self):
        return walk(AS.AXUIElementCreateApplication(self.pid()))

    def button(self, name):
        for element in self.elements():
            if attribute(element, "AXRole") == "AXButton" and name in (
                attribute(element, "AXTitle"),
                attribute(element, "AXDescription"),
            ):
                return element
        return None

    def texts(self):
        return [
            str(attribute(e, "AXValue"))
            for e in self.elements()
            if attribute(e, "AXRole") == "AXStaticText"
        ]

    def status(self):
        texts = self.texts()
        known = [t for t in texts if any(m in t for m in MESSAGES)]
        return known[-1] if known else " | ".join(texts[-6:])

    def overlay_visible(self):
        width = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID()).size.width
        windows = Quartz.CGWindowListCopyWindowInfo(
            Quartz.kCGWindowListOptionOnScreenOnly, Quartz.kCGNullWindowID
        )
        return any(
            w["kCGWindowOwnerPID"] == self.pid()
            and w["kCGWindowBounds"]["Width"] >= width
            for w in windows
        )

    def check_uncovered(self, left, top, width, height):
        """Refuse when a permission question or another program is in front."""
        # Front to back, so the first ordinary window here has to be the source.
        for w in Quartz.CGWindowListCopyWindowInfo(
            Quartz.kCGWindowListOptionOnScreenOnly, Quartz.kCGNullWindowID
        ):
            b = w["kCGWindowBounds"]
            if (
                0 <= w["kCGWindowLayer"] < 20  # below the Dock's transparent layer
                and w["kCGWindowOwnerPID"] != self.pid()
                and b["X"] < left + width
                and b["X"] + b["Width"] > left
                and b["Y"] < top + height
                and b["Y"] + b["Height"] > top
            ):
                if (
                    w["kCGWindowLayer"] == 0
                    and b["X"] <= left
                    and b["X"] + b["Width"] >= left + width
                    and b["Y"] <= top
                    and b["Y"] + b["Height"] >= top + height
                ):
                    return
                raise RuntimeError(f"{w['kCGWindowOwnerName']} covers the region")

    def capture(self, action):
        self.page.bring_to_front()
        left, top = self.page.evaluate("[screenX, screenY + outerHeight - innerHeight]")
        ratio = self.page.evaluate("devicePixelRatio")
        x, y, width, height = base.REGION
        if y + height > self.page.evaluate("innerHeight"):
            raise RuntimeError("The region does not fit the browser window")
        self.check_uncovered(left + x, top + y, width, height)
        before = set(self.saves.iterdir())
        AS.AXUIElementPerformAction(self.button("Scrolling region (beta)"), "AXPress")
        deadline = time.monotonic() + 10
        while not self.overlay_visible():
            if time.monotonic() > deadline:
                raise RuntimeError(f"No region overlay: {self.status()}")
            time.sleep(0.05)
        time.sleep(1.5)
        drag(left + x, top + y, left + x + width, top + y + height)
        pointer(Quartz.kCGEventMouseMoved, left + x + width / 2, top + y + height / 2)
        time.sleep(0.6)
        if self.overlay_visible():
            raise RuntimeError("The overlay did not take the selection")
        self.under = "page"
        started = time.monotonic()
        action(self.page)
        while not self.button("Scrolling region (beta)"):
            if time.monotonic() - started > 45:
                raise RuntimeError("The capture did not end")
            time.sleep(0.2)
        seconds = round(time.monotonic() - started, 1)
        scrolled = self.page.evaluate("scrollY")
        time.sleep(0.5)
        files = sorted(set(self.saves.iterdir()) - before)
        place = tuple(round(v * ratio) for v in base.REGION)
        return place, round(scrolled * ratio), files, seconds

    def clipboard(self):
        AS.AXUIElementPerformAction(self.button("Copy"), "AXPress")
        time.sleep(1.5)
        image = base.ImageGrab.grabclipboard()
        return image.convert("RGB") if image else None

    def disabled(self):
        raise SystemExit("--flag-off is checked on Windows only")


base.wheel = wheel
base.region_shortcut = region_shortcut
base.Probe = MacProbe

if __name__ == "__main__":
    print(json.dumps({"post": Quartz.CGPreflightPostEventAccess()}))
    raise SystemExit(base.main())
