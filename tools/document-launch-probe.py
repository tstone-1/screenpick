"""Exercise file associations on an isolated Windows or macOS test account.

Install a separately named build with its own identifier and quit it first.
Run: uv run --with pillow python tools/document-launch-probe.py APP IDENTIFIER
APP is the installed .exe or .app. Leaves three editable test copies in that
build. Watch for the error between the second and third opens. For the other
native checks, see docs/lessons.md, "The .screenpick file".
"""

import argparse
import ctypes
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

from PIL import Image

WINDOWS = sys.platform == "win32"


def handler(path):
    if WINDOWS:
        # ASSOCSTR_EXECUTABLE for the default open verb, including UserChoice.
        buf = ctypes.create_unicode_buffer(32768)
        size = ctypes.c_uint(len(buf))
        if ctypes.windll.shlwapi.AssocQueryStringW(
            0, 2, ".screenpick", "open", buf, ctypes.byref(size)
        ):
            raise RuntimeError("No .screenpick handler")
        return Path(buf.value)
    script = """import AppKit
let file = URL(fileURLWithPath: CommandLine.arguments.last!)
print(NSWorkspace.shared.urlForApplication(toOpen: file)?.path ?? "")
"""
    return Path(
        subprocess.check_output(["swift", "-e", script, str(path)], text=True).strip()
    )


def instances(app):
    if WINDOWS:
        script = "Get-Process | Where-Object Path -eq $env:PROBE_APP | Select-Object -ExpandProperty Id"
        return subprocess.check_output(
            ["pwsh", "-NoProfile", "-Command", script],
            env=dict(os.environ, PROBE_APP=str(app)),
            text=True,
        ).split()
    script = """import AppKit
// AppKit can return /private/tmp for an app Swift standardizes to /tmp.
let app = URL(fileURLWithPath: CommandLine.arguments.last!).resolvingSymlinksInPath()
for process in NSWorkspace.shared.runningApplications
    where process.bundleURL?.resolvingSymlinksInPath().path == app.path {
    print(process.processIdentifier)
}
"""
    return subprocess.check_output(["swift", "-e", script, str(app)], text=True).split()


def launch(path):
    if WINDOWS:
        os.startfile(path)
    else:
        subprocess.run(["open", path], check=True)


def make_document(path, title, i):
    image = Image.new("RGB", (200 + i, 120), (20 * i, 120, 200))
    layer = [
        {
            "kind": "blur",
            "id": 1,
            "radius": 6 + i,
            "rect": {"x": i, "y": 8, "width": 62, "height": 48},
        }
    ]
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.writestr(
            "document.json",
            json.dumps(
                {
                    "format": "screenpick-document",
                    "version": 1,
                    "title": title,
                }
            ),
        )
        archive.writestr("annotations.json", json.dumps(layer))
        archive.writestr("image.png", buf.getvalue())
    return image, layer


def index(root):
    path = root / "index.json"
    return json.loads(path.read_bytes()) if path.exists() else []


def matches(root, record, expected):
    folder = root / record["id"]
    image, layer = expected
    state = json.loads((folder / "annotations.json").read_bytes())
    if not isinstance(state, dict) or state.get("annotations") != layer:
        return False
    with Image.open(folder / "base.png") as original:
        return original.convert("RGB") == image


def run(app, root, temp):
    files = [temp / f"Prüfung # {i}.screenpick" for i in range(4)]
    samples = {}
    for i, path in enumerate(files):
        if i == 2:
            path.write_bytes(b"invalid")
        else:
            samples[path] = make_document(path, f"{temp.name} {i}", i + 1)
    # Launch Services needs a real file to determine its content type.
    if handler(files[0]).resolve() != app:
        raise RuntimeError("The test build must be the default .screenpick handler")
    if instances(app):
        raise RuntimeError("Quit the test build before running the probe")
    previous = {row["id"] for row in index(root)}
    expected = {}
    first = None
    for i, path in enumerate(files):
        if path not in samples:
            launch(path)
            time.sleep(2)
            continue
        title = f"{temp.name} {i}"
        expected[title] = samples[path]
        launch(path)
        # A document is registered before its frontend saves the editable layer.
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            items = index(root)
            added = [row for row in items if row["id"] not in previous]
            if (
                [row["title"] for row in added] == list(expected)
                and previous <= {row["id"] for row in items}
                and all(matches(root, row, expected[row["title"]]) for row in added)
            ):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError(
                f"Unexpected document list, pixels or annotations at step {i}"
            )
        current = instances(app)
        if len(current) != 1 or (first is not None and current != first):
            raise RuntimeError(f"Unexpected test processes: {current}")
        first = current
    print("[OK] Cold and running opens, original pixels and annotations, same process.")
    print(
        "[OK] No extra copy from the invalid file. Check its error message separately."
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", type=Path)
    parser.add_argument("identifier")
    args = parser.parse_args()
    if not WINDOWS and sys.platform != "darwin":
        parser.error("Requires Windows or macOS")
    if (
        not args.identifier.startswith("com.tstone1.screenpick.")
        or not args.identifier.replace(".", "").isalnum()
    ):
        parser.error("Use a separate identifier such as com.tstone1.screenpick.demo")
    if args.app.name.lower() in ("screenpick.exe", "screenpick.app"):
        parser.error("Use a separately named test build")
    home = (
        Path(os.environ["LOCALAPPDATA"])
        if WINDOWS
        else Path.home() / "Library/Application Support"
    )
    with tempfile.TemporaryDirectory(prefix="launch-") as directory:
        run(
            args.app.resolve(strict=True),
            home / args.identifier / "documents",
            Path(directory),
        )
