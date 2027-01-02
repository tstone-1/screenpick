"""Run python3 tools/png-licenses.py --write after changing PNG dependencies."""

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "src-tauri"
OUTPUT = ROOT / "PNG-LICENSES.txt"


def run(*args):
    return subprocess.check_output(args, cwd=ROOT, encoding="utf-8")


def notices():
    # Use the runtime graph. Cargo metadata alone also includes build tools.
    tree = run("cargo", "tree", "--locked", "-p", "oxipng", "--edges", "normal",
               "--prefix", "none", "--format", "{p}", "--no-dedupe")
    if not any(line.startswith("oxipng v") for line in tree.splitlines()):
        raise ValueError("Cargo did not report oxipng")
    host = re.search(r"^host: (.+)$", run("rustc", "-vV"), re.M)[1]
    metadata = json.loads(run("cargo", "metadata", "--locked", "--format-version", "1",
                              "--filter-platform", host))
    crates = {f"{p['name']} v{p['version']}": p for p in metadata["packages"]}
    texts = {}

    def add(label, path):
        text = "\n".join(line.rstrip() for line in path.read_text(encoding="utf-8").splitlines())
        if not text.strip():
            raise ValueError(f"Empty license for {label}")
        texts.setdefault(text.rstrip(), []).append(label)

    for label in sorted(set(tree.splitlines())):
        package = crates[label]
        folder = Path(package["manifest_path"]).parent
        license_id = package["license"]
        if license_id in ("MIT OR Apache-2.0", "Apache-2.0 OR MIT", "Zlib OR Apache-2.0 OR MIT"):
            add(label, folder / "LICENSE-MIT")
        elif license_id in ("MIT", "Zlib", "Apache-2.0"):
            add(label, folder / "LICENSE")
        else:
            raise ValueError(f"Review license for {label}: {license_id}")
        for path in sorted(folder.glob("NOTICE*")):
            add(label, path)
        if package["name"] == "libdeflate-sys":
            # The Rust wrapper statically links a separately licensed C library.
            native = folder / "libdeflate"
            header = (native / "libdeflate.h").read_text(encoding="utf-8")
            version = re.search(r'#define LIBDEFLATE_VERSION_STRING\s+"([^"]+)"', header)[1]
            copying = native / "COPYING"
            # Some source files have newer copyrights than the top-level notice.
            extra = {
                line.strip().removeprefix("* ")
                for path in (native / "lib").rglob("*")
                if path.suffix in (".h", ".c")
                for line in path.read_text(encoding="utf-8").splitlines()
                if line.strip().startswith("* Copyright ")
            } - set(copying.read_text(encoding="utf-8").splitlines())
            add("\n".join([f"libdeflate v{version}", *sorted(extra)]), copying)

    sections = ["ScreenPick PNG export - third-party licenses"]
    for text, labels in texts.items():
        sections.append("\n".join(labels) + "\n\n" + text)
    return ("\n\n" + "=" * 72 + "\n\n").join(sections) + "\n"


if __name__ == "__main__":
    resources = json.loads((ROOT / "tauri.conf.json").read_text(encoding="utf-8"))["bundle"]["resources"]
    if resources.get(OUTPUT.name) != OUTPUT.name or resources.get("../LICENSE") != "LICENSE.txt":
        sys.exit("ScreenPick and PNG licenses must be bundled")
    expected = notices()
    if sys.argv[1:] == ["--write"]:
        OUTPUT.write_bytes(expected.encode("utf-8"))
    elif OUTPUT.read_text(encoding="utf-8") != expected:
        sys.exit("Review the PNG licenses and run python3 tools/png-licenses.py --write")
