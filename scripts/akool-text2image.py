#!/usr/bin/env python3
"""Generate a character base portrait (text-to-image) via the AKOOL direct API.

Cheapest path: wavespeed-ai/flux-krea-dev-lora, 1080p, 1 image = 3 credits.
Reads the default prompt + negative prompt from content/characters/<slug>/<slug>.prompt.md,
saves content/characters/<slug>/assets/<slug>__default.png, and prints the public
CloudFront URL (usable as the i2i source for expression variants).

Usage:
  python3 scripts/akool-text2image.py <slug> [--scale 3:4] [--resolution 1080p] [--force] [--dry-run]

Never prints AKOOL_API_KEY. Existing __default.png is skipped unless --force.
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://openapi.akool.com/api/open"


def load_env():
    path = os.path.join(ROOT, ".env")
    if os.path.exists(path):
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())


def parse_args(argv):
    opts = {"scale": "3:4", "resolution": "1080p", "force": False, "dry": False}
    pos = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--scale":
            opts["scale"] = argv[i + 1]; i += 2
        elif a == "--resolution":
            opts["resolution"] = argv[i + 1]; i += 2
        elif a == "--force":
            opts["force"] = True; i += 1
        elif a == "--dry-run":
            opts["dry"] = True; i += 1
        else:
            pos.append(a); i += 1
    return pos, opts


def read_prompt(slug):
    pf = os.path.join(ROOT, "content", "characters", slug, f"{slug}.prompt.md")
    if not os.path.exists(pf):
        sys.exit(f"missing {pf}")
    text = open(pf).read()
    # The canonical prompt is the text under "## Prompt" up to the next "##" heading.
    m = re.search(r"^## Prompt\s*\n+(.*?)(?=^## |\Z)", text, re.M | re.S)
    if not m:
        sys.exit(f"no '## Prompt' section in {pf}")
    prompt = " ".join(line.strip() for line in m.group(1).strip().splitlines() if line.strip())
    if not prompt:
        sys.exit(f"empty '## Prompt' section in {pf}")
    neg = ""
    n = re.search(r"^## Negative Prompt\s*\n+(.*?)(?=^## |\Z)", text, re.M | re.S)
    if n:
        neg_raw = " ".join(line.strip() for line in n.group(1).strip().splitlines() if line.strip())
        neg = re.sub(r"^--no\s*", "", neg_raw)
    return prompt, neg


def api_post(path, body, key):
    req = urllib.request.Request(
        API + path,
        data=json.dumps(body).encode(),
        headers={"x-api-key": key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {"error": f"HTTP {e.code}", "body": raw[:300]}


def api_get(path, key):
    req = urllib.request.Request(API + path, headers={"x-api-key": key})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)


def download(url, dest):
    with urllib.request.urlopen(url, timeout=120) as resp:
        data = resp.read()
    tmp = dest + ".jpg"
    with open(tmp, "wb") as fh:
        fh.write(data)
    try:
        from PIL import Image
        Image.open(tmp).save(dest)
    except ImportError:
        import subprocess
        try:
            subprocess.run(["convert", tmp, dest], check=True)
        except (FileNotFoundError, subprocess.CalledProcessError) as err:
            sys.exit(f"saved {tmp} (URL: {url}), but PNG conversion failed — install Pillow or ImageMagick: {err}")
    os.remove(tmp)


def main():
    pos, opts = parse_args(sys.argv[1:])
    if not pos:
        sys.exit("usage: akool-text2image.py <slug> [--scale 3:4] [--resolution 1080p] [--force] [--dry-run]")
    slug = pos[0]
    if not re.fullmatch(r"[a-z0-9_]+", slug):
        sys.exit(f"invalid slug {slug!r}: must match ^[a-z0-9_]+$")
    load_env()
    key = os.environ.get("AKOOL_API_KEY")
    if not key:
        sys.exit("AKOOL_API_KEY not set in .env")

    out_dir = os.path.join(ROOT, "content", "characters", slug, "assets")
    out = os.path.join(out_dir, f"{slug}__default.png")
    if os.path.exists(out) and not opts["force"]:
        print(f"exists, skipping: {out}")
        return

    prompt, neg = read_prompt(slug)
    body = {
        "prompt": prompt,
        "scale": opts["scale"],
        "resolution": opts["resolution"],
        "model_name": "wavespeed-ai/flux-krea-dev-lora",
        "batch_quantity": 1,
    }
    if neg:
        body["negative_prompt"] = neg

    if opts["dry"]:
        print("[dry-run] prompt:", prompt[:120], "...")
        print("[dry-run] negative:", neg[:80], "...")
        print("[dry-run] scale:", opts["scale"], "resolution:", opts["resolution"])
        return

    if opts["force"] and os.path.exists(out):
        import shutil
        backup = f"/tmp/akool-backups/{os.path.basename(out)}.{int(time.time())}"
        os.makedirs(os.path.dirname(backup), exist_ok=True)
        shutil.copy(out, backup)
        print(f"backed up old default to {backup}")

    resp = api_post("/v4/content/image/createBySourcePrompt", body, key)
    data = resp.get("data") or {}
    jid = data.get("_id") if isinstance(data, dict) else None
    if not jid:
        sys.exit(f"rejected: {json.dumps(resp)[:300]}")
    print(f"job {jid} (reported credits: {data.get('deduction_credit')})")

    image_url = None
    for _ in range(60):
        time.sleep(5)
        try:
            info = api_get(f"/v3/content/image/infobymodelid?image_model_id={jid}", key)
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError) as err:
            print(f"transient poll error for job {jid}: {err}", file=sys.stderr)
            continue
        d = info.get("data") or {}
        status = d.get("image_status")
        if status == 3:
            image_url = d.get("image")
            break
        if status == 4:
            sys.exit(f"generation failed (job {jid})")
    if not image_url:
        sys.exit(f"no image url for job {jid}")

    os.makedirs(out_dir, exist_ok=True)
    download(image_url, out)
    print(f"saved {out}")
    print(f"SOURCE_URL={image_url}")


if __name__ == "__main__":
    main()