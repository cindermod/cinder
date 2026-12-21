#!/usr/bin/python3
"""Pull static output as cinder-web. Never execute files from the repository."""
import filecmp
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path('/srv/cinder/website')
RELEASES = ROOT / 'releases'
CURRENT = ROOT / 'current'
STATE = Path('/var/lib/cinder-web')
HOST = 'cinder.inimi.dev'
os.environ['GIT_SSH_COMMAND'] = (
    'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 '
    '-o UserKnownHostsFile=/etc/cinder-web-known-hosts -o IdentitiesOnly=yes '
    f'-i {STATE}/github'
)


def git(*args):
    return subprocess.check_output(['git', '--git-dir', STATE / 'repo.git', *args])


def unpack(commit, directory):
    total = 0
    for entry in git('ls-tree', '-rlz', commit).split(b'\0'):
        if not entry:
            continue
        metadata, raw = entry.split(b'\t', 1)
        mode, kind, oid, size = metadata.split()
        name = raw.decode('ascii')
        if (mode != b'100644' or kind != b'blob'
                or not re.fullmatch(r'[a-z0-9-]+\.html|static/[a-zA-Z0-9_-]+\.(?:png|svg|txt|css|js)', name)):
            raise ValueError(f'Unexpected file {name!r}')
        total += int(size)
        if total > 32 * 1024 * 1024:
            raise ValueError('Site exceeds 32 MiB')
        dest = directory / name
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(git('cat-file', 'blob', oid))
    for name in ('index.html', 'install.html', 'static/night.css', 'static/effects.js'):
        if not (directory / name).stat().st_size:
            raise ValueError(f'Empty file {name}')


def activate(target):
    link = ROOT / 'next'
    link.unlink(missing_ok=True)
    link.symlink_to(target)
    link.replace(CURRENT)


def check():
    # The origin certificate is for the CDN. Pin the connection to loopback.
    with tempfile.TemporaryDirectory() as temp:
        probe = Path(temp) / 'response'
        for path in ('', 'install.html', 'static/night.css', 'static/effects.js', 'maps/index.json'):
            subprocess.run(['curl', '--noproxy', '*', '--resolve', f'{HOST}:443:127.0.0.1',
                            '-kfsS', '--max-time', '6', '-o', probe, f'https://{HOST}/{path}'], check=True)
            if path == 'maps/index.json':
                if not probe.stat().st_size:
                    raise RuntimeError('Empty map index')
            elif not filecmp.cmp(probe, CURRENT / (path or 'index.html'), shallow=False):
                raise RuntimeError(f'Unexpected origin response for /{path}')


def main():
    # A depth-one fetch omits ancestry. Mirror only this local tracking ref.
    git('fetch', '--no-tags', '--depth=1', 'git@github.com:InimicalPart/cinder.git',
        '+refs/heads/site-dist:refs/remotes/origin/site-dist')
    commit = git('rev-parse', 'refs/remotes/origin/site-dist').decode().strip()
    target = RELEASES / commit
    previous = CURRENT.resolve() if CURRENT.is_symlink() else None
    if previous == target and target.is_dir():
        return
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=RELEASES) as tmp:
            directory = Path(tmp) / 'site'
            directory.mkdir()
            unpack(commit, directory)
            directory.rename(target)
    activate(target)
    try:
        check()
    except Exception:
        if previous:
            activate(previous)
        else:
            CURRENT.unlink()
        raise
    print(f'Activated {commit}')
    for path in RELEASES.iterdir():
        if path not in (previous, target) and re.fullmatch(r'[0-9a-f]{40}', path.name):
            shutil.rmtree(path)


if __name__ == '__main__':
    main()
