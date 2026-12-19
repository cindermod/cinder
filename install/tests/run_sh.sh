#!/bin/sh
# Dry runs of install.sh for Linux and macOS (also on Windows under Git Bash), each transcript saved.
#   python install/tests/make_fixtures.py OUT && sh install/tests/run_sh.sh OUT
set -u
out=${1:?usage: run_sh.sh FIXTURES_OUT}
here=$(cd "$(dirname "$0")" && pwd)
script=$here/../install.sh
export CINDER_BASE_URL="$out/release" CINDER_FIXTURES="$out/fixtures" CINDER_TEST_SCAN="$out/scan-detail.txt"
fail=0
total=$(head -n 1 "$out/scan-detail.txt" | cut -f2)   # how many functions the fixtures' scan declares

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
run linux-alongside       linux x86_64  home-linux-phoenix    0 --yes --mode alongside --verbose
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

# The scan's list (records from make_fixtures.py): the summary always, every line with --verbose.
has() {   # NAME TEXT: the transcript of run NAME has TEXT
   if grep -qF -- "$2" "$out/$1.sh.txt"; then printf 'ok    %-26s has "%s"\n' "$1" "$2"
   else printf 'FAIL  %-26s lacks "%s"\n' "$1" "$2"; fail=$((fail + 1)); fi
}
lacks() {
   if grep -qF -- "$2" "$out/$1.sh.txt"; then printf 'FAIL  %-26s has "%s"\n' "$1" "$2"; fail=$((fail + 1))
   else printf 'ok    %-26s lacks "%s"\n' "$1" "$2"; fi
}
# Plain by default: one line for the scan, the access gate said first, a short end box. The
# counts and ids are --verbose detail (and always in install.log).
has linux-no-phoenix "Cinder works with this version of Discord"
lacks linux-no-phoenix "optional missing"
lacks linux-no-phoenix "at 0x"
has linux-no-phoenix "Discord shows \"No Access\" after you log in"
lacks linux-no-phoenix "DiscordPhoenixPatcher"
has linux-no-phoenix "Open Discord from your app menu, as always."
has linux-no-phoenix "Log in once in Discord's new app"
lacks linux-no-phoenix "SHA-256"
has macos-no-phoenix "Cinder works with this version of Discord"
# A regular Discord app installed: Cinder becomes its own app, so that Discord opens as before.
run linux-stock-discord   linux x86_64  home-linux-stock      0 --yes
has linux-stock-discord "be its own app in your menu; your regular Discord stays as it is"
has linux-stock-discord "Open Cinder from your app menu."
# Discord's new app already installed by the user: the gate note still shows, Discord opens with Cinder.
run linux-has-phoenix     linux x86_64  home-linux-phoenix    0 --yes
has linux-has-phoenix "Discord shows \"No Access\" after you log in"
has linux-has-phoenix "open whenever you open Discord"
run linux-verbose         linux x86_64  home-linux-empty      0 --yes --verbose
has linux-verbose "Looking for $total Discord functions: widgets, chat, menus"
has linux-verbose "the settings sidebar (settings_sidebar) at 0x"
has linux-verbose "the voice call status label (rtc_status_label) not found (optional)"
has linux-verbose "found $((total - 2)) of $total Discord functions"
has linux-verbose "optional missing: spotify_auto_pause_poll, rtc_status_label"
CINDER_TEST_SCAN="$out/scan-detail-required.txt" run linux-required linux x86_64 home-linux-empty 0 --yes
has linux-required "Some of Cinder's features are off on this version of Discord"
lacks linux-required "optional missing"

# A Phoenix this script did not install shows its build id, not discord-packaging.json's format
# version. Moving an install to another Phoenix offers to remove the one this script downloaded
# (the default with --yes); --keep-phoenix keeps it.
has linux-alongside "2.0.20261217224052.105 (build id; not installed by this script)"
other_phx=$out/home-linux-phoenix/Applications/discord-phoenix/bin/discord-phoenix
run linux-repair-other    linux x86_64  home-linux-installed  0 --repair --yes --phoenix "$other_phx"
has linux-repair-other "Remove the copy of Discord's app Cinder no longer uses"
run linux-repair-keep     linux x86_64  home-linux-installed  0 --repair --yes --keep-phoenix --phoenix "$other_phx"
lacks linux-repair-keep "Remove the copy of Discord's app Cinder no longer uses"
run linux-repair-same     linux x86_64  home-linux-installed  0 --repair --yes
lacks linux-repair-same "Remove the copy of Discord's app Cinder no longer uses"

# Installed without this script; a base from the environment is not saved; macOS asking for the OK.
run macos-gui             macos arm64   home-macos-gui        0 --yes --verbose
has macos-gui "0.8.0 (not installed by this script)"
run linux-gui             linux x86_64  home-linux-gui        0 --yes --verbose
has linux-gui "0.8.0 (not installed by this script)"
has linux-verbose "CINDER_BASE_URL, for this run only (not saved)"
has linux-verbose "base_url  discord_build"
CINDER_TEST_WAIT=3 run macos-wait macos arm64 home-macos-empty 0 --yes
has macos-wait "waiting for macOS permission: click Allow on the Mac (Files & Folders), up to 10 minutes"
has macos-wait "macOS permission given"

# Linux without the brotli command or node (CINDER_TEST_NO_DECODER=1): Python's brotli module
# unpacks Discord's package. Needs a python3 with it (pip install brotli); on Windows the one
# `python` runs, through a python3 shim.
nd_path=$PATH
if ! python3 -c 'import brotli' 2>/dev/null; then
   for nd_p in python py; do
      if command -v "$nd_p" >/dev/null 2>&1 && "$nd_p" -c 'import brotli' 2>/dev/null; then
         mkdir -p "$out/pybin"
         printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v "$nd_p")" >"$out/pybin/python3"
         chmod +x "$out/pybin/python3"
         nd_path=$(cd "$out/pybin" && pwd):$PATH   # pwd: /c/... under Git Bash, not C:/... (a ':' in PATH)
         break
      fi
   done
fi
PATH=$nd_path CINDER_TEST_NO_DECODER=1 run linux-no-decoder linux x86_64 home-linux-empty 0 --yes --verbose
PATH=$nd_path
has linux-no-decoder "with Python's brotli module"
has linux-no-decoder "Set up Discord's new app"
lacks linux-no-decoder "could not be unpacked"
exit $fail
