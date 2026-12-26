"""Run the actual guide snippets with Cinder's tools. Never modify the runtime plugin list."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
RUNTIME = HERE.parent / 'runtime'


def run(*args, cwd):
    print('+', *args, flush=True)
    subprocess.run(args, cwd=cwd, check=True)


def check_native(root):
    sources = ['core/plugins.cpp', 'plugins/byteCount/byteCount.cpp', 'test/byteCount_test.cpp']
    if os.name == 'nt':
        run('cl', '/nologo', '/std:c++20', '/EHsc', '/I.', '/Ithird_party/json',
            *sources, '/Fe:check.exe', cwd=root)
        run(root / 'check.exe', cwd=root)
    else:
        run(os.environ.get('CXX', 'c++'), '-std=c++20', '-I.', '-Ithird_party/json',
            *sources, '-o', 'check', cwd=root)
        run(root / 'check', cwd=root)
    print('Native registry checks passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--native', action='store_true', help='also compile and run the C++ test')
    args = parser.parse_args()
    tools = RUNTIME / 'tools'
    if not (tools / 'node_modules/esbuild').is_dir():
        parser.error('Run npm ci --prefix runtime/tools from the repository root first.')
    # Node resolves esbuild from the parent tools/node_modules on every platform.
    with tempfile.TemporaryDirectory(dir=tools) as tmp:
        root = Path(tmp).resolve()
        shutil.copytree(HERE / 'examples', root, dirs_exist_ok=True)
        shutil.copytree(RUNTIME / 'js', root / 'js')
        for rel in ('core/js.cpp', 'tools/build_plugins.mjs', 'tools/build_translator.mjs', 'tools/plugin_syntax.mjs',
                    'tools/package.json', 'tools/core_facts.mjs', 'test/harness.mjs',
                    'test/keep_in_folder.mjs', 'test/test_folder.mjs'):
            (root / rel).parent.mkdir(exist_ok=True)
            shutil.copyfile(RUNTIME / rel, root / rel)
        run('node', 'tools/build_plugins.mjs', cwd=root)
        for test in sorted((root / 'test').glob('*_test.mjs')):
            run('node', test.relative_to(root), cwd=root)
        run('node', 'test/byteCount_test.mjs', '--with-helper', cwd=root)
        if args.native:
            for rel in ('core/plugins.cpp', 'core/plugins.h', 'core/log.h', 'third_party/json/json.hpp'):
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(RUNTIME / rel, root / rel)
            check_native(root)


if __name__ == '__main__':
    main()
