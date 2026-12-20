"""Build a self-contained Cloudflare module Worker using Python 3."""
import json
from pathlib import Path

root = Path(__file__).resolve().parent
src = root / "src"
dist = root / "dist"
dist.mkdir(exist_ok=True)

def read(name):
    return (src / name).read_text(encoding="utf-8")

worker = read("worker.mjs")
worker += read("install.mjs").replace("ICON_MAP", read("assets.json"))
worker += read("automation.mjs")
worker += "\nfunction renderUI(nonce){return " + json.dumps(read("dashboard.html"))
worker += '.replace("NONCE",nonce)}\n'
(dist / "worker.mjs").write_text(worker, encoding="utf-8")
