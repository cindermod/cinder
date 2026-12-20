"""Render a dated mappipeline status snapshot without network access."""
from datetime import date
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
CHANNELS = {'stable': 'Stable', 'ptb': 'PTB', 'canary': 'Canary'}
# Label, processor, port state, install/compat.json target (if implemented).
PORTS = {
    ('win', 'x64'): ('Windows', 'x64', 'Primary platform', 'windows-x86_64'),
    ('win', 'arm64'): ('Windows', 'Arm64', 'In progress', None),
    ('osx', 'arm64'): ('macOS', 'Apple silicon · Arm64', 'Partial support', 'macos-arm64'),
    ('osx', 'x64'): ('macOS', 'Intel · x64', 'Not supported yet', None),
    ('linux', 'x64'): ('Linux', 'x86-64', 'Partial support', 'linux-x86_64'),
    ('linux', 'arm64'): ('Linux', 'Arm64', 'Not supported yet', None),
}
STATES = {
    'signed': ('✓', 'Signed map', 'The map signature verified. Feature support depends on the build.'),
    'unsigned': ('◷', 'Awaiting signature', 'A map exists. Cinder cannot use it until signed and verified.'),
    'scan': ('↻', 'No map · local scan', 'No map in this snapshot. The launcher can scan a compatible build locally.'),
    'progress': ('◐', 'In progress', 'The port is under development. No installer is available.'),
    'planned': ('×', 'Not supported yet', 'No Cinder build for this architecture.'),
    'absent': ('−', 'No build listed', 'Discord returned no usable build information for this target.'),
    'unknown': ('?', 'Check failed', 'The feed or map could not be verified.'),
}


def matrix(rows):
    grouped = {}
    for row in rows:
        key = (row['channel'], row['platform'], row['arch'])
        if key in grouped or key[0] not in CHANNELS or key[1:] not in PORTS:
            raise ValueError(f'Unexpected or duplicate target {key}')
        if 'error' not in row:
            if not re.fullmatch(r'[0-9]+(?:\.[0-9]+)*', row.get('build', '')):
                raise ValueError(f'Invalid version for {key}')
            if row.get('map') not in ('signed', 'unsigned', 'missing', 'invalid-signature', 'invalid-map', 'unreadable'):
                raise ValueError(f'Unknown map state for {key}')
        elif 'map' in row or 'build' in row:
            raise ValueError(f'Conflicting data for {key}')
        grouped[key] = row
    if len(grouped) != len(PORTS) * len(CHANNELS):
        raise ValueError('Expected every channel, platform and architecture')
    return grouped


def state(row):
    target = row['platform'], row['arch']
    if 'error' in row:
        if target == ('linux', 'arm64') and row['error'] == 'HTTP 500':
            return 'absent'
        return 'unknown'
    if target == ('win', 'arm64'):
        return 'progress'
    if not PORTS[target][3]:
        return 'planned'
    return {'signed': 'signed', 'unsigned': 'unsigned', 'missing': 'scan'}.get(row['map'], 'unknown')


def badge(key):
    symbol, label, _ = STATES[key]
    return f'<span class="badge {key}"><i aria-hidden="true">{symbol}</i>{label}</span>'


def render():
    data = HERE / 'data'
    stamp = date.fromisoformat((data / 'as-of.txt').read_text().strip())
    rows = matrix(json.loads((data / 'builds.json').read_text(encoding='utf-8')))
    compat = json.loads((HERE.parent / 'install/compat.json').read_text(encoding='utf-8'))
    output = []
    used = set()
    for (platform, arch), (os, chip, port, target) in PORTS.items():
        cells = []
        for channel, label in CHANNELS.items():
            row = rows[channel, platform, arch]
            key = state(row)
            used.add(key)
            build = row.get('build')
            text = build or ('HTTP 500' if key == 'absent' else 'Unavailable')
            info = compat.get(target, {}).get('builds', {}).get(build, {})
            if target and build:
                result = {'partial': 'Partial', 'ok': 'Supported'}.get(info.get('status'), 'Unlisted')
                rating = f'<small>Compatibility · {result}</small>'
            else:
                rating = ''
            cells.append(f'<td><span class="channel">{label}</span><div><code>{text}</code>'
                         f'{badge(key)}{rating}</div></td>')
        output.append(f'<tr><th scope="row">{os}<span>{chip}</span><small>{port}</small></th>'
                      + ''.join(cells) + '</tr>')
    legend = ''.join(f'<li>{badge(k)}<span>{desc}</span></li>'
                     for k, (_, _, desc) in STATES.items() if k in used)
    feed_note = ('<p>A Linux Arm64 feed returned HTTP 500. The feed did not list a build. '
                 'This response alone cannot establish whether Discord ships one.</p>'
                 if 'absent' in used else '')
    return {'snapshot': stamp.strftime('%d %B %Y'), 'matrix': '\n'.join(output),
            'legend': legend, 'feed_note': feed_note}
