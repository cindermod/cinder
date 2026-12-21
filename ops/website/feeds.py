"""Refresh public Discord desktop versions. Never download releases or patch files."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from itertools import product
import json
from pathlib import Path
import re
from urllib.request import Request, urlopen

FEED = 'https://updates.discord.com/distributions/phoenix/manifests/latest'
TARGETS = list(product(('win', 'osx', 'linux'), ('arm64', 'x64'), ('stable', 'ptb', 'canary')))
OUTPUT = Path('/srv/cinder/feeds/builds.json')


def version(value):
    if isinstance(value, list) and all(type(n) is int for n in value):
        value = '.'.join(map(str, value))
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,10}(?:\.[0-9]{1,10}){0,4}', value):
        raise ValueError('Bad host version')
    return value


def manifest(data):
    build = version(data['full']['host_version'])
    earlier = []
    deltas = data.get('deltas')
    for delta in deltas if isinstance(deltas, list) else []:
        try:
            candidate = version(delta['host_version'])
        except (ValueError, KeyError, TypeError):
            continue
        if candidate != build and candidate not in earlier:
            earlier.append(candidate)
    return build, earlier


def observed(previous, build, earlier):
    # Keep one record per version, even if Discord rolls a channel back.
    records = {row['build']: row for row in previous.get('history', [])}
    last = previous.get('build')
    if last:
        records[last] = dict(build=last, checked=previous['checked'])
    records.pop(build, None)
    if last and last != build:
        records = {last: records[last], **records}
    for candidate in earlier:
        records.setdefault(candidate, dict(build=candidate))
    return list(records.values())[:100]


def fetch(target):
    platform, arch, channel = target
    url = f'{FEED}?platform={platform}&arch={arch}&channel={channel}'
    request = Request(url, headers={'User-Agent': 'cinder-manifest-poller', 'Accept': 'application/json'})
    with urlopen(request, timeout=10) as response:
        return manifest(json.loads(response.read(2 ** 20)))


def refresh(previous, read=fetch):
    now = datetime.now(timezone.utc).isoformat(timespec='seconds')

    def check(target):
        key = '/'.join(target)
        try:
            build, earlier = read(target)
            history = observed(previous.get(key, {}), build, earlier)
            return key, dict(build=build, checked=now, history=history)
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(key, type(error).__name__, getattr(error, 'code', ''))
            return key, dict(previous.get(key, {}), unavailable=True)

    with ThreadPoolExecutor(max_workers=3) as pool:
        return dict(checked=now, targets=dict(pool.map(check, TARGETS)))


def main():
    old = json.loads(OUTPUT.read_text())['targets'] if OUTPUT.exists() else {}
    report = refresh(old)
    if all(row.get('unavailable') for row in report['targets'].values()):
        raise RuntimeError('No Discord feeds responded')
    tmp = OUTPUT.with_suffix('.tmp')
    tmp.write_text(json.dumps(report, indent=2) + '\n')
    tmp.replace(OUTPUT)


if __name__ == '__main__':
    main()
