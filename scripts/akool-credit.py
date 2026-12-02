#!/usr/bin/env python3
"""Check AKOOL credit balance via akool-cli in a clean environment.

The project .env sets AKOOL_CLIENT_ID / AKOOL_API_KEY which confuses the CLI
(it reads different names), so run it with a clean env per docs/tutorials/akool-image-cli.md.
Never prints secrets. Usage: python3 scripts/akool-credit.py
"""
import os
import subprocess
import sys


def main():
    env = {"HOME": os.path.expanduser("~"), "PATH": os.environ.get("PATH", "")}
    try:
        out = subprocess.run(
            ["akool-cli", "credit"], env=env, capture_output=True, text=True, timeout=60
        )
    except FileNotFoundError:
        print("akool-cli not found in PATH", file=sys.stderr)
        sys.exit(1)
    sys.stdout.write(out.stdout)
    sys.stderr.write(out.stderr)
    sys.exit(out.returncode)


if __name__ == "__main__":
    main()