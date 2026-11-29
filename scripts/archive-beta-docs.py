"""Move non-runtime design/history documents beside, not into, the beta release."""
from pathlib import Path
import os, shutil
ROOT=Path(__file__).resolve().parents[1]
archive=ROOT/"doc/archive"
runtime={ROOT/"Universe/shared/governance"/name for name in ["jutl-v2.txt","juep-v2.txt","operations-v2.txt"]}
skip={".git",".wrangler","node_modules","dist","doc","JoeTrade-Beta-1","coverage"}
moved=[]
for directory,dirs,files in os.walk(ROOT):
    dirs[:]=[d for d in dirs if d not in skip]
    for name in files:
        file=Path(directory)/name
        if file in runtime: continue
        if file.suffix.lower() not in {".md",".txt"} and "docs" not in file.relative_to(ROOT).parts:continue
        destination=archive/file.relative_to(ROOT)
        if destination.exists():raise RuntimeError(f"Archive already contains {destination}")
        destination.parent.mkdir(parents=True,exist_ok=True)
        shutil.move(str(file),str(destination));moved.append(str(file.relative_to(ROOT)))
print(f"Archived {len(moved)} non-runtime documents under {archive}; runtime rule text is retained in Universe/shared/governance.")
