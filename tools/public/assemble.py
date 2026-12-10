"""Copy the app's front end into the public site folder and wire it to the static data.

  python tools/public/assemble.py <site_dir>

Sample reports come from samples/reports/ (chosen on purpose, checked in) - never from data/analyses.
"""
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE = Path(sys.argv[1] if len(sys.argv) > 1 else "build/site")
(SITE / "static").mkdir(parents=True, exist_ok=True)
(SITE / "data" / "analyses").mkdir(parents=True, exist_ok=True)

for f in (ROOT / "static").iterdir():
    if f.is_file() and f.name != "index.html":
        shutil.copy2(f, SITE / "static" / f.name)
sig = ROOT / "stock_analyser" / "web"
if sig.exists():
    shutil.copytree(sig, SITE / "signals", dirs_exist_ok=True)

html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
html = html.replace('"/static/', '"static/')
html = re.sub(r'(<script src="static/app\.js[^"]*"></script>)', r'<script src="static/public.js"></script>\n  \1', html, count=1)
assert "static/public.js" in html, "could not insert public.js"
(SITE / "index.html").write_text(html, encoding="utf-8")
(SITE / ".nojekyll").write_text("", encoding="utf-8")

idx = []
for p in sorted((ROOT / "samples" / "reports").glob("*.json")):
    d = json.loads(p.read_text(encoding="utf-8"))
    shutil.copy2(p, SITE / "data" / "analyses" / f"{d['id']}.json")
    idx.append({"id": d["id"], "name": d["company"]["name"], "ticker": d["company"]["ticker"],
                "period": (d.get("report") or {}).get("period_label") or (d["quarters"][-1]["label"] if d.get("quarters") else ""),
                "grade": (d.get("rating") or {}).get("grade"), "created": d["created"]})
idx.sort(key=lambda x: x["created"], reverse=True)
(SITE / "data" / "analyses" / "index.json").write_text(json.dumps(idx), encoding="utf-8")
print(f"site assembled in {SITE} with {len(idx)} sample reports")
