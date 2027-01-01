#!/usr/bin/env python3
"""One publish entry point: regenerate the direct entry + service worker from the
approved release, then refuse to continue unless the guard passes.

Run this as the LAST step of a publish, after release-channel.json and the
manifest for the new generation are written and before the commit.
"""
import subprocess, sys
from pathlib import Path
here = Path(__file__).resolve().parent
for step in ('build-direct.py', 'check-direct-release.py'):
    print('-- %s' % step, flush=True)
    subprocess.run([sys.executable, str(here / step)], check=True)
