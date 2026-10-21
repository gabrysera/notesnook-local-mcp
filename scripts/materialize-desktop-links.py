#!/usr/bin/python3
"""Make the generated desktop package installable by hosts that omit symlinks."""
import json
import shutil
import sys
from pathlib import Path
root = Path(sys.argv[1]).resolve()
assert json.loads((root / 'plugin.json').read_text())['name'] == 'notesnook-desktop-local'
count = 0
while True:
    links = [p for p in root.rglob('*') if p.is_symlink()]
    if not links:
        break
    for link in links:
        if not link.is_symlink():
            continue
        source = link.resolve(strict=True)
        if not source.is_relative_to(root):
            raise RuntimeError('External package link refused')
        temporary = link.with_name(link.name + '.materialized')
        if temporary.exists():
            raise RuntimeError('Unexpected staging file')
        if source.is_dir():
            shutil.copytree(source, temporary, symlinks=False)
        else:
            shutil.copy2(source, temporary)
        link.unlink()
        temporary.rename(link)
        count += 1
print(json.dumps({'materializedInternalLinks': count, 'externalLinks': 0}))
