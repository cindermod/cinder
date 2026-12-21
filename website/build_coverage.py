"""Export only the installer ratings that the public Builds page uses."""
import json
from pathlib import Path

PORTS = {
    'win/x64': 'windows-x86_64',
    'osx/arm64': 'macos-arm64',
    'linux/x64': 'linux-x86_64',
}


def export_ratings(output):
    source = Path(__file__).resolve().parents[1] / 'install/compat.json'
    compat = json.loads(source.read_text(encoding='utf-8'))
    ratings = {device: {version: info['status'] for version, info in compat[target]['builds'].items()}
               for device, target in PORTS.items()}
    (output / 'static/compat.json').write_text(json.dumps(ratings, sort_keys=True) + '\n', encoding='utf-8')
