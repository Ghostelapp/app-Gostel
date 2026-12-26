"""Read-only validation against an operator-pinned artifact release manifest."""
import hashlib
import json
from pathlib import Path
import re
import sys


def verify(root, manifest):
    base = Path(root).resolve(strict=True)
    document = json.loads(Path(manifest).read_text())
    if not base.is_dir() or not re.fullmatch(r"[0-9a-f]{40}", document.get("revision", "")):
        raise ValueError("Invalid release identity")
    files = document.get("files")
    if not isinstance(files, dict) or not files:
        raise ValueError("Release manifest must pin source files")
    pinned_modules = {name for name in files if Path(name).suffix == ".py" and Path(name).parent == Path(".")}
    if {path.name for path in base.glob("*.py")} != pinned_modules:
        raise ValueError("Release source module inventory changed")
    for name, digest in files.items():
        relative = Path(name)
        path = (base / relative).resolve(strict=True)
        if relative.is_absolute() or not path.is_relative_to(base) or not path.is_file():
            raise ValueError("Artifact path outside release root")
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("Invalid artifact digest")
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("Deployed artifact drift")
    return document["revision"]


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            raise ValueError("Expected release root and manifest")
        revision = verify(sys.argv[1], sys.argv[2])
    except Exception:
        raise SystemExit("Release manifest unavailable, invalid or mismatched; no changes made")
    print("Verified release " + revision)
