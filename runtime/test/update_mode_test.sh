#!/bin/sh
# Linux: the Updater page (core/updater_native.cpp) and the updater (patcher/linux_update.py) take launcher.json for the same mode.
set -e
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-update-mode-test.XXXXXX")
trap 'rm -rf "$dir"' EXIT
. test/sanitize.inc
# (the linker drops what the page's other functions need)
${CXX:-c++} -std=c++20 -O1 -Wall -Wextra -Wno-unused-function -Wno-unused-variable -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Ithird_party/quickjs -Iplatform/linux/include \
    test/update_mode_test.cpp platform/linux/platform_linux.cpp -o "$dir/test"
python3 - "$dir" <<'END'
import os, subprocess, sys
sys.path.insert(0, "../patcher")
import linux_update as LU
root = os.path.join(sys.argv[1], "data")
os.mkdir(root, 0o700)
path = os.path.join(root, "launcher.json")


def said():
    return subprocess.run([sys.argv[1] + "/test"], env={**os.environ, "CINDER_DATA_DIR": root}, stdout=subprocess.PIPE, text=True, check=True).stdout.strip()


# no file, or one without "updates": automatic, and not the user's choice
wanted = {None: "auto default", "{}": "auto default", '{"update_base": "https://example.com/x"}': "auto default",
          **{'{"updates": "%s"}' % m: m + " chosen" for m in LU.U.MODES}, '﻿{"updates": "off"}': "off chosen"}
# damaged, or a value nobody knows
for text in ("", '{"updates": "au', "auto", "[]", "null", '{"updates": null}', '{"updates": "sometimes"}', '{"updates": 1}', '{"updates": ["auto"]}'):
    wanted[text] = "notify chosen"
for text, mode in wanted.items():
    if text is not None:
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
    assert said() == mode, (text, said(), mode)
    assert LU.mode_now(LU.config(LU.U.Paths(root))) == mode.split()[0], text
os.remove(path)
os.symlink(os.path.join(root, "gone.json"), path)      # (settings kept elsewhere, on a disk that isn't there now)
assert said() == "notify chosen" and LU.mode_now(LU.config(LU.U.Paths(root))) == "notify"
print("update mode: ok")
END
