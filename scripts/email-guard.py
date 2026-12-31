#!/usr/bin/env python3
"""Email guard: no screen may render another user's email to a normal user.

Rule (Omar, 31 Dec): a normal user sees only their own email. The owner's user
management list keeps showing emails. Firestore documents still contain the
field; this guard is about what reaches the DOM.

For every line that writes an email into the page, the enclosing function must
either (a) be gated on owner/admin, or (b) be writing the viewer's own email.

Usage: python3 scripts/email-guard.py --build DIR [--json]
Exit 0 clean, 1 violations.
"""
import argparse
import json
import re
import sys
from pathlib import Path

SKIP_DIRS = {"release", "node_modules", "scripts", "worker"}
GATE_RE = re.compile(r"isOwner\s*\(|isAdmin\s*\(|_isOwnerUser|role\s*===?\s*[\"'](?:owner|admin)[\"']|is_owner|is_admin", re.I)
SELF_RE = re.compile(r"currentUser\s*\??\.\s*email|S\.pending|myUser|myEmail|profileEmail|loginEmail|verifyEmail|changePasswordCard|currentUserEmail", re.I)
# email reaching the DOM
SINK_RE = re.compile(
    r"(?:textContent|innerHTML|insertAdjacentHTML|value)\s*=\s*[^;\n]*\bemail\b"
    r"|\$\{[^}]*\.email[^}]*\}"
    r"|esc\s*\(\s*[^)]*\.email"
    r"|displayEmail\s*\(",
    re.I,
)
# documented exceptions: path -> reason
ALLOW = {
    # تعريف المساعد نفسه، مش رسم
    "js/app/d-state-roles-email.js": "definition of the displayEmail helper",
    # بطاقة البروفايل بترسم مستند صاحب الحساب نفسه
    "js/app/v-profile-cards-picctx.js": "own profile card (renders the viewer's own document)",
    # شاشة تأكيد البريد بتاعة التسجيل: إيميل صاحب الحساب
    "js/auth-ui.js": "signup verification screen (viewer's own pending email)",
    "js/app/i-authstate.js": "fills the viewer's own profile card",
    # قائمة إدارة المستخدمين: الشاشة نفسها مقفولة على الأونر في openUsersManager
    "js/app/r-owner-admin-panels.js": "owner-only users manager (openUsersManager returns unless isOwner())",
}


DEF_RE = re.compile(r"^\s*(export\s+)?(async\s+)?function\s+[A-Za-z0-9_$]+\s*\(")


def enclosing_function(lines, idx):
    """Walk back from the hit to the nearest function opening and forward to its end."""
    start = 0
    for i in range(idx, -1, -1):
        if re.search(r"\bfunction\b|\=\s*\(?[A-Za-z0-9_,\s]*\)?\s*=>|\=\s*async\s*\(", lines[i]):
            start = i
            break
    depth, end = 0, len(lines) - 1
    for i in range(start, len(lines)):
        depth += lines[i].count("{") - lines[i].count("}")
        if i > start and depth <= 0:
            end = i
            break
    return start, end


def check(build):
    problems = []
    for path in sorted((build / "js").rglob("*.js")):
        rel = path.relative_to(build).as_posix()
        if rel in ALLOW or any(part in SKIP_DIRS for part in Path(rel).parts[:-1]):
            continue
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        for i, line in enumerate(lines):
            if not SINK_RE.search(line) or DEF_RE.search(line):
                continue
            if GATE_RE.search(line) or SELF_RE.search(line):
                continue
            s, e = enclosing_function(lines, i)
            body = "\n".join(lines[s:e + 1])
            if GATE_RE.search(body) or SELF_RE.search(body) or SELF_RE.search(line):
                continue
            problems.append({
                "kind": "email-without-gate",
                "file": rel,
                "line": i + 1,
                "text": line.strip()[:160],
                "fix": "gate this render on isOwner()/isAdmin() or render only the viewer's own email",
            })
    return {"problems": problems, "allow": ALLOW, "ok": not problems}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", required=True)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    res = check(Path(a.build).resolve())
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=2))
    else:
        print("email-guard:", "ok" if res["ok"] else f"{len(res['problems'])} unguarded render(s)")
        for p in res["problems"]:
            print(f" - {p['file']}:{p['line']} {p['text']}")
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
