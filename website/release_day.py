"""Keep the installer in components/release.json the same as in a release's manifest.json.

python3 release_day.py MANIFEST          writes the version, address, size and checksum, all four together
python3 release_day.py --check MANIFEST  only compares them, and fails when one is different
"""
import argparse
import hashlib
import json
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
RELEASE = HERE / 'components/release.json'
PLACE = 'https://cinder.inimi.dev/dl/'
NAME = 'CinderInstaller-windows-x86_64.exe'
KEYS = ('version', 'installer', 'installerSize', 'installerSha256')


def check(release):
    """Refuse a release.json whose installer can't be right. Returns its four values."""
    missing = [key for key in KEYS if not release.get(key)]
    if missing:
        raise ValueError(f'release.json: {", ".join(missing)} missing')
    version, address, size, digest = (release[key] for key in KEYS)
    if not isinstance(version, str) or not re.fullmatch(r'\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?', version):
        raise ValueError(f'release.json: {version!r} is not a version')
    if address != f'{PLACE}{version}/{NAME}':
        raise ValueError(f'release.json: the installer has to be {PLACE}{version}/{NAME}, not {address}')
    if type(size) is not int or size < 1_000_000:
        raise ValueError(f'release.json: installerSize has to be the number of bytes, not {size!r}')
    if not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest):
        raise ValueError('release.json: installerSha256 has to be 64 hexadecimal digits in lower case')
    return dict(zip(KEYS, (version, address, size, digest)))


def from_manifest(path):
    """The four values as the manifest has them. If the installer lies beside it, that has to be the same file."""
    path = Path(path)
    manifest = json.loads(path.read_text(encoding='utf-8'))
    found = [file for file in manifest['files']
             if (file['role'], file['os'], file['arch']) == ('gui-installer', 'windows', 'x86_64')]
    if len(found) != 1:
        raise ValueError(f'{path}: {len(found)} installers for Windows x64, not 1')
    file = found[0]
    values = check({'version': manifest['version'], 'installer': PLACE + file['url'],
                    'installerSize': file['size'], 'installerSha256': file['sha256']})
    installer = path.parent / file['url']
    if installer.is_file():
        with installer.open('rb') as data:
            digest = hashlib.file_digest(data, 'sha256').hexdigest()
        if (installer.stat().st_size, digest) != (file['size'], file['sha256']):
            raise ValueError(f'{installer} is not the file that {path.name} describes')
    return values


def differences(release, values):
    return [f'{key}: {release.get(key)!r}, the manifest has {values[key]!r}' for key in KEYS if release.get(key) != values[key]]


def updated(text, values):
    """release.json with the new values. Everything else stays as somebody wrote it."""
    for key, value in values.items():
        text, count = re.subn(rf'("{key}":\s*)(?:"[^"]*"|\d+)', lambda hit: hit[1] + json.dumps(value), text)
        if count != 1:
            raise ValueError(f'release.json: {key} is there {count} times, not once')
    if differences(json.loads(text), values):
        raise ValueError('release.json: the new values did not get in')
    return text


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('manifest', help='manifest.json of the release')
    parser.add_argument('--check', action='store_true', help='only compare, change nothing')
    options = parser.parse_args(arguments)
    try:
        values = from_manifest(options.manifest)
        text = RELEASE.read_bytes().decode('utf-8')
        different = differences(json.loads(text), values)
        if different and options.check:
            raise ValueError('release.json doesn’t fit the manifest:\n  ' + '\n  '.join(different))
        if different:
            RELEASE.write_bytes(updated(text, values).encode('utf-8'))
    except (ValueError, KeyError, TypeError, OSError) as error:
        raise SystemExit(f'FAILED: {error}') from error
    print(f'{"Changed" if different else "Already the same"}: Cinder {values["version"]}, '
          f'{values["installerSize"]} bytes, SHA-256 {values["installerSha256"]}')


if __name__ == '__main__':
    main()
