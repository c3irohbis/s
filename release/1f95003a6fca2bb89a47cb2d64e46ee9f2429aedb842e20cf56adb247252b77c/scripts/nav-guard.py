#!/usr/bin/env python3
"""Nav guard: every full-screen layer must be registered for the phone back button.

Rule: an element that renders as a fixed, full-surface layer (the things that
cover the page and its top bar) must appear in _MODAL_REGISTRY in js/back-nav.js.
That registry is what makes one press of the phone's back button step out of the
layer instead of leaving the site.

Run over a build directory. Exit 1 with the offending ids, 0 when clean.

Usage: python3 scripts/nav-guard.py --build DIR [--json]
"""
import argparse
import json
import re
import sys
from pathlib import Path

CSS_FILES = ["css/style.css", "theme/bliss-theme.css"]
BACK_NAV = "js/back-nav.js"
# Layers that are intentionally outside the registry (none today; keep the hook
# so an exception has to be written down with a reason).
ALLOW = {
    # toasts/notices stack, not a layer you enter
    "inAppNotifContainer": "notification toast stack",
    # child of notifPanelBackdrop, which is registered
    "notifPanelSheet": "child of the registered notifPanelBackdrop",
}
# pages and tabs are already registered by showPage/goTab in f-nav-chatpage.js
PREFIX_SKIP = ("page-", "tab-")

RULE_RE = re.compile(r"([^{}]+)\{([^{}]*)\}", re.S)
ID_RE = re.compile(r"#([A-Za-z][A-Za-z0-9_-]*)")


def registry_ids(build):
    src = (build / BACK_NAV).read_text(encoding="utf-8", errors="replace")
    start = src.find("_MODAL_REGISTRY")
    if start < 0:
        return set()
    block = src[start:start + 4000]
    return set(re.findall(r'"([A-Za-z][A-Za-z0-9_-]*)"\s*:\s*\{', block))


def fixed_layers(build, known_ids):
    found = {}
    for rel in CSS_FILES:
        p = build / rel
        if not p.is_file():
            continue
        text = p.read_text(encoding="utf-8", errors="replace")
        for sel, body in RULE_RE.findall(text):
            if "position:fixed" not in body.replace(" ", "") and "position: fixed" not in body:
                continue
            flat = body.replace(" ", "")
            if not ("inset:0" in flat or "top:0" in flat or "left:0" in flat):
                continue
            for m in ID_RE.finditer(sel):
                i = m.group(1)
                if i in known_ids:
                    found.setdefault(i, rel)
    return found


def check(build):
    index = build / "index.html"
    known = set(re.findall(r'id="([A-Za-z][A-Za-z0-9_-]*)"', index.read_text(encoding="utf-8", errors="replace")))
    reg = registry_ids(build)
    layers = fixed_layers(build, known)
    missing = sorted(i for i in layers if i not in reg and i not in ALLOW
                     and not i.startswith(PREFIX_SKIP))
    return {
        "registered": sorted(reg),
        "full_screen_layers": sorted(layers),
        "missing": missing,
        "problems": [{"kind": "layer-without-back-registration", "id": i,
                      "css": layers[i], "fix": f'add "{i}" to _MODAL_REGISTRY in {BACK_NAV}'}
                     for i in missing],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", required=True)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    build = Path(a.build).resolve()
    res = check(build)
    res["ok"] = not res["problems"]
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print("nav-guard:", "ok" if res["ok"] else f"{len(res['problems'])} layer(s) without back")
        for p in res["problems"]:
            print(" -", p["id"], "->", p["fix"])
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
