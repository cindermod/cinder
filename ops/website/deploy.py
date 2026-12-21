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
# Restrict generated paths to Next.js static output and public site assets.
def allowed(name):
    return re.fullmatch(
        r'[a-z0-9_-]+\.(?:html|txt)|static/compat\.json|'
        r'static/[a-zA-Z0-9_-]+\.(?:png|svg|txt|css|js)|'
        r'(?:[a-z0-9_-]+/)?__next\.[a-zA-Z0-9_.$-]+\.txt|'
        r'_next/static/(?:[A-Za-z0-9_\[\]-]+/)+[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|svg|woff2)',
        name) is not None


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
        if mode != b'100644' or kind != b'blob' or not allowed(name):
            raise ValueError(f'Unexpected file {name!r}')
        total += int(size)
        if total > 32 * 1024 * 1024:
            raise ValueError('Site exceeds 32 MiB')
        dest = directory / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(git('cat-file', 'blob', oid))
    for name in ('index.html', 'install.html', 'builds.html', 'static/night.css'):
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
        paths = ['', 'install.html', 'static/night.css', 'maps/index.json']
        if (CURRENT / '_next').is_dir():
            paths.extend(['builds', 'admin', 'static/compat.json'])
            for pattern in ('_next/static/css/*.css', '_next/static/chunks/app/builds/*.js'):
                paths.append(str(next(CURRENT.glob(pattern)).relative_to(CURRENT)))
        else:
            paths.append('static/effects.js')
        for path in paths:
            subprocess.run(['curl', '--noproxy', '*', '--resolve', f'{HOST}:443:127.0.0.1',
                            '-kfsS', '--max-time', '6', '-o', probe, f'https://{HOST}/{path}'], check=True)
            if path == 'maps/index.json':
                if not probe.stat().st_size:
                    raise RuntimeError('Empty map index')
                continue
            filename = path + '.html' if path in ('admin', 'builds') else path or 'index.html'
            if not filecmp.cmp(probe, CURRENT / filename, shallow=False):
                raise RuntimeError(f'Unexpected origin response for /{path}')


def main():
    os.environ['GIT_SSH_COMMAND'] = (
        'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 '
        '-o UserKnownHostsFile=/etc/cinder-web-known-hosts -o IdentitiesOnly=yes '
        f'-i {STATE}/github'
    )
    # A depth-one fetch omits ancestry. Mirror only this local tracking ref.
    git('fetch', '--no-tags', '--depth=1', 'git@github.com:cindermod/cinder.git',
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
