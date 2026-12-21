"""Print a compact text outline of an .excalidraw file: frames (by name), the
boxes and text in each (top to bottom), Markdown cards' source, and what each
arrow connects. Embedded images are listed, not printed; --images DIR saves them.

    python -I tools/outline.py ../excalidraw-docs/icestation/demo-flow.excalidraw
    python -I tools/outline.py FILE --frame Prologue --images out/
"""
import argparse, base64, json, os

ap = argparse.ArgumentParser()
ap.add_argument("file")
ap.add_argument("--frame", help="only this frame (by name)")
ap.add_argument("--images", help="save embedded images into this folder")
a = ap.parse_args()

d = json.load(open(a.file, encoding="utf8"))
els = [e for e in d["elements"] if not e.get("isDeleted")]
by = {e["id"]: e for e in els}

def label(e):
    if e is None:
        return "?"
    if e["type"] == "frame":
        return e.get("name") or "frame"
    if e["type"] == "text":
        return e.get("text", "")
    md = (e.get("customData") or {}).get("markdown")
    if md:
        return md
    for b in e.get("boundElements") or []:
        if b["type"] == "text" and b["id"] in by:
            return by[b["id"]]["text"]
    if e["type"] == "image":
        return f"[image {e.get('fileId','')[:8]}]"
    return ""

frames = [e for e in els if e["type"] == "frame"]
frames.sort(key=lambda f: (f["x"], f["y"]))
groups = {f["id"]: [] for f in frames}
loose = []
for e in els:
    if e["type"] in ("frame", "arrow", "line") or (e["type"] == "text" and e.get("containerId")):
        continue
    if not label(e).strip():
        continue
    (groups[e["frameId"]] if e.get("frameId") in groups else loose).append(e)

def show(title, items):
    print(f"## {title}")
    for e in sorted(items, key=lambda e: (round(e["y"] / 40), e["x"])):
        text = label(e).strip().replace("\n", "\n    ")
        print(f"- ({e['type']}) {text}")
    print()

for f in frames:
    if a.frame and (f.get("name") or "") != a.frame:
        continue
    show(f.get("name") or "frame", groups[f["id"]])
if loose and not a.frame:
    show("(outside frames)", loose)

if not a.frame:
    print("## Arrows")
    def ends(e, key):
        i = (e.get(key) or {}).get("elementId")
        t = by.get(i)
        if t is None:
            return "(free)"
        name = label(t).strip().split("\n")[0][:60]
        return name or f"<{t['type']} in {label(by.get(t.get('frameId'))) if t.get('frameId') else '-'}>"
    for e in els:
        if e["type"] in ("arrow", "line"):
            lab = next((by[b["id"]]["text"] for b in e.get("boundElements") or [] if b["type"] == "text" and b["id"] in by), "")
            print(f"- {ends(e,'startBinding')} --> {ends(e,'endBinding')}" + (f"  [{lab}]" if lab else ""))

if a.images:
    os.makedirs(a.images, exist_ok=True)
    for k, v in (d.get("files") or {}).items():
        ext = v["mimeType"].split("/")[-1]
        p = os.path.join(a.images, f"{k[:8]}.{ext}")
        open(p, "wb").write(base64.b64decode(v["dataURL"].split(",", 1)[1]))
        print(f"saved {p}")
