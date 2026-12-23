#!/bin/sh
# tools/check_linux_abi.py: what a release's libcinder.so is made of. The built out/libcinder.so
# may only show what platform/linux/exports.map lists. After a build. Run from runtime/: sh test/release_lib_test.sh
set -e
cd "$(dirname "$0")/.."
[ -f out/libcinder.so ] || { echo "FAIL: build the runtime first (sh build.sh)"; exit 1; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-release-lib.XXXXXX")
trap 'rm -rf "$dir"' EXIT
failed=0
check() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; failed=1; fi; }
abi() { python3 tools/check_linux_abi.py "$1" >"$dir/said" 2>&1; }

rc=0
python3 - out/libcinder.so <<'EOF' || rc=1
import sys
sys.path.insert(0, "tools")
import check_linux_abi
wrong = check_linux_abi.wrong_exports(sys.argv[1])
if wrong: print("  ", len(wrong), wrong[:8])
sys.exit(bool(wrong))
EOF
check $rc "the built library exports what exports.map lists, and nothing else"

# A small one with debug information, and the exports of the real one.
printf '%s\n' '#include <stdio.h>' 'int sigaction(void) { return puts("a"); }' 'int signal(void) { return 1; }' \
  'int posix_spawnp(void) { return 2; }' 'int execvp(void) { return 3; }' 'int JS_Eval(void) { return 4; }' >"$dir/a.c"
lib() { out=$1; shift; ${CC:-cc} -g -w -fno-builtin -fPIC -shared "$@" "$dir/a.c" -o "$dir/$out"; }
lib good.so -Wl,--version-script=platform/linux/exports.map
lib leaky.so
rc=0; abi "$dir/good.so" || rc=1
check $rc "a good library passes"
rc=0; ! abi "$dir/leaky.so" && grep -q 'exports JS_Eval' "$dir/said" || rc=1
check $rc "one that exports more fails"

[ $failed = 0 ] && echo "all passed" || { echo "SOME FAILED"; exit 1; }
