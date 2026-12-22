"""Publish only changed static files. Run from the repository root after the Next.js export."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

DIST = Path('website/out')
BRANCH = 'site-dist'
MARKER = 'static/build.txt'


# Restrict generated paths to Next.js static output and public site assets. The web server checks
# the same list when it fetches the branch, so a new kind of file has to be allowed there first.
def allowed(name):
    return re.fullmatch(
        r'[a-z0-9_-]+\.(?:html|txt)|static/compat\.json|'
        r'static/[a-zA-Z0-9_-]+\.(?:png|svg|txt|css|js)|'
        r'(?:[a-z0-9_-]+/)?__next\.[a-zA-Z0-9_.$-]+\.txt|'
        r'_next/static/(?:[A-Za-z0-9_\[\]-]+/)+[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|svg|woff2)',
        name) is not None


def api(route, payload=None):
    cmd = ['gh', 'api', route]
    if payload is not None:
        cmd.extend(['--input', '-'])
    return json.loads(subprocess.check_output(cmd, input=json.dumps(payload).encode() if payload else None))


def files():
    output = {}
    for path in sorted(DIST.rglob('*')):
        name = path.relative_to(DIST).as_posix()
        if path.is_symlink():
            raise ValueError(f'Unexpected symlink {name}')
        if path.is_dir() or name == MARKER:
            continue
        if not allowed(name):
            raise ValueError(f'Unexpected output {name}')
        output[name] = path.read_bytes()
    for name in ('index.html', 'install.html', 'builds.html', 'admin.html', 'static/compat.json', 'static/night.css'):
        if not output[name]:
            raise ValueError(f'Empty file {name}')
    digest = hashlib.sha256()
    for name, data in output.items():
        digest.update(name.encode() + b'\0' + hashlib.sha256(data).digest())
    output[MARKER] = (digest.hexdigest() + '\n').encode()
    if sum(map(len, output.values())) > 32 * 1024 * 1024:
        raise ValueError('Site exceeds 32 MiB')
    (DIST / MARKER).write_bytes(output[MARKER])
    return output


def changes(tree, output):
    if tree['truncated']:
        raise ValueError('Incomplete remote tree')
    old = {entry['path']: entry for entry in tree['tree'] if entry['type'] != 'tree'}
    additions = []
    for name, data in output.items():
        entry = old.pop(name, {})
        oid = subprocess.check_output(['git', 'hash-object', '--stdin'], input=data).decode().strip()
        if entry.get('sha') != oid or entry.get('mode') != '100644':
            additions.append(dict(path=name, contents=base64.b64encode(data).decode()))
    return dict(additions=additions, deletions=[dict(path=name) for name in old])


def main():
    repo = os.environ['GITHUB_REPOSITORY']
    parent = api(f'repos/{repo}/git/ref/heads/{BRANCH}')['object']['sha']
    tree = api(f'repos/{repo}/git/trees/{parent}?recursive=1')
    delta = changes(tree, files())
    if not any(delta.values()):
        print('The published site is unchanged.')
        return
    source = subprocess.check_output(['git', 'rev-parse', '--short', 'HEAD']).decode().strip()
    query = """mutation($input: CreateCommitOnBranchInput!) {
        createCommitOnBranch(input: $input) { commit { url } }
    }"""
    params = dict(branch=dict(repositoryNameWithOwner=repo, branchName=BRANCH),
                  expectedHeadOid=parent, fileChanges=delta,
                  message=dict(headline=f'chore(website): publish static site from {source}'))
    result = api('graphql', dict(query=query, variables=dict(input=params)))
    print(result['data']['createCommitOnBranch']['commit']['url'])


if __name__ == '__main__':
    main()
