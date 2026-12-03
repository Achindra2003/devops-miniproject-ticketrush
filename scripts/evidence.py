"""
Evidence for the TicketRush report: real command output and real screenshots, never typed by hand.
(Renderer reused from DevOps Lab 8's capture-evidence.py.)

  python scripts/evidence.py cmd    NN slug "Title" "command 1" ["command 2" ...]   run commands, save docs/evidence/NN-slug.txt, render PNG
  python scripts/evidence.py render NN slug "Title"                                  render an existing docs/evidence/NN-slug.txt
  python scripts/evidence.py web    NN slug URL [width height budget_ms]             headless-Edge screenshot of a live page
"""
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOTS = os.path.join(ROOT, "docs", "screenshots")
EVID = os.path.join(ROOT, "docs", "evidence")
os.makedirs(SHOTS, exist_ok=True)
os.makedirs(EVID, exist_ok=True)

BG, BAR, BORDER = (13, 17, 23), (22, 27, 34), (48, 54, 61)
WHITE, MUTED, GREEN, CYAN, RED, YELLOW = (230, 237, 243), (139, 148, 158), (63, 185, 80), (88, 166, 255), (248, 81, 73), (210, 153, 34)
MAX_COLS = 150

try:
    FONT = ImageFont.truetype("consola.ttf", 15)
    FONT_B = ImageFont.truetype("consolab.ttf", 15)
    FONT_T = ImageFont.truetype("segoeui.ttf", 13)
except OSError:
    FONT = FONT_B = FONT_T = ImageFont.load_default()


def colour(line):
    s = line.lstrip()
    if line.startswith("PS "):
        return CYAN, True
    if line.startswith("RESULT:"):
        a, b = line.split()[1].split("/")
        return (GREEN if a == b else RED), True
    if s.startswith(("PASS ", "ok ", "smoke OK", "SUCCESS", "Summary:", "Finished: SUCCESS", "Total: 0", "Grafana annotation")) or s == "# fail 0":
        return GREEN, False
    if s.startswith(("FAIL ", "FAILED")) or ("error" in line.lower() and "0 errors" not in line.lower() and "error ratio" not in line.lower()
                                             and "error budget" not in line.lower() and "errorrate" not in line.lower() and "errors:" not in line.lower()):
        return RED, False
    if "firing" in line or "suppressed" in line or "STALE" in line:
        return YELLOW, False
    if line.startswith("---") or line.startswith("    "):
        return MUTED, False
    return WHITE, False


def render(filename, title, lines):
    wrapped = []
    for ln in lines:
        ln = ln.expandtabs(4).rstrip().replace("✔", "ok").replace("ℹ", "#").replace("▶", ">").replace("…", "...")  # glyphs Consolas lacks
        wrapped.extend([ln[i:i + MAX_COLS] for i in range(0, max(len(ln), 1), MAX_COLS)])
    lh, pad, header = 20, 20, 36
    char_w = FONT.getlength("M")
    width = max(int(min(max(len(l) for l in wrapped), MAX_COLS) * char_w + pad * 2 + 10), 900)
    im = Image.new("RGB", (width, header + pad * 2 + lh * len(wrapped)), BG)
    d = ImageDraw.Draw(im)
    d.rectangle([(0, 0), (width, header)], fill=BAR)
    d.line([(0, header), (width, header)], fill=BORDER)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse([(16 + i * 20, 12), (28 + i * 20, 24)], fill=c)
    d.text((90, 10), title, fill=MUTED, font=FONT_T)
    y = header + pad
    for ln in wrapped:
        col, bold = colour(ln)
        d.text((pad, y), ln, fill=col, font=FONT_B if bold else FONT)
        y += lh
    im.save(os.path.join(SHOTS, filename))
    print(f"  rendered {filename}")


def run(cmd, timeout=2400):
    p = subprocess.run(cmd, shell=True, cwd=ROOT, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="replace")
    out = (p.stdout + p.stderr).replace("\r", "").rstrip("\n")
    return out.split("\n") if out else ["(no output)"]


ONLY = set()


def capture(num, slug, title, commands, trim=None):
    if ONLY and num not in ONLY:
        return
    print(f"[{num}] {title}")
    lines = []
    for c in commands:
        lines.append(f"PS {os.path.basename(ROOT)}> {c}")
        lines.extend(run(c))
        lines.append("")
    if trim:
        lines = trim(lines)
    name = f"{num}-{slug}"
    with open(os.path.join(EVID, name + ".txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    render(name + ".png", title, lines)


def long_run(num, slug, title, command):
    """Re-render a long suite from its saved raw output; re-run it only when asked for by number."""
    path = os.path.join(EVID, f"{num}-{slug}.txt")
    if num in ONLY or (not ONLY and not os.path.exists(path)):
        capture(num, slug, title, [command])
    elif not ONLY or num in ONLY:
        print(f"[{num}] {title} (re-rendered from {os.path.basename(path)})")
        lines = open(path, encoding="utf-8").read().rstrip("\n").split("\n")
        if not lines[0].startswith("PS "):
            lines = [f"PS {os.path.basename(ROOT)}> {command}"] + lines
        render(f"{num}-{slug}.png", title, lines)


EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
KUBECONFIG = os.path.join(os.environ.get("TEMP", "."), "ticketrush-kubeconfig")
with open(KUBECONFIG, "w", encoding="utf-8") as f:
    f.write(subprocess.run("kind get kubeconfig --name ticketrush", shell=True, capture_output=True, text=True, check=True).stdout)
os.environ["KUBECONFIG"] = KUBECONFIG


def web(num, slug, url, width=1400, height=900, budget=20000):
    # Pages with <meta refresh> need a budget below the refresh interval, or headless Edge never finishes.
    shot = os.path.join(SHOTS, f"{num}-{slug}.png")
    subprocess.run([EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars", f"--virtual-time-budget={budget}",
                    f"--window-size={width},{height}", f"--screenshot={shot}", url], timeout=240,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(f"  rendered {num}-{slug}.png")


if __name__ == "__main__":
    mode, num, slug, *rest = sys.argv[1:]
    if mode == "cmd":
        capture(num, slug, rest[0], rest[1:])
    elif mode == "render":
        lines = open(os.path.join(EVID, f"{num}-{slug}.txt"), encoding="utf-8").read().rstrip("\n").split("\n")
        render(f"{num}-{slug}.png", rest[0], lines)
    elif mode == "web":
        web(num, slug, rest[0], *[int(x) for x in rest[1:4]])
    else:
        sys.exit(__doc__)
