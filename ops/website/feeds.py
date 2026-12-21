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


def fetch(target):
    platform, arch, channel = target
    url = f'{FEED}?platform={platform}&arch={arch}&channel={channel}'
    request = Request(url, headers={'User-Agent': 'cinder-manifest-poller', 'Accept': 'application/json'})
    with urlopen(request, timeout=10) as response:
        return version(json.loads(response.read(2 ** 20))['full']['host_version'])


def refresh(previous, read=fetch):
    now = datetime.now(timezone.utc).isoformat(timespec='seconds')

    def check(target):
        key = '/'.join(target)
        try:
            return key, dict(build=read(target), checked=now)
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
