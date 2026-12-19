#!/usr/bin/env python3
"""릴리스의 latest.json(자동 업데이트 매니페스트)을 만든다.

python3 tools/make_manifest.py dist/Haru/Haru.exe 0.3.0 owner/repo > dist/latest.json
안내 글은 CHANGELOG.md의 그 버전 부분에서 가져온다.
"""

import datetime
import hashlib
import json
import pathlib
import re
import sys


def notes_for(version: str) -> str:
    path = pathlib.Path(__file__).resolve().parent.parent / "CHANGELOG.md"
    if not path.exists():
        return ""
    text = path.read_text(encoding="utf-8")
    m = re.search(rf"^## \[?{re.escape(version)}\]?[^\n]*\n(.*?)(?=^## |\Z)", text, re.S | re.M)
    return m.group(1).strip() if m else ""


def main() -> None:
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    exe, version, repo = sys.argv[1:]
    data = pathlib.Path(exe).read_bytes()
    manifest = {
        "version": version,
        "notes": notes_for(version),
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": {
            "windows-x86_64": {
                "url": f"https://github.com/{repo}/releases/download/v{version}/Haru.exe",
                "sha256": hashlib.sha256(data).hexdigest(),
                "size": len(data),
            }
        },
    }
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
