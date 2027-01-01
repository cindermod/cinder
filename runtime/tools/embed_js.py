"""Embeds Cinder's JavaScript into cindercore.dll.

Writes out/gen/js_bundle.cpp holding every file under js/ (the plugin API: Vencord-style
modules such as js/@utils/types.js for `import ... from "@utils/types"`) and every bundled
plugin under out/gen/plugins/<name>/index.js (made by tools/build_plugins.mjs from
plugins/<name>/index.ts(x)), stored as "js/..." and "plugins/<name>/index.js".
"""
import os
import sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
files = []
for top, base in (("js", root), (os.path.join("out", "gen", "plugins"), os.path.join(root, "out", "gen"))):
    for d, dirs, names in os.walk(os.path.join(root, top)):
        dirs[:] = sorted(x for x in dirs if x != "test")
        for n in sorted(names):
            if n.endswith(".js"):
                p = os.path.join(d, n)
                files.append((os.path.relpath(p, base).replace("\\", "/"), open(p, "rb").read()))

# The translator for the user's own plugins and the reader (tools/build_translator.mjs), outside js/: no plugin can import them.
for name in ("translator.js", "plugin_report.js"):
    files.append((name, open(os.path.join(root, "out", "gen", name), "rb").read()))

# The npm libraries for people's own plugins and Cinder's (tools/build_libraries.mjs): "lib/gifenc.js".
for name in sorted(os.listdir(os.path.join(root, "out", "gen", "lib"))):
    files.append(("lib/" + name, open(os.path.join(root, "out", "gen", "lib", name), "rb").read()))

# What Cinder writes for the editor of a plugin's author (core/dev_files.h): the types of all that a plugin can import, a
# tsconfig.json and a first plugin. Not under js/ either.
types = os.path.join(root, "types")
for d, dirs, names in os.walk(types):
    dirs.sort()
    for n in sorted(names):
        rel = os.path.relpath(os.path.join(d, n), types).replace("\\", "/")
        if n.endswith(".d.ts") or rel.startswith("user/"):
            files.append((("" if rel.startswith("user/") else "types/") + rel, open(os.path.join(d, n), "rb").read().replace(b"\r\n", b"\n")))

# The headers that a user plugin's C++ is compiled with (core/user_native.h), packed: 3 bytes of size and a 0, then raw deflate.
import zlib
for line in open(os.path.join(root, "native", "headers.txt"), encoding="utf-8"):
    words = line.split()
    if not words or words[0].startswith("#") or (words[0].startswith("linux/") and not sys.platform.startswith("linux")): continue
    data = open(os.path.join(root, words[1]), "rb").read().replace(b"\r\n", b"\n")
    pack = zlib.compressobj(9, zlib.DEFLATED, -15)
    files.append(("native/" + words[0], len(data).to_bytes(4, "little") + pack.compress(data) + pack.flush()))

# js/cinder/version.js: Cinder's version and the commit it was built from (the settings footer's
# "Cinder <version> (<hash>)" line, as Vencord's).
import subprocess
_hash = os.environ.get("CINDER_BUILD_HASH", "").strip()   # set by builds from a synced (non-git) tree
try:
    if _hash: raise OSError("hash given")
    _hash = subprocess.run(["git", "-C", root, "rev-parse", "--short", "HEAD"], capture_output=True, text=True,
                           check=True).stdout.strip()
    if subprocess.run(["git", "-C", root, "diff", "--quiet", "HEAD", "--", "."]).returncode:
        _hash += "-dirty"
except (OSError, subprocess.CalledProcessError):
    _hash = _hash or ""
# The version is worked out from the commit titles (tools/version.py; CINDER_VERSION overrides it).
sys.path.insert(0, os.path.join(os.path.dirname(root), "tools"))
import version as _v
files.append(("js/cinder/version.js",
              f'export const version = "{_v.version()}";\nexport const gitHash = "{_hash}";\n'.encode()))

out = os.path.join(root, "out", "gen")
os.makedirs(out, exist_ok=True)
lines = ['#include <cstddef>', '#include "core/js_bundle.h"', '']
for i, (path, data) in enumerate(files):
    body = ",".join(str(b) for b in data + b"\0")
    lines.append(f"static const unsigned char f{i}[] = {{{body}}};")
lines.append("const EmbeddedJs cinder_js_files[] = {")
for i, (path, data) in enumerate(files):
    lines.append(f'    {{"{path}", (const char*)f{i}, {len(data)}}},')
lines.append("    {nullptr, nullptr, 0},")
lines.append("};")
text = "\n".join(lines) + "\n"
# Rewritten only when it changes, so an incremental build (build.sh) does not recompile it.
target = os.path.join(out, "js_bundle.cpp")
try:
    with open(target) as f:
        same = f.read() == text
except OSError:
    same = False
if not same:
    with open(target + ".tmp", "w") as f:
        f.write(text)
    os.replace(target + ".tmp", target)
print(f"embedded {len(files)} js files" + (" (unchanged)" if same else ""))
