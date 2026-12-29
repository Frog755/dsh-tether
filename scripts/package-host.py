#!/usr/bin/env python3
"""Build the complete, dependency-free DSH Tether host download from tracked files."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'host-plugin/package.json').read_text())['version']
output = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root / '.review/output' / ('v' + version)
output.mkdir(parents=True, exist_ok=True)
name = 'tether-v' + version + '-host-plugin'
archive = output / (name + '.zip')
tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=root).decode().split('\0')
files = [p for p in tracked if p and (p.startswith('host-plugin/') or p in {
    'README.md', 'LICENSE', 'scripts/setup-host-bridge.sh',
})]
with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED) as package:
    for file in files:
        source = root / file
        if source.is_symlink() or any(part in {'.git', 'node_modules', '.env', '.review'} for part in source.parts):
            raise ValueError('Unexpected package path: ' + file)
        package.write(source, name + '/' + file)
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix('.zip.sha256').write_text(digest + '  ' + archive.name + '\n')
print(str(archive))
print(str(len(files)) + ' files; SHA-256 ' + digest)
