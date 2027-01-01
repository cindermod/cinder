"""Keep the installer in components/release.json the same as in a release's manifest.json.

python3 release_day.py MANIFEST          writes the version, address, size and checksum, all four together
python3 release_day.py --check MANIFEST  only compares them, and fails when one is different
python3 release_day.py --check-linux MANIFEST  only compares Linux release metadata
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
        digest = hashlib.sha256(installer.read_bytes()).hexdigest()
        if (installer.stat().st_size, digest) != (file['size'], file['sha256']):
            raise ValueError(f'{installer} is not the file that {path.name} describes')
    return values


def check_linux(release, manifest):
    """Linux ships separately. Compare the Linux metadata without editing either release."""
    version = release.get('linuxVersion')
    if not isinstance(version, str) or not re.fullmatch(r'[0-9]+[.][0-9]+[.][0-9]+', version):
        raise ValueError('release.json needs a Linux version')
    if not isinstance(release.get('systems'), list) or 'linux' not in release['systems']:
        raise ValueError('release.json does not offer Linux')
    if manifest.get('name') != 'cinder' or manifest.get('systems') != ['linux'] or manifest.get('version') != version:
        raise ValueError(f'Expected the Linux manifest for Cinder {version}')
    files = manifest.get('files')
    if not isinstance(files, list) or not all(isinstance(item, dict) for item in files):
        raise ValueError('Expected a list of Linux release files')
    if any(item.get('os') not in ('any', 'linux') for item in files):
        raise ValueError('Linux release includes files for another platform')
    for os_name, arch, role, name in [('linux', 'x86_64', 'bundle', 'cinder-linux-x86_64.tar.gz'),
                                      ('any', 'any', 'script', 'install.sh')]:
        found = [item for item in files if item.get('name') == name]
        if len(found) != 1:
            raise ValueError(f'Expected one {name} in the Linux manifest')
        item = found[0]
        url = name if role == 'script' else f'{version}/{name}'
        if (item.get('os'), item.get('arch'), item.get('role'), item.get('url')) != (os_name, arch, role, url):
            raise ValueError(f'Wrong Linux release entry for {name}')
        digest = item.get('sha256')
        if (type(item.get('size')) is not int or item['size'] <= 0 or
                not isinstance(digest, str) or not re.fullmatch(r'[0-9a-f]{64}', digest)):
            raise ValueError(f'Missing size or checksum for {name}')
    return version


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
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--check', action='store_true', help='only compare, change nothing')
    modes.add_argument('--check-linux', action='store_true', help='only compare the Linux release')
    options = parser.parse_args(arguments)
    try:
        if options.check_linux:
            release = json.loads(RELEASE.read_text(encoding='utf-8'))
            manifest = json.loads(Path(options.manifest).read_text(encoding='utf-8'))
            if not isinstance(release, dict) or not isinstance(manifest, dict):
                raise ValueError('Expected release and manifest objects')
            version = check_linux(release, manifest)
            print(f'Linux release metadata matches Cinder {version}')
            return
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
