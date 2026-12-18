#!/bin/sh
# Dry runs of install.sh for Linux and macOS (also on Windows under Git Bash), each transcript saved.
#   python install/tests/make_fixtures.py OUT && sh install/tests/run_sh.sh OUT
set -u
out=${1:?usage: run_sh.sh FIXTURES_OUT}
here=$(cd "$(dirname "$0")" && pwd)
script=$here/../install.sh
export CINDER_BASE_URL="$out/release" CINDER_FIXTURES="$out/fixtures"
fail=0

run() {   # NAME OS ARCH HOME EXPECTED_EXIT ARGS...
   name=$1 os=$2 arch=$3 home=$4 want=$5
   shift 5
   CINDER_TEST_OS=$os CINDER_TEST_ARCH=$arch CINDER_TEST_HOME="$out/$home" \
      sh "$script" --dry-run "$@" >"$out/$name.sh.txt" 2>&1
   rc=$?
   if [ "$rc" = "$want" ]; then printf 'ok    %-26s exit %s\n' "$name" "$rc"
   else printf 'FAIL  %-26s exit %s (want %s), see %s\n' "$name" "$rc" "$want" "$out/$name.sh.txt"; fail=$((fail + 1)); fi
}

run linux-no-phoenix      linux x86_64  home-linux-empty      0 --yes
run linux-alongside       linux x86_64  home-linux-phoenix    0 --yes --mode alongside
run linux-update          linux x86_64  home-linux-installed  0 --update
run linux-repair-mode     linux x86_64  home-linux-installed  0 --repair --mode alongside
run linux-check-update    linux x86_64  home-linux-installed  0 --check-update
run linux-uninstall       linux x86_64  home-linux-installed  0 --uninstall --yes
run linux-aarch64         linux aarch64 home-linux-empty      1 --yes
run macos-no-phoenix      macos arm64   home-macos-empty      0 --yes
run macos-alongside       macos arm64   home-macos-empty      0 --yes --mode alongside
run macos-check-update    macos arm64   home-macos-installed  0 --check-update --gui
run macos-uninstall       macos arm64   home-macos-installed  0 --uninstall --yes
run macos-x86_64          macos x86_64  home-macos-empty      1 --yes
run bad-mode              linux x86_64  home-linux-empty      1 --mode sideways
exit $fail
