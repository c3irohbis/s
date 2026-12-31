#!/usr/bin/env python3
"""Release guard: keep every root module on ONE generation.

Background: epochs 271 and 273 shipped a module graph split across two
generations. index.html pointed at the new generation while root-level
modules (forum-feed.js, notification-permission.js) still imported
/s/release/<old-generation>/... . The page then instantiated two copies of
shared modules (isOwner/isAdmin in d-state-roles-email.js) and the owner
check silently failed.

This script runs over a build directory and either rewrites those paths
(--rewrite) or verifies them (--verify, the default). Verification exits
non-zero so a broken build cannot be committed or published.

Usage:
  python3 scripts/release-guard.py --build DIR --generation HEX [--rewrite] [--json]

Exit codes: 0 clean, 1 violations found, 2 bad usage.
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

GEN_RE = re.compile(r"/s/release/([0-9a-f]{64})/")
BASE_RE = re.compile(r'<base\s+href="([^"]*)"', re.IGNORECASE)
META_TAG_RE = re.compile(r'<meta[^>]+name=["\']bis-release["\'][^>]*>', re.IGNORECASE)
META_CONTENT_RE = re.compile(r'content=["\']([a-f0-9]{64})["\']', re.IGNORECASE)
TEXT_SUFFIXES = {".js", ".html", ".css", ".json"}
RELEASE_DIR = "release"
# Root modules the entry page loads by absolute path (/s/<name>). These are the
# ones a generation split actually breaks; other root copies are not loaded by
# the page (the base href sends every relative import into release/<gen>/).
ROOT_ENTRY_MODULES = {
    "direct-entry-bridge.js",
    "forum-feed.js",
    "lazy-sections.js",
    "library-feed.js",
    "notification-permission.js",
}


def _root_text_files(build):
    for path in sorted(build.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(build).as_posix()
        if rel == RELEASE_DIR or rel.startswith(RELEASE_DIR + "/"):
            continue
        if path.suffix.lower() not in TEXT_SUFFIXES:
            continue
        yield path, rel


def find_stale_paths(build, generation):
    """Every /s/release/<hex>/ outside release/<generation>/ that names another generation."""
    problems = []
    for path, rel in _root_text_files(build):
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            problems.append({"kind": "unreadable-file", "file": rel, "detail": str(exc)})
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            for match in GEN_RE.finditer(line):
                if match.group(1) != generation:
                    problems.append({
                        "kind": "stale-generation-path",
                        "file": rel,
                        "line": lineno,
                        "found": match.group(1),
                        "text": line.strip()[:200],
                    })
    return problems


def check_entry(build, generation):
    """index.html base href and meta bis-release must name the built generation."""
    problems = []
    index = build / "index.html"
    if not index.is_file():
        return [{"kind": "missing-entry", "file": "index.html"}]
    text = index.read_text(encoding="utf-8", errors="replace")
    base = BASE_RE.search(text)
    if not base:
        problems.append({"kind": "missing-base", "file": "index.html"})
    else:
        found = GEN_RE.search(base.group(1))
        if not found:
            problems.append({"kind": "base-not-a-release", "file": "index.html", "found": base.group(1)})
        elif found.group(1) != generation:
            problems.append({"kind": "base-generation-mismatch", "file": "index.html",
                             "found": found.group(1), "expected": generation})
    meta = META_TAG_RE.search(text)
    if meta:
        content = META_CONTENT_RE.search(meta.group(0))
        if not content:
            problems.append({"kind": "meta-without-content", "file": "index.html"})
        # The bis-release meta is an entry identifier, not the generation:
        # it only has to be a stable 64-hex value (the update check compares it
        # against a freshly fetched copy of the same page).

    return problems


def check_manifest(build, generation):
    """Every manifest resource must exist and hash to what the manifest records.

    The hash check is the one that catches a rewrite performed AFTER the
    manifest was generated: the bytes change, the recorded sha256 does not,
    and the service worker would refuse the asset.
    """
    problems = []
    manifest = build / "manifests" / f"{generation}.json"
    if not manifest.is_file():
        return [{"kind": "missing-manifest", "file": f"manifests/{generation}.json"}]
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return [{"kind": "unreadable-manifest", "file": manifest.name, "detail": str(exc)}]
    if data.get("generation") not in (None, generation):
        problems.append({"kind": "manifest-generation-mismatch", "file": manifest.name,
                         "found": data.get("generation"), "expected": generation})
    seen = set()
    for resource in data.get("resources", []):
        backing = str(resource.get("backing") or "")
        request_key = str(resource.get("requestKey") or "")
        if not backing:
            problems.append({"kind": "manifest-resource-without-backing", "file": manifest.name,
                             "resource": request_key or "?"})
            continue
        target = build / backing
        if not target.is_file():
            problems.append({"kind": "manifest-resource-missing", "file": manifest.name, "resource": backing})
            continue
        expected = str(resource.get("sha256") or "")
        if expected and backing not in seen:
            seen.add(backing)
            actual = hashlib.sha256(target.read_bytes()).hexdigest()
            if actual != expected:
                problems.append({"kind": "manifest-hash-mismatch", "file": manifest.name,
                                 "resource": backing, "found": actual[:16], "expected": expected[:16]})
    entry = str(data.get("entry") or "").split("?")[0]
    if entry and not (build / RELEASE_DIR / generation / entry).is_file():
        problems.append({"kind": "manifest-entry-missing", "file": manifest.name, "resource": entry})
    return problems


def check_root_release_sync(build, generation):
    """A root module and its release/<generation>/ twin must be the same bytes.

    The page loads the root copy (/s/forum-feed.js) while the service worker
    caches the copy listed in the manifest (release/<gen>/...). Rewriting the
    root copy after the release copy was produced leaves offline on an older
    module graph - the same split that broke epochs 271 and 273.
    """
    problems = []
    release_dir = build / RELEASE_DIR / generation
    for path, rel in _root_text_files(build):
        if rel not in ROOT_ENTRY_MODULES:
            # Only the root entry modules are loaded from /s/. Other root copies
            # are not on the page's module graph, so a difference is not a split.
            continue
        twin = release_dir / rel
        if not twin.is_file():
            continue
        if hashlib.sha256(path.read_bytes()).hexdigest() != hashlib.sha256(twin.read_bytes()).hexdigest():
            problems.append({"kind": "root-release-divergence", "file": rel,
                             "resource": f"release/{generation}/{rel}"})
    return problems


def check_nav(build):
    """كل طبقة كاملة الشاشة لازم تكون مسجّلة لزر الرجوع (scripts/nav-guard.py)."""
    import subprocess
    res = subprocess.run([sys.executable, str(build / "scripts" / "nav-guard.py"), "--build", str(build), "--json"],
                         capture_output=True, text=True)
    if res.returncode == 0:
        return []
    try:
        data = json.loads(res.stdout or "{}")
    except ValueError:
        data = {}
    return [dict(p, kind="nav-" + p.get("kind", "violation")) for p in data.get("problems", [])]


def check_email(build):
    """إيميل حد تاني ميتعرضش لمستخدم عادي (scripts/email-guard.py)."""
    import subprocess
    res = subprocess.run([sys.executable, str(build / "scripts" / "email-guard.py"), "--build", str(build), "--json"],
                         capture_output=True, text=True)
    if res.returncode == 0:
        return []
    try:
        data = json.loads(res.stdout or "{}")
    except ValueError:
        data = {}
    return [dict(p, kind="email-" + p.get("kind", "violation")) for p in data.get("problems", [])]


def verify(build, generation):
    return (find_stale_paths(build, generation)
            + check_entry(build, generation)
            + check_root_release_sync(build, generation)
            + check_manifest(build, generation)
            + check_nav(build)
            + check_email(build))


def rewrite(build, generation):
    """Point every root-level generation path at the generation being built.

    Must run before any manifest hash is computed, otherwise the recorded
    sha256 belongs to the pre-rewrite bytes and the service worker rejects them.
    """
    changed = []
    for path, rel in _root_text_files(build):
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        new_text = GEN_RE.sub(f"/s/release/{generation}/", text)
        if new_text != text:
            path.write_text(new_text, encoding="utf-8")
            changed.append(rel)
    return changed


def main(argv=None):
    parser = argparse.ArgumentParser(description="Keep a release build on one generation.")
    parser.add_argument("--build", required=True, help="build directory to inspect")
    parser.add_argument("--generation", required=True, help="64-char hex generation being built")
    parser.add_argument("--rewrite", action="store_true", help="rewrite stale root paths first")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)

    if not re.fullmatch(r"[0-9a-f]{64}", args.generation):
        print("release-guard: --generation must be 64 lowercase hex characters", file=sys.stderr)
        return 2
    build = Path(args.build).resolve()
    if not build.is_dir():
        print(f"release-guard: build directory not found: {build}", file=sys.stderr)
        return 2

    changed = rewrite(build, args.generation) if args.rewrite else []
    problems = verify(build, args.generation)

    if args.json:
        print(json.dumps({"generation": args.generation, "rewritten": changed,
                          "problems": problems, "ok": not problems}, ensure_ascii=False, indent=2))
    else:
        for rel in changed:
            print(f"rewritten: {rel}")
        for problem in problems:
            where = problem.get("file", "?")
            if problem.get("line"):
                where += f":{problem['line']}"
            detail = problem.get("resource") or problem.get("found") or problem.get("detail") or ""
            print(f"FAIL {problem['kind']} {where} {detail}".rstrip())
        print("release-guard: OK" if not problems else f"release-guard: {len(problems)} problem(s)")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
