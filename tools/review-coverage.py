"""Report cumulative full-file review coverage. Use --list remaining for the next round."""

import argparse
import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEDGER = ROOT / "docs/review-coverage.json"


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def excluded(path):
    if path == "docs/review-coverage.json" or path.startswith("docs/reviews/"):
        return "review record"
    if path.endswith(".md"):
        return "documentation"
    if path in {"src/lib/bindings.ts", "src-tauri/Cargo.lock", "package-lock.json"}:
        return "generated contract or lockfile"
    if Path(path).suffix.lower() in {".png", ".icns", ".ico", ".gif"}:
        return "image asset"
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--list", choices=("remaining", "current", "excluded"))
    args = parser.parse_args()
    # Include new, uncommitted source and stop crediting files deleted locally.
    paths = sorted(set(git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
                       .decode().split("\0")) - {""})
    paths = [path for path in paths if (ROOT / path).is_file()]
    eligible = [path for path in paths if not excluded(path)]
    # Git applies the same path filters used at commit time, including eol=lf.
    blobs = git("hash-object", "--", *eligible).decode().splitlines() if eligible else []
    history = json.loads(LEDGER.read_text(encoding="utf-8"))
    seen = {(path, blob) for cycle in history["cycles"]
            for path, blob in cycle["full"].items()}
    current = {path for path, blob in zip(eligible, blobs, strict=True) if (path, blob) in seen}
    if args.list == "excluded":
        for path in paths:
            if reason := excluded(path):
                print(f"{path}\t{reason}")
    elif args.list:
        for path in eligible:
            if (path in current) == (args.list == "current"):
                print(path)
    percent = 100 * len(current) / len(eligible) if eligible else 0
    print(f"{len(current)}/{len(eligible)} current ({percent:.1f}%), "
          f"{len(eligible) - len(current)} remaining, {len(paths) - len(eligible)} excluded")


if __name__ == "__main__":
    main()
