"""Check GitHub before tagging main and again before publishing the draft."""

import argparse
import json
import subprocess
import sys


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", "repos/{owner}/{repo}/" + path]))


def check(sha, tag=None):
    # The first page suffices. Any open item blocks, and an older or missing
    # analysis must never substitute for a scan of the current commit.
    problems = []
    pulls = api("pulls?state=open")
    if pulls:
        problems.append("Open pull requests: " + ", ".join(str(p["number"]) for p in pulls))

    scans = api("code-scanning/analyses?tool_name=CodeQL&ref=refs/heads/main&per_page=100")
    required = {"/language:" + lang for lang in ("actions", "javascript-typescript", "python", "rust")}
    latest = {}
    for scan in scans:
        if scan["commit_sha"] == sha:
            latest.setdefault(scan["category"], scan)
    for category in sorted(required | latest.keys()):
        if category not in latest:
            problems.append(f"Missing CodeQL scan for {category} on {sha}")
        elif latest[category]["error"]:
            problems.append(f"CodeQL failed for {category}")

    alerts = api("code-scanning/alerts?tool_name=CodeQL&state=open&ref=refs/heads/main")
    if alerts:
        problems.append("Open CodeQL alerts: " + ", ".join(str(a["number"]) for a in alerts))
    if api("git/ref/heads/main")["object"]["sha"] != sha:
        problems.append("Release commit differs from origin/main")
    if tag and api(f"commits/{tag}")["sha"] != sha:
        problems.append("Remote tag differs from local release commit")
    if problems:
        sys.exit("\n".join(problems))
    print(f"[OK] CodeQL complete, no open alerts or pull requests on main at {sha}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag", nargs="?")
    tag = parser.parse_args().tag
    sha = subprocess.check_output(
        ["git", "rev-parse", "--verify", "--end-of-options", (tag or "HEAD") + "^{commit}"],
        text=True,
    ).strip()
    check(sha, tag)
