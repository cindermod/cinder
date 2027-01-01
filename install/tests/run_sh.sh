#!/bin/sh
# Dry runs of install.sh for Linux and macOS (also on Windows under Git Bash), each transcript saved.
#   python install/tests/make_fixtures.py OUT && sh install/tests/run_sh.sh OUT
# OUT is only read, and has to be one make_fixtures.py filled. What the runs write goes into a new
# folder OUT/run-XXXXXX, and nothing is deleted: any folder may be named here by mistake.
set -u
# The runs unpack made-up packages for real. Without these tools dozens of them fail, and none of
# the failures says why.
command -v brotli >/dev/null 2>&1 || command -v node >/dev/null 2>&1 || need="brotli or node"
command -v unzip >/dev/null 2>&1 || need="${need:+$need, and }unzip"
[ -z "${need:-}" ] || { echo "run_sh.sh needs $need" >&2; exit 2; }
fix=${1:?usage: run_sh.sh FIXTURES_OUT}
for f in scan-detail.txt release fixtures home-linux-installed; do
   [ -e "$fix/$f" ] || { echo "$fix is not a folder make_fixtures.py filled (it has no $f)" >&2; exit 2; }
done
out=$(mktemp -d "$fix/run-XXXXXX") || exit 2
echo "transcripts in $out"
here=$(cd "$(dirname "$0")" && pwd)
. "$here/own_home.sh"
own_home "$out/own" || exit 2   # nothing below finds a Cinder that is installed here
script=$here/../install.sh
# No questions: a dry run started from a terminal would wait for an answer on /dev/tty.
export CINDER_TEST_NO_TTY=1
export CINDER_BASE_URL="$fix/release" CINDER_FIXTURES="$fix/fixtures" CINDER_TEST_SCAN="$fix/scan-detail.txt"
fail=0
total=$(head -n 1 "$fix/scan-detail.txt" | cut -f2)   # how many functions the fixtures' scan declares
as_log() { printf '%s\n' "$1" | sed -e 's!/home/[^/]*!/home/~!g' -e 's!/Users/[^/]*!/Users/~!g'; }   # a path as the installer's log has it. private-check: ok, a pattern
log_out=$(as_log "$out") log_fix=$(as_log "$fix")
first3=$(head -n 1 "$fix/scan-detail.txt" | cut -f3 | awk -F', ' '{ print $1 ", " $2 ", " $3 }')   # its first groups, as the headline lists them

# macOS /bin/sh can keep VAR=value after a function returns. Isolate each override
# (especially the failing tar on PATH) and count a failed run in the parent shell.
with_env() {
   (
      while :; do
         case $1 in *=*) export "$1"; shift ;; *) break ;; esac
      done
      fail=0
      "$@" && [ "$fail" -eq 0 ]
   ) || fail=$((fail + 1))
}

# data_of HOME: every folder and file in Cinder's data folder there, the files with their checksum.
data_of() {
   for do_d in "$1/.local/share/cinder" "$1/Library/Application Support/Cinder"; do
      [ -d "$do_d" ] && (cd "$do_d" && { find . ! -type f; find . -type f -exec cksum {} +; } | LC_ALL=C sort)
   done
   return 0
}

run() {   # NAME OS ARCH HOME EXPECTED_EXIT ARGS...: a dry run, which leaves the data folder as it was
   name=$1 os=$2 arch=$3 home=$4 want=$5
   shift 5
   [ -d "$out/$home" ] && home=$out/$home || home=$fix/$home   # one made here, else the fixtures'
   data_of "$home" >"$out/$name.data-before"
   CINDER_TEST_OS=$os CINDER_TEST_ARCH=$arch CINDER_TEST_HOME="$home" \
      sh "$script" --dry-run "$@" >"$out/$name.sh.txt" 2>&1
   rc=$?
   if [ "$rc" = "$want" ]; then printf 'ok    %-26s exit %s\n' "$name" "$rc"
   else printf 'FAIL  %-26s exit %s (want %s), see %s\n' "$name" "$rc" "$want" "$out/$name.sh.txt"; fail=$((fail + 1)); fi
   data_of "$home" >"$out/$name.data-after"
   if cmp -s "$out/$name.data-before" "$out/$name.data-after"; then :
   else printf 'FAIL  %-26s changed the data folder: diff %s\n' "$name" "$out/$name.data-before $out/$name.data-after"; fail=$((fail + 1)); fi
}

run linux-no-phoenix      linux x86_64  home-linux-empty      0 --yes
# (the user's own app: named, as one that was only found is not used without a question)
own_phx=$fix/home-linux-phoenix/Applications/discord-phoenix
run linux-alongside       linux x86_64  home-linux-phoenix    0 --yes --mode alongside --verbose --phoenix "$own_phx"
run linux-update          linux x86_64  home-linux-installed  0 --update
run linux-repair-mode     linux x86_64  home-linux-installed  0 --repair --mode alongside
run linux-check-update    linux x86_64  home-linux-installed  0 --check-update
run linux-uninstall       linux x86_64  home-linux-installed  0 --uninstall --yes
run linux-aarch64         linux aarch64 home-linux-empty      1 --yes
run macos-no-phoenix      macos arm64   home-macos-empty      0 --yes
run macos-alongside       macos arm64   home-macos-empty      0 --yes --mode alongside
run macos-check-update    macos arm64   home-macos-installed  0 --check-update --gui
run linux-uninstall-purge linux x86_64  home-linux-installed  0 --uninstall --yes --purge
run macos-uninstall       macos arm64   home-macos-installed  0 --uninstall --yes
run macos-x86_64          macos x86_64  home-macos-empty      1 --yes
run bad-mode              linux x86_64  home-linux-empty      1 --mode sideways
# a patch map named in CINDER_MAP_URL: the plan says the map is used if it verifies, else the scan
with_env CINDER_MAP_URL="$fix/fixtures/patch-map.json" run linux-map linux x86_64 home-linux-phoenix 0 --yes --mode alongside --verbose --phoenix "$own_phx"

# The scan's list (records from make_fixtures.py): the summary always, every line with --verbose.
has() {   # NAME TEXT: the transcript of run NAME has TEXT
   if grep -qF -- "$2" "$out/$1.sh.txt"; then printf 'ok    %-26s has "%s"\n' "$1" "$2"
   else printf 'FAIL  %-26s lacks "%s"\n' "$1" "$2"; fail=$((fail + 1)); fi
}
lacks() {
   if grep -qF -- "$2" "$out/$1.sh.txt"; then printf 'FAIL  %-26s has "%s"\n' "$1" "$2"; fail=$((fail + 1))
   else printf 'ok    %-26s lacks "%s"\n' "$1" "$2"; fi
}
before() {   # NAME FIRST SECOND: the transcript of run NAME has FIRST, and before any SECOND
   b1=$(grep -nF -- "$2" "$out/$1.sh.txt" | head -n 1 | cut -d: -f1)
   b2=$(grep -nF -- "$3" "$out/$1.sh.txt" | head -n 1 | cut -d: -f1)
   if [ -n "$b1" ] && { [ -z "$b2" ] || [ "$b1" -lt "$b2" ]; }; then printf 'ok    %-26s "%s" before "%s"\n' "$1" "$2" "$3"
   else printf 'FAIL  %-26s not "%s" before "%s"\n' "$1" "$2" "$3"; fail=$((fail + 1)); fi
}
# Plain by default: one line for the scan, the access gate said first, a short end box. The
# counts and ids are --verbose detail (and always in install.log).
# Without a terminal (--yes, `cinder --uninstall` from a menu or a script) the Phoenix the script
# downloaded stays: removing it unasked could take a running Discord. Asked, Remove is the default.
has linux-uninstall "Cinder downloaded Discord's new app (~/.local/opt/cinder-phoenix): Keep it (default)"
lacks linux-uninstall "Remove Discord's new app"
has linux-uninstall "Settings and plugins stay in ~/.local/share/cinder"
has linux-uninstall "Remove Cinder and put back what it changed"
has macos-uninstall "Remove Cinder and give Discord back its entry points"
has linux-uninstall-purge "A real run would also delete settings, plugins, themes and logs."
lacks linux-uninstall-purge "were deleted"
has linux-no-phoenix "Cinder works with this version of Discord"
lacks linux-no-phoenix " functions)"   # (--verbose has the count)
has macos-no-phoenix "Cinder works with this version of Discord (found $((total - 2)) of $total functions)"
lacks linux-no-phoenix "privacy notes"   # nobody is there to ask
lacks linux-no-phoenix "optional missing"
lacks linux-no-phoenix "at 0x"
has linux-no-phoenix "Discord shows \"No Access\" after you log in"
has linux-no-phoenix "Cinder lets you in there where it can. To keep that page: cinder --app-access off"
lacks linux-no-phoenix "Cinder can't grant access"
has macos-no-phoenix "Cinder can't grant access. Your regular Discord keeps working either way."
lacks macos-no-phoenix "--app-access"
has linux-no-phoenix "can put your account at risk"
lacks linux-no-phoenix "DiscordPhoenixPatcher"
has linux-no-phoenix "Open Discord from your app menu."
has linux-no-phoenix "Log in once in Discord's new app"
has linux-no-phoenix "need about 8.0 MB of free disk space for it"
has linux-no-phoenix "Some plugins don't work on Linux yet. Cinder's Plugins page shows which."
lacks macos-no-phoenix "disk space"
lacks macos-no-phoenix "Some plugins don't work on Linux yet"
lacks linux-update "Some plugins don't work on Linux yet"
lacks linux-no-phoenix "SHA-256"
has macos-no-phoenix "Cinder works with this version of Discord"
# A regular Discord app installed: Cinder becomes its own app, so that Discord opens as before.
run linux-stock-discord   linux x86_64  home-linux-stock      0 --yes
has linux-stock-discord "be its own app in your menu; your regular Discord stays as it is"
has linux-stock-discord "Open Cinder from your app menu."
# Discord's new app already installed by the user: the gate note still shows, Discord opens with Cinder.
run linux-has-phoenix     linux x86_64  home-linux-phoenix    0 --yes --phoenix "$own_phx"
lacks linux-has-phoenix "download Discord's new desktop app"
has linux-has-phoenix "Discord shows \"No Access\" after you log in"
has linux-has-phoenix "open whenever you open Discord"
# Found by searching, and nobody to ask: Cinder's own copy instead, and the way to use the other one. An update or a
# repair changes nothing then. $CINDER_PHOENIX names it like --phoenix. (install/tests/test_found_discord.py: in a terminal)
run linux-found-yes       linux x86_64  home-linux-phoenix    0 --yes
has linux-found-yes "found Discord's new app in ~/Applications/discord-phoenix and doesn't use it without asking"
has linux-found-yes " sh install.sh --yes --phoenix ~/'Applications/discord-phoenix'"
has linux-found-yes "download Discord's new desktop app"
for fu in update repair; do
   run "linux-found-$fu"  linux x86_64  home-linux-phoenix    1 --$fu --yes
   has "linux-found-$fu" "can't ask here whether to use it. Nothing was changed. To use it, run"
done
run linux-found-check     linux x86_64  home-linux-moved      0 --check-update --gui
has linux-found-check "Discord is not where it was. Found one in ~/Downloads/phoenix-y"
lacks linux-found-check "Updating Cinder"
with_env CINDER_PHOENIX="$own_phx" run linux-found-env linux x86_64 home-linux-phoenix 0 --yes
lacks linux-found-env "download Discord's new desktop app"
run linux-verbose         linux x86_64  home-linux-empty      0 --yes --verbose
has linux-verbose "Looking for $total Discord functions: $first3"
has linux-verbose "the settings sidebar (settings_sidebar) at 0x"
has linux-verbose "the voice call status label (rtc_status_label) not found (optional)"
has linux-verbose "found $((total - 2)) of $total Discord functions"
has linux-verbose "optional missing: spotify_auto_pause_poll, rtc_status_label"
with_env CINDER_TEST_SCAN="$fix/scan-detail-required.txt" run linux-required linux x86_64 home-linux-empty 0 --yes
has linux-required "Some of Cinder's features are off on this version of Discord"
has linux-required "cinder --status (found "   # (in one line with that they are wider than a terminal)
lacks linux-required "optional missing"

# A Phoenix this script did not install shows its build id, not discord-packaging.json's format
# version. Moving an install to another Phoenix offers to remove the one this script downloaded
# (the default with --yes); --keep-phoenix keeps it.
has linux-alongside "2.0.20261217224052.105 (build id; not installed by this script)"
other_phx=$fix/home-linux-phoenix/Applications/discord-phoenix/bin/discord-phoenix
run linux-repair-other    linux x86_64  home-linux-installed  0 --repair --yes --phoenix "$other_phx"
has linux-repair-other "Remove the copy of Discord's app Cinder no longer uses"
# An app with Cinder's marker in a place Cinder doesn't know is the user's copy: used, and it says so.
rm -rf "$out/home-linux-copy"; mkdir -p "$out/home-linux-copy"; cp -R "$fix/home-linux-installed/.local/opt/cinder-phoenix" "$out/home-linux-copy/Discord-good"
run linux-copy-uninstall  linux x86_64  home-linux-copy       0 --uninstall --yes --phoenix "$out/home-linux-copy/Discord-good"
has linux-copy-uninstall "Cinder uses Discord's app in ~/Discord-good, but has no record of downloading it, so it doesn't update or remove it"
lacks linux-uninstall "has no record of downloading it"
run linux-repair-keep     linux x86_64  home-linux-installed  0 --repair --yes --keep-phoenix --phoenix "$other_phx"
lacks linux-repair-keep "Remove the copy of Discord's app Cinder no longer uses"
run linux-repair-same     linux x86_64  home-linux-installed  0 --repair --yes
lacks linux-repair-same "Remove the copy of Discord's app Cinder no longer uses"

# lrun: run, then the run's install.log (every "would run:") on the end of its transcript.
lrun() {
   with_env CINDER_TEST_LOG="$out/$1.log" run "$@"
   cat "$out/$1.log" >>"$out/$1.sh.txt" 2>/dev/null
}
# A reinstall says the mode's desktop id every time (linux.json keeps one of its own: a failed
# switch must not leave it behind), and the last install's extras go only once linux.py succeeded.
lrun linux-repair-log     linux x86_64  home-linux-installed  0 --repair --yes
has linux-repair-log "--desktop-id com.discord.libdiscord"
before linux-repair-log "linux.py --install" "would run: rm -f $log_fix/home-linux-installed/.local/bin/discord"
lrun linux-repair-along   linux x86_64  home-linux-installed  0 --repair --yes --mode alongside
has linux-repair-along "--desktop-id none"

# A checkout installed over the script's install (linux.json names it): not "Up to date" by the
# old install.conf; --update installs the release over it, and --check-update leaves it alone.
lrun linux-checkout-update linux x86_64 home-linux-checkout   0 --update
lacks linux-checkout-update "Up to date"
has linux-checkout-update "0.9.1+abc (dev) (not installed by this script)"
run linux-checkout-check  linux x86_64  home-linux-checkout   0 --check-update
has linux-checkout-check "not installed by this script"

# --phoenix naming no Phoenix stops the install (it would otherwise download one or take another).
run linux-bad-phoenix     linux x86_64  home-linux-phoenix    1 --yes --phoenix "$out/no-such-phoenix"
has linux-bad-phoenix "no Phoenix executable in $out/no-such-phoenix (--phoenix)"
# A Phoenix whose discord-packaging.json names its binary (runtime_executable), as linux.py reads it.
rx="$out/phoenix-runtime-exe"; mkdir -p "$rx/bin"
cp "$fix/home-linux-phoenix/Applications/discord-phoenix/bin/discord-phoenix" "$rx/bin/discord-custom"
printf '{"version": 2, "runtime_executable": "bin/discord-custom"}\n' >"$rx/discord-packaging.json"
run linux-runtime-exe     linux x86_64  home-linux-empty      0 --yes --phoenix "$rx"
lacks linux-runtime-exe "no Phoenix executable"
lacks linux-runtime-exe "download Discord's new desktop app"

# Several Phoenix installs (make_fixtures.py several_phoenix): install.sh and linux.py pick the same
# one: --phoenix, $CINDER_PHOENIX, the last install (linux.json, then install.conf), the folder the
# installer downloads to, then a search for the newest binary (whole seconds, ties by path). Discord's own
# package (make_fixtures.py official_phoenix) goes before the last two, always with the build its next start runs.
# patcher/tests/test_linux_install.py and test_linux_official.py check linux.py on the same layouts.
pk=.config/discord/phoenix-2.0.101989
sed '$d' "$script" >"$out/install-lib.sh"
# (not under Git Bash: Python names the paths with backslashes there, so they never compare equal)
case $(uname -s) in MINGW* | MSYS* | CYGWIN*) sv_list= ;; *) sv_list=1 ;; esac
[ -n "$sv_list" ] && for sv in home-linux-several:Downloads/phoenix-y home-linux-several-owned:.local/opt/cinder-phoenix \
          home-linux-several-last:Applications/discord-phoenix \
          home-linux-official-found:$pk home-linux-official-last:$pk home-linux-official-deleted:$pk \
          home-linux-official-garbled:$pk home-linux-official-half:$pk home-linux-official-electron:Downloads/phoenix-y \
          home-linux-official-table:Downloads/phoenix-y \
          home-linux-official-channels:.config/discordcanary/phoenix-2.0.101989 \
          home-linux-official-canary:.config/discordcanary/phoenix-2.0.101989; do
   sv_h="$fix/${sv%%:*}"
   sv_want="$sv_h/${sv#*:}/bin/discord-phoenix"
   sv_sh=$(env -u CINDER_PHOENIX -u CINDER_DATA_DIR -u XDG_DATA_HOME -u XDG_CONFIG_HOME CINDER_TEST_OS=linux CINDER_TEST_ARCH=x86_64 CINDER_TEST_HOME="$sv_h" sh -c '
      . "$1"; dry_run=1 phoenix_arg= dir_arg= log=/dev/null verbose=; detect_system; find_phoenix; printf "%s" "$phx"' sh "$out/install-lib.sh" 2>&1)
   sv_py=$(env -u CINDER_PHOENIX -u XDG_DATA_HOME -u XDG_CONFIG_HOME HOME="$sv_h" CINDER_DATA_DIR="$sv_h/.local/share/cinder" python3 -c '
import sys; sys.path.insert(0, sys.argv[1]); import linux
print(linux.choose_phoenix(None, linux.data_dir())[0])' "$here/../../patcher" 2>/dev/null)
   if [ "$sv_sh" = "$sv_want" ] && [ "$sv_py" = "$sv_want" ]; then printf 'ok    %-26s both pick %s\n' "${sv%%:*}" "${sv#*:}"
   else printf 'FAIL  %-26s want %s; install.sh: %s; linux.py: %s\n' "${sv%%:*}" "$sv_want" "$sv_sh" "$sv_py"; fail=$((fail + 1)); fi
done

# Discord's own package: that copy is used and nothing else is downloaded, by the version that Discord gives it.
run linux-package         linux x86_64  home-linux-package    0 --yes --verbose
has linux-package "2.0.101989"
has linux-package "from Discord's own package, which keeps it up to date"
lacks linux-package "not installed by this script"
lacks linux-package "download Discord's new desktop app"
has linux-package "open whenever you open Discord"
run linux-package-folder  linux x86_64  home-linux-package    0 --yes --verbose --phoenix "$fix/home-linux-package/.config/discord"
has linux-package-folder "discord/phoenix-2.0.101989/bin/discord-phoenix (from Discord's own package"
# Discord has not finished downloading it: no second copy beside it, unless a channel is named.
run linux-package-half    linux x86_64  home-linux-package-half 1 --yes
has linux-package-half "Discord has not finished downloading its new app"
run linux-package-own     linux x86_64  home-linux-package-half 0 --yes --channel stable
has linux-package-own "download Discord's new desktop app"

# Discord stops a build 14 days after it was made: a release whose tested build has ended installs Discord's newest.
CINDER_TEST_NOW=$(($(date +%s) + 20 * 86400)); export CINDER_TEST_NOW
lrun linux-pin-ended      linux x86_64  home-linux-empty      0 --yes
unset CINDER_TEST_NOW
has linux-pin-ended "Phoenix 2.0.101652 has ended: not offered"
has linux-pin-ended "Phoenix build: Latest stable: Phoenix 2.0.101700"

# Paused, and a release now supports the build: the pause goes with the new release's install, not
# before it (a failed download would leave the old Cinder running unpaused on that build).
lrun linux-paused-check   linux x86_64  home-linux-paused     0 --check-update
has linux-paused-check "is supported by Cinder 0.9.0"
# The update asks first; a dry run says so and goes on.
has linux-paused-check "would ask: Update Cinder to 0.9.0 for Discord 2.0.20261218000000? (dry run: taking yes)"
before linux-paused-check "would ask: Update Cinder" "Updating Cinder"
before linux-paused-check "would save" "would run: rm -f $log_fix/home-linux-paused/.local/share/cinder/paused"
# A release install that updates itself (app/patcher/linux_update.py): from the launcher (--gui)
# install.sh never installs; the launcher's updater does (docs/updater.md, Linux). This Cinder
# (0.8.1) supports the build (the release says 0.8.0 or newer): the pause goes, nothing is asked.
for su in home-linux-paused-su home-linux-paused-su-old; do
   cp -R "$fix/home-linux-paused" "$out/$su"
   mkdir -p "$out/$su/.local/share/cinder/app/patcher" && printf '' >"$out/$su/.local/share/cinder/app/patcher/linux_update.py"
done
lrun linux-selfupdate-gui linux x86_64 home-linux-paused-su 0 --check-update --gui --verbose
has linux-selfupdate-gui "the launcher's updater installs it"
lacks linux-selfupdate-gui "Updating Cinder"
has linux-selfupdate-gui "would run: rm -f $log_out/home-linux-paused-su/.local/share/cinder/paused"
lacks linux-selfupdate-gui "update-request.json"
# A Cinder newer than the release: nothing goes back to 0.9.0, whatever is asked for, and nothing is paused.
for nw in home-linux-installed home-macos-installed home-linux-paused-su; do
   nw_from=$fix/$nw nw_os=linux nw_arch=x86_64 nw_data=.local/share/cinder
   [ -d "$nw_from" ] || nw_from=$out/$nw   # one made above
   case $nw in *macos*) nw_os=macos nw_arch=arm64 nw_data="Library/Application Support/Cinder" ;; esac
   cp -R "$nw_from" "$out/newer-$nw"
   nw_conf="$out/newer-$nw/$nw_data/install.conf"
   sed 's/^version=.*/version=0.10.0+new/' "$nw_conf" >"$out/newer.conf" && mv "$out/newer.conf" "$nw_conf"
   run "newer-update-$nw" $nw_os $nw_arch "newer-$nw" 0 --update
   run "newer-check-$nw" $nw_os $nw_arch "newer-$nw" 0 --check-update --gui
   run "newer-repair-$nw" $nw_os $nw_arch "newer-$nw" 1 --repair --yes
   run "newer-install-$nw" $nw_os $nw_arch "newer-$nw" 1 --yes
   for nw_run in update check repair install; do
      has "newer-$nw_run-$nw" "Cinder 0.10.0+new is installed"
      lacks "newer-$nw_run-$nw" "Download Cinder"
      lacks "newer-$nw_run-$nw" "Cinder is paused for"
   done
done
# A Cinder older than the build needs (0.7.0 < 0.8.0): paused for it, and the updater is asked.
sed 's/^version=.*/version=0.7.0+old/' "$out/home-linux-paused-su-old/.local/share/cinder/install.conf" >"$out/su.conf" &&
   mv "$out/su.conf" "$out/home-linux-paused-su-old/.local/share/cinder/install.conf"
su_data="$out/home-linux-paused-su-old/.local/share/cinder"
lrun linux-selfupdate-old linux x86_64 home-linux-paused-su-old 0 --check-update --gui --verbose
has linux-selfupdate-old "paused until the launcher's updater installs it"
has linux-selfupdate-old "would write $log_out/home-linux-paused-su-old/.local/share/cinder/update-request.json"
# for that release and exactly its build (the updater installs no other one with this request)
has linux-selfupdate-old '"action": "install", "at": '
has linux-selfupdate-old '"version": "0.9.0", "build": "0.9.0+fake"}'
lacks linux-selfupdate-old "would ask"   # (automatic: nobody chose anything)
lacks linux-selfupdate-old "Updating Cinder"
# asked first in notify, and with settings that say nothing (a dry run takes yes)
su_n=0
for su in '{"updates": "notify"}' '{"updates": "sometimes"}' '{"updates": "au' '[]' ''; do
   su_n=$((su_n + 1))
   printf '%s' "$su" >"$su_data/launcher.json"
   lrun linux-selfupdate-ask-$su_n linux x86_64 home-linux-paused-su-old 0 --check-update --gui --verbose
   has linux-selfupdate-ask-$su_n "would ask: Update Cinder to 0.9.0 for Discord"
   before linux-selfupdate-ask-$su_n "would ask: Update Cinder to 0.9.0" "asking the updater:"
done
for su in '{"updates": "auto"}' '{"update_base": "https://example.com"}'; do
   su_n=$((su_n + 1))
   printf '%s' "$su" >"$su_data/launcher.json"
   lrun linux-selfupdate-auto-$su_n linux x86_64 home-linux-paused-su-old 0 --check-update --gui --verbose
   lacks linux-selfupdate-auto-$su_n "would ask"
   has linux-selfupdate-auto-$su_n "asking the updater:"
done
printf '{"updates":\n "off"}' >"$su_data/launcher.json"
lrun linux-selfupdate-off linux x86_64 home-linux-paused-su-old 0 --check-update --gui --verbose
has linux-selfupdate-off "Cinder updates are off"
lacks linux-selfupdate-off "asking the updater:"
# The pause is the `paused` file alone (the launcher reads it at every start); install.conf no longer
# carries a copy, and the line older scripts wrote is not what tells (home-linux-paused-file has none).
lrun linux-paused-file    linux x86_64  home-linux-paused-file 0 --check-update --verbose
has linux-paused-file "paused for     Discord 2.0.20261218000000"
has linux-paused-file "would run: rm -f $log_fix/home-linux-paused-file/.local/share/cinder/paused"
before linux-paused-file "would save" "would run: rm -f $log_fix/home-linux-paused-file/.local/share/cinder/paused"
for pf_run in linux-paused-check linux-paused-file; do
   if grep "would set in" "$out/$pf_run.sh.txt" | grep -q " paused "; then
      printf 'FAIL  %-26s writes paused into install.conf\n' "$pf_run"; fail=$((fail + 1))
   else printf 'ok    %-26s no paused in install.conf\n' "$pf_run"; fi
done
# For real (the script's functions, sourced): pausing writes the file only, lifting the pause removes
# it, and the next install.conf write drops the line older scripts kept there. A line with no file
# (a checkout install removed the file) is not a pause, as the launcher never saw one.
if [ "$(uname -s)" = Linux ]; then
   pu="$out/unit-paused"; mkdir -p "$pu/work"
   sed '$d' "$script" >"$out/install-lib.sh"
   printf 'version=0.8.1\npaused=2.0.1\n' >"$pu/install.conf"
   pu_got=$(sh -c '
      . "$1"
      os=linux dry_run= verbose= work=$2/work log=$2/work/log state_dir=$2 conf=$2/install.conf phx=
      read_paused; printf "legacy only: [%s]\n" "$paused_build"
      pause_for 2.0.7; read_paused; printf "paused: [%s] conf: [%s]\n" "$paused_build" "$(grep -c "^paused=" "$conf")"
      unpause; read_paused; printf "unpaused: [%s] file: [%s]\n" "$paused_build" "$(ls "$2" | grep -c "^paused$")"
   ' sh "$out/install-lib.sh" "$pu" 2>&1)
   pu_want='legacy only: []
paused: [2.0.7] conf: [0]
unpaused: [] file: [0]'
   if [ "$pu_got" = "$pu_want" ]; then printf 'ok    %-26s one place: the paused file\n' unit-paused
   else printf 'FAIL  %-26s got: %s\n' unit-paused "$pu_got"; fail=$((fail + 1)); fi
   # install.conf and the saved install.sh are whole at any time: with a full disk (a cat that stops halfway) the old ones
   # stay, and another process that writes one in the middle of it (a mv that does so first) takes nothing away.
   wh="$out/unit-whole"; mkdir -p "$wh/work" "$wh/data"
   printf 'version=1\nphoenix_owned=/opt/a b\npaused=2.0.1\nmode=replace' >"$wh/data/install.conf"
   wh_got=$(sh -c '
      . "$1"
      os=linux dry_run= verbose= work=$2/work log=$2/work/log state_dir=$2/data conf=$2/data/install.conf
      show() { echo "$1: $(tr "\n" " " <"$conf")"; }
      conf_set version 2 skipped ""; show set
      ( cat() { head -c 5; return 1; }; conf_set version 3 || echo "said so"; echo new | put_whole "$state_dir/install.sh" || echo "said so" ); show full
      ( mv() { if [ -z "${in_mv:-}" ]; then in_mv=1; conf_set seen yes; fi; command mv "$@"; }; conf_set version 4 ); show two
      ls -A "$state_dir"
   ' sh "$out/install-lib.sh" "$wh" 2>&1)
   wh_want='set: phoenix_owned=/opt/a b mode=replace version=2 skipped= 
said so
said so
full: phoenix_owned=/opt/a b mode=replace version=2 skipped= 
two: phoenix_owned=/opt/a b mode=replace skipped= version=4 
install.conf'
   if [ "$wh_got" = "$wh_want" ]; then printf 'ok    %-26s a full disk or a second writer leaves no half file\n' unit-whole
   else printf 'FAIL  %-26s got: %s\n' unit-whole "$wh_got"; fail=$((fail + 1)); fi
fi

# check_run_update for real (the script's functions, sourced, do_install stubbed): only a yes
# installs. No terminal, no --gui and no --yes: no way to ask, nothing installed. --yes without
# --gui: the user's yes. --gui with no window to ask with (no display): nothing installed. Not
# updated while only the new release supports the build: paused for it. A manifest version that is
# not one never reaches a window.
sed '$d' "$script" >"$out/install-lib.sh"
# Only these programs: another `cinder` or a zenity on the computer the test runs on would change the texts.
au_bin=$out/unit-bin; mkdir -p "$au_bin"
for p in awk sed grep cut head tail tr sort cat; do
   printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v "$p")" >"$au_bin/$p"
   chmod +x "$au_bin/$p"
done
au_got=$(sh -c '
   . "$1"
   do_install() { echo INSTALLED; }
   gui_note() { echo "NOTE: $1"; }
   pause_for() { echo "PAUSED $1"; }
   os=linux dry_run= verbose= state_dir=/x release=0.9.0 offered= target=2.0.7 DISPLAY= WAYLAND_DISPLAY=
   installed_version=0.8.1+abc cp_cinder= paused_build= home=/h bindir=/h/.local/bin PATH=$2:/h/.local/bin
   tty_in= gui= yes= check_run_update; echo "--"
   tty_in= gui= yes=1 check_run_update; echo "--"
   tty_in= gui=1 yes=1 check_run_update; echo "--"
   cp_cinder=0.9.0 tty_in= gui= yes= check_run_update; echo "--"
   release="0.9.0\" & x" tty_in= gui= yes=1 check_run_update
' sh "$out/install-lib.sh" "$au_bin" 2>&1)
au_want='Not updated. To update: cinder --update
--
Updating Cinder and preparing Discord 2.0.7...
INSTALLED
--
Not updated. To update: cinder --update
NOTE: A Cinder update for this Discord build is available but was not installed. Run the Cinder installer with --update to install it.
--
PAUSED 2.0.7
Not updated. To update: cinder --update
--
The manifest'"'"'s version is not a version; not updated.'
if [ "$au_got" = "$au_want" ]; then printf 'ok    %-26s an update installs only after a yes\n' unit-ask-update
else printf 'FAIL  %-26s got: %s\n' unit-ask-update "$au_got"; fail=$((fail + 1)); fi

# Installed without this script; a base from the environment is not saved; macOS asking for the OK.
run macos-gui             macos arm64   home-macos-gui        0 --yes --verbose
has macos-gui "0.8.0 (not installed by this script)"
run linux-gui             linux x86_64  home-linux-gui        0 --yes --verbose
has linux-gui "0.8.0 (not installed by this script)"
has linux-verbose "CINDER_BASE_URL, for this run only (not saved)"
has linux-verbose "base_url  discord_build"
with_env CINDER_TEST_WAIT=3 run macos-wait macos arm64 home-macos-empty 0 --yes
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
PATH=$nd_path
with_env CINDER_TEST_NO_DECODER=1 run linux-no-decoder linux x86_64 home-linux-empty 0 --yes --verbose
has linux-no-decoder "with Python's brotli module"
has linux-no-decoder "Set up Discord's new app"
lacks linux-no-decoder "could not be unpacked"
# ...and without the module too: a real run fetches it, a dry run only says so and goes on.
with_env CINDER_TEST_NO_DECODER=1 CINDER_TEST_PY_BROTLI=0 run linux-no-brotli linux x86_64 home-linux-empty 0 --yes --verbose
has linux-no-brotli "would fetch the brotli module from PyPI into a temporary folder"
before linux-no-brotli "Cinder will" "would fetch the brotli module"   # (what the system lacks comes after the plan)
has linux-no-brotli "Set up Discord's new app"
lacks linux-no-brotli "setting up a Python venv"
# ...also when python3 has the module at first and no longer later: a venv that is there is a real
# install's, and a dry run neither runs nor deletes it.
np_real=$(command -v python3)
for np_n in 1 2 3; do
   np_home=$out/home-linux-venv-$np_n np_bin=$out/npbin-$np_n
   np_venv=$np_home/.local/share/cinder/.brotli-venv
   mkdir -p "$np_venv/bin" "$np_bin"
   echo 0 >"$np_bin/probes"
   printf '#!/bin/sh\necho used >>"%s/marker"\n' "$np_venv" >"$np_venv/bin/python"
   printf '#!/bin/sh\ncase "$*" in "-c "*"; import brotli")\n   n=$(($(cat "%s/probes") + 1))\n   echo $n >"%s/probes"\n   [ $n -le %s ]; exit ;;\nesac\nexec "%s" "$@"\n' \
      "$np_bin" "$np_bin" "$np_n" "$np_real" >"$np_bin/python3"
   chmod +x "$np_venv/bin/python" "$np_bin/python3"
   echo untouched >"$np_venv/marker"
   np_want=0; [ "$np_n" = 3 ] && np_want=1      # gone right before the unpacking: that step fails
   with_env CINDER_TEST_NO_DECODER=1 PATH="$(cd "$np_bin" && pwd):$PATH" \
      run linux-brotli-gone-$np_n linux x86_64 home-linux-venv-$np_n $np_want --yes --verbose
   lacks linux-brotli-gone-$np_n "setting up a Python venv"
   if [ "$(cat "$np_venv/marker" 2>/dev/null)" = untouched ]; then echo "ok    linux-brotli-gone-$np_n     the venv is untouched"
   else echo "FAIL  linux-brotli-gone-$np_n     the venv was used or deleted"; fail=$((fail + 1)); fi
done

# A dry run downloads for real: it says what, and how much, before it starts.
has linux-no-phoenix "Dry run: this downloads Cinder ("
has linux-no-phoenix ") and Discord's app ("
has linux-no-phoenix "into a temporary folder,"
has linux-alongside "Dry run: this downloads Cinder ("
lacks linux-alongside "and Discord's app ("
has macos-no-phoenix ") and Discord's app ("
has linux-update "Dry run: this downloads Cinder ("
lacks linux-uninstall "Dry run: this downloads"

# tar failing while it unpacks Discord's package (a full disk): the step fails, even though the
# decoder finished. A stand-in tar fails only on the package's extract (--strip-components), after
# writing what it could (here: all of it, so only tar's status tells).
mkdir -p "$out/tarbin"
cat >"$out/tarbin/tar" <<TEOF
#!/bin/sh
case "\$*" in *--strip-components*) "$(command -v tar)" "\$@"; echo "tar: write error: No space left on device" >&2; exit 2 ;; esac
exec "$(command -v tar)" "\$@"
TEOF
chmod +x "$out/tarbin/tar"
with_env PATH="$(cd "$out/tarbin" && pwd):$PATH" run linux-tar-fails linux x86_64 home-linux-empty 1 --yes
has linux-tar-fails "Set up Discord's new app failed"
lacks linux-tar-fails "no Phoenix binary in the package"

# cinder-scan cannot run where install.sh unpacks the bundle: a /tmp mounted noexec runs nothing in
# it, whatever the file's mode, and Git Bash gives it no x bit. The bundle is checked by its files and
# ELF header, not by `[ -x ]`; linux.py makes the copy in <data>/app executable and runs that one.
# Here a stand-in tar takes the x bit off what it unpacks into the bundle.
mkdir -p "$out/nxtarbin"
{ printf '#!/bin/sh\n'; printf 'real=%s\n' "'$(command -v tar)'"; cat <<'TEOF'
"$real" "$@" || exit
case " $* " in
   *" -xzf "*) while [ $# -gt 1 ]; do [ "$1" = -C ] && find "$2" -type f -exec chmod a-x {} +; shift; done ;;
esac
exit 0
TEOF
} >"$out/nxtarbin/tar"
chmod +x "$out/nxtarbin/tar"
with_env PATH="$(cd "$out/nxtarbin" && pwd):$PATH" run linux-scan-no-x-bit linux x86_64 home-linux-phoenix 0 --yes --mode alongside --phoenix "$own_phx"
lacks linux-scan-no-x-bit "bundle is incomplete"

# The same for real (Linux, with a C compiler): install.sh's linux_unpack and linux_install (sourced)
# with the real patcher, a stand-in cinder-scan (an ELF, as the real one; it finds nothing) and a
# made-up home, in a temp folder that is noexec (a tmpfs in a user namespace, where the system
# allows one) or whose tar takes the x bit off. Then the install's own scan runs the copy in <data>/app.
if [ "$(uname -s)" = Linux ] && command -v cc >/dev/null 2>&1; then
   nx="$out/noexec"; mkdir -p "$nx/b/patcher" "$nx/tmp"
   cat >"$nx/scan.c" <<'CEOF'
#include <stdio.h>
#include <string.h>
int main(int c, char **v) {
   const char *out = 0, *errs = 0, *sha = "";
   for (int i = 1; i + 1 < c; i++) {
      if (!strcmp(v[i], "--out")) out = v[i + 1];
      else if (!strcmp(v[i], "--errors")) errs = v[i + 1];
      else if (!strcmp(v[i], "--sha256")) sha = v[i + 1];
   }
   FILE *f;
   if (!out || !errs || !(f = fopen(out, "w"))) return 2;
   fprintf(f, "{\"version\": \"linux-%.12s\", \"symbols\": {}, \"fields\": {}}\n", sha);
   fclose(f);
   if (!(f = fopen(errs, "w"))) return 2;
   fputs("[]\n", f);
   fclose(f);
   puts("{\"names\": []}");
   return 0;
}
CEOF
   cc -o "$nx/b/cinder-scan" "$nx/scan.c"
   cp "$here/../../patcher/"*.py "$nx/b/patcher/"
   cp "$fix/home-linux-phoenix/Applications/discord-phoenix/bin/discord-phoenix" "$nx/b/libcinder.so"
   printf '0.9.0+noexec\n' >"$nx/b/VERSION"
   (cd "$nx/b" && tar -czf "$nx/bundle.tar.gz" libcinder.so cinder-scan VERSION patcher)
   sed '$d' "$script" >"$out/install-lib.sh"
   # nx_install NAME [PREFIX...]: a real install from the bundle in home NAME, its temp folder in
   # $nx/tmp; PREFIX runs the shell (the user namespace)
   nx_install() {
      nx_n=$1; shift
      nh="$nx/home-$nx_n"; mkdir -p "$nh"; cp -R "$fix/home-linux-phoenix/Applications" "$nh/"
      env -u CINDER_DATA_DIR -u XDG_DATA_HOME -u XDG_CONFIG_HOME -u CINDER_SCAN -u DBUS_SESSION_BUS_ADDRESS \
         -u DISPLAY -u WAYLAND_DISPLAY HOME="$nh" PATH="$nx_path" "$@" sh -c '
         . "$1"
         os=linux dry_run= verbose= mode=alongside main_file=$2 state_dir=$3/.local/share/cinder
         work=$(mktemp -d "$4/cinder-install.XXXXXX") log=$work/log
         phx=$3/Applications/discord-phoenix/bin/discord-phoenix
         fail_step() { :; }
         linux_unpack && { [ -x "$work/bundle/cinder-scan" ] && echo "bundle scanner: runs" || echo "bundle scanner: cannot run"; } &&
            linux_install
         rc=$?; cat "$log"; exit $rc' sh "$out/install-lib.sh" "$nx/bundle.tar.gz" "$nh" "$nx/tmp" >"$out/$nx_n.txt" 2>&1
      nx_rc=$?
      nd="$nh/.local/share/cinder"
      if [ "$nx_rc" = 0 ] && grep -q "bundle scanner: cannot run" "$out/$nx_n.txt" && [ -x "$nd/app/cinder-scan" ] &&
         [ -f "$nd/runtime/vp-symbols.json" ]; then
         printf 'ok    %-26s installed and scanned from <data>/app\n' "$nx_n"
      else printf 'FAIL  %-26s exit %s, see %s\n' "$nx_n" "$nx_rc" "$out/$nx_n.txt"; fail=$((fail + 1)); fi
   }
   nx_path=$(cd "$out/nxtarbin" && pwd):$PATH nx_install linux-real-scan-no-x-bit
   # A real noexec mount: a tmpfs mounted in a user namespace (mount(8) wants root there), the install
   # then run as this user again in a nested one. Needs unprivileged user namespaces (often off on CI).
   printf '%s\n' 'd=$1; shift' 'mount -t tmpfs -o noexec,size=64m cinder-noexec "$d" || exit 99' \
      'exec unshare --user --map-user="$NX_UID" --map-group="$NX_GID" "$@"' >"$nx/mount.sh"
   export NX_UID="$(id -u)" NX_GID="$(id -g)"
   nx_ns="unshare --user --map-root-user --mount sh $nx/mount.sh $nx/tmp"
   if $nx_ns sh -c 'cp "$1" "$2/x" && chmod 755 "$2/x" && { "$2/x" 2>/dev/null; [ $? = 126 ]; }' sh "$nx/b/cinder-scan" "$nx/tmp" 2>/dev/null; then
      nx_path=$PATH nx_install linux-real-scan-noexec-tmp $nx_ns
   else
      printf 'skip  %-26s no user namespace here to mount a noexec tmpfs\n' linux-real-scan-noexec-tmp
   fi
fi

# A real (not dry) --uninstall in a made-up home (Linux only): a line of installer-undo that cannot
# be undone stays in it, with its backup; the ones that worked go. linux.py is a stand-in.
if [ "$(uname -s)" = Linux ]; then
   uh="$out/home-real-undo"; ud="$uh/.local/share/cinder"
   mkdir -p "$uh/.local/bin" "$ud/app/patcher" "$ud/backup/bin"
   printf 'version=0.8.1+old\nmode=replace\n' >"$ud/install.conf"
   : >"$ud/app/patcher/linux.py"
   printf '#!/bin/sh\n# cinder-install\n' >"$uh/.local/bin/discord"
   printf "#!/bin/sh\n# the user's own\n" >"$ud/backup/bin/discord"
   : >"$uh/not-a-folder"
   printf 'remove\t%s\tcinder-install\nrestore\t%s\t%s\n' "$uh/.local/bin/discord" "$ud/backup/bin/discord" "$uh/not-a-folder/discord" >"$ud/installer-undo"
   env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$uh" CINDER_TEST_HOME="$uh" sh "$script" --uninstall --yes >"$out/linux-real-undo.sh.txt" 2>&1
   if [ ! -e "$uh/.local/bin/discord" ] && [ -f "$ud/backup/bin/discord" ] &&
      [ "$(cat "$ud/installer-undo" 2>/dev/null)" = "$(printf 'restore\t%s\t%s' "$ud/backup/bin/discord" "$uh/not-a-folder/discord")" ]; then
      printf 'ok    %-26s keeps what it could not undo\n' linux-real-undo
   else printf 'FAIL  %-26s installer-undo or its backup lost, see %s\n' linux-real-undo "$out/linux-real-undo.sh.txt"; fail=$((fail + 1)); fi
   # ... and says so where the user sees it, not only in the step's log
   has linux-real-undo "could not put back everything the installer changed"
fi

# ... with the script that can try again, and what is left to do
if sh "$here/test_uninstall_keeps.sh" >"$out/uninstall-keeps.txt" 2>&1; then printf 'ok    %-26s nothing goes before it is put back\n' uninstall-keeps
else printf 'FAIL  %-26s see %s\n' uninstall-keeps "$out/uninstall-keeps.txt"; fail=$((fail + 1)); fi

# A remove that fails keeps the restore that goes with it, in linux_mode's real order (the restore of
# the user's own `discord` first, then the remove of Cinder's; undone last line first). Here the
# remove fails (a read-only bin folder): the restore must not count as done because "something is
# there", or its line goes and the user's command only survives in backup/. linux.py the same
# (test_linux_install.py test_failed_remove_keeps_its_restore).
if [ "$(uname -s)" = Linux ] && [ "$(id -u)" != 0 ]; then
   oh="$out/home-real-undo-order"; od="$oh/.local/share/cinder"
   mkdir -p "$oh/.local/bin" "$od/app/patcher" "$od/backup/bin"
   printf 'version=0.8.1+old\nmode=replace\n' >"$od/install.conf"
   : >"$od/app/patcher/linux.py"
   printf '#!/bin/sh\n# cinder-install\n' >"$oh/.local/bin/discord"
   printf "#!/bin/sh\n# the user's own\n" >"$od/backup/bin/discord"
   ou_lines=$(printf 'restore\t%s\t%s\nremove\t%s\tcinder-install' "$od/backup/bin/discord" "$oh/.local/bin/discord" "$oh/.local/bin/discord")
   printf '%s\n' "$ou_lines" >"$od/installer-undo"
   chmod a-w "$oh/.local/bin"
   env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$oh" CINDER_TEST_HOME="$oh" sh "$script" --uninstall --yes >"$out/linux-real-undo-order.sh.txt" 2>&1
   chmod u+w "$oh/.local/bin"
   if [ "$(cat "$od/installer-undo" 2>/dev/null)" = "$ou_lines" ] && [ -f "$od/backup/bin/discord" ]; then
      printf 'ok    %-26s a failed remove keeps its restore\n' linux-real-undo-order
   else printf 'FAIL  %-26s installer-undo now: %s\n' linux-real-undo-order "$(cat "$od/installer-undo" 2>/dev/null | tr '\t\n' ' |')"; fail=$((fail + 1)); fi
fi

# The undo rules for links, the same cases as patcher/tests/test_linux_install.py (test_undo_links): the installer
# writes files, never links, so a link in the place of its `discord` is somebody's and stays, whatever its text or
# its target holds, as does a file without the marker. A restore treats a link, dangling or not, as there.
if [ "$(uname -s)" = Linux ]; then
   ul_bad=
   for ul_there in ours marker-in-text to-marker their-file; do
      for ul_saved in link file; do
         lh="$out/home-real-undo-links-$ul_there-$ul_saved"; ld="$lh/.local/share/cinder"; lc="$lh/.local/bin/discord"; lb="$ld/backup/bin/discord"
         mkdir -p "$lh/.local/bin" "$ld/app/patcher" "$ld/backup/bin"
         printf 'version=0.8.1+old\nmode=replace\n' >"$ld/install.conf"
         : >"$ld/app/patcher/linux.py"
         if [ "$ul_saved" = link ]; then ln -s "$lh/gone/original" "$lb"; else printf '# the user own\n' >"$lb"; fi
         case $ul_there in
            ours) printf '# cinder-install\n' >"$lc" ;;
            marker-in-text) ln -s "$lh/gone/cinder-install-wrapper" "$lc" ;;
            to-marker) printf '# cinder-install\n' >"$lh/their-copy"; ln -s "$lh/their-copy" "$lc" ;;
            their-file) printf '# newer\n' >"$lc" ;;
         esac
         ul_was=$(readlink "$lc" || cat "$lc")
         printf 'restore\t%s\t%s\nremove\t%s\tcinder-install\n' "$lb" "$lc" "$lc" >"$ld/installer-undo"
         env -u CINDER_DATA_DIR -u XDG_DATA_HOME HOME="$lh" CINDER_TEST_HOME="$lh" sh "$script" --uninstall --yes >"$out/linux-real-undo-links.sh.txt" 2>&1
         if [ "$ul_there" = ours ]; then
            if [ "$ul_saved" = link ]; then ul_want=$lh/gone/original; else ul_want='# the user own'; fi
            [ ! -e "$ld/installer-undo" ] && [ ! -L "$lb" ] && [ ! -e "$lb" ]
         else
            ul_want=$ul_was
            [ -e "$ld/installer-undo" ] && { [ -L "$lb" ] || [ -f "$lb" ]; }
         fi && [ "$(readlink "$lc" || cat "$lc")" = "$ul_want" ] || ul_bad="$ul_bad $ul_there-$ul_saved"
      done
   done
   if [ -z "$ul_bad" ]; then printf 'ok    %-26s links undone by the same rules as linux.py\n' linux-real-undo-links
   else printf 'FAIL  %-26s wrong:%s, see %s\n' linux-real-undo-links "$ul_bad" "$out/linux-real-undo-links.sh.txt"; fail=$((fail + 1)); fi
fi

# install_phoenix for real (Linux; the script's functions, sourced): Discord's package is unpacked
# next to its target, so the swap is a rename on one filesystem, not a copy out of the temp folder.
if [ "$(uname -s)" = Linux ]; then
   ph="$out/home-real-phoenix"; mkdir -p "$ph" "$out/unit-work" "$out/ctarbin"
   cat >"$out/ctarbin/tar" <<TEOF
#!/bin/sh
printf '%s\n' "\$*" >>"$out/unit-work/tar-args"
exec "$(command -v tar)" "\$@"
TEOF
   chmod +x "$out/ctarbin/tar"
   sed '$d' "$script" >"$out/install-lib.sh"
   pkg=$(find "$fix/fixtures" -path '*/linux/x64/2.0.101652/full.distro' | head -n 1)
   PATH=$(cd "$out/ctarbin" && pwd):$PATH sh -c '
      . "$1"
      os=linux dry_run= verbose= work=$2 log=$2/log dir_arg=$3/opt/cinder-phoenix phx_owned= prev_owned=
      owned_default=$dir_arg pick_version=2.0.101652 pick_channel= c_dim= c_reset=
      install_phoenix "$4"' sh "$out/install-lib.sh" "$out/unit-work" "$ph" "$pkg" >"$out/linux-real-phoenix.sh.txt" 2>&1
   rp_rc=$?
   rp_c=$(sed -n 's/.* -C \([^ ]*\) .*/\1/p' "$out/unit-work/tar-args" 2>/dev/null | head -n 1)
   if [ "$rp_rc" = 0 ] && [ -x "$ph/opt/cinder-phoenix/bin/discord-phoenix" ] && [ -f "$ph/opt/cinder-phoenix/.cinder-phoenix" ] &&
      [ "$(dirname "$rp_c")" = "$ph/opt" ] && [ "$(ls -A "$ph/opt")" = cinder-phoenix ]; then
      printf 'ok    %-26s unpacked next to the target (%s)\n' linux-real-phoenix "$rp_c"
   else printf 'FAIL  %-26s exit %s, unpacked in %s, see %s\n' linux-real-phoenix "$rp_rc" "$rp_c" "$out/linux-real-phoenix.sh.txt"; fail=$((fail + 1)); fi
fi

# Discord's package (336 MB) is downloaded next to its target too, not into the temp folder (often RAM
# and small): a hidden file, deleted once the app is in, and kept for the next run when the step fails. For real
# (Linux; sourced, with a stand-in fetch that copies the fixture package and notes where it went).
if [ "$(uname -s)" = Linux ]; then
   pkg=$(find "$fix/fixtures" -path '*/linux/x64/2.0.101652/full.distro' | head -n 1)
   printf 'not a brotli stream\n' >"$out/bad.distro"
   # rd_run NAME PACKAGE: get_phoenix in a fresh home ($out/home-NAME), the run's exit code in rd_rc
   rd_run() {
      rd_h="$out/home-$1"; mkdir -p "$rd_h/work"
      sh -c '
         . "$1"
         rd_h=$3 rd_pkg=$4
         fetch() { printf "%s\n" "$2" >"$rd_h/fetch-dest"; cp "$rd_pkg" "$2"; }
         os=linux dry_run= verbose= work=$3/work log=$3/log dir_arg=$3/opt/cinder-phoenix phx_owned= prev_owned=
         owned_default=$dir_arg pick_version=2.0.101652 pick_channel= pick_url=https://stable.dl2.discordapp.net/distro/phoenix/x
         pick_sha=$(sha256sum "$4" | cut -d" " -f1) pick_size=$(wc -c <"$4" | tr -d " ") sha_cmd=sha256sum
         plan_drawn= prog_watch= scan_on= win_on= steps=0 g_spin="- +" c_dim= c_reset=
         trap cleanup EXIT
         step "Download"; step "Set up"
         get_phoenix 1 2' sh "$out/install-lib.sh" "$out/x" "$rd_h" "$2" >"$out/linux-$1.sh.txt" 2>&1
      rd_rc=$?
   }
   rd_run real-download "$pkg"
   if [ "$rd_rc" = 0 ] && [ "$(cat "$rd_h/fetch-dest" 2>/dev/null)" = "$rd_h/opt/.cinder-phoenix.cinder-part-$(sha256sum "$pkg" | cut -c1-12)" ] &&
      [ -x "$rd_h/opt/cinder-phoenix/bin/discord-phoenix" ] && [ "$(ls -A "$rd_h/opt")" = cinder-phoenix ]; then
      printf 'ok    %-26s downloaded next to the target, then deleted\n' linux-real-download
   else printf 'FAIL  %-26s exit %s, downloaded to %s, left %s, see %s\n' linux-real-download "$rd_rc" \
      "$(cat "$rd_h/fetch-dest" 2>/dev/null)" "$(ls -A "$rd_h/opt" 2>/dev/null | tr '\n' ' ')" "$out/linux-real-download.sh.txt"; fail=$((fail + 1)); fi
   rd_run real-download-bad "$out/bad.distro"
   if [ "$rd_rc" = 1 ] && [ "$(ls -A "$rd_h/opt" 2>/dev/null)" = ".cinder-phoenix.cinder-part-$(sha256sum "$out/bad.distro" | cut -c1-12)" ]; then
      printf 'ok    %-26s a failed unpack leaves only the package\n' linux-real-download-bad
   else printf 'FAIL  %-26s exit %s, left %s, see %s\n' linux-real-download-bad "$rd_rc" \
      "$(ls -A "$rd_h/opt" 2>/dev/null | tr '\n' ' ')" "$out/linux-real-download-bad.sh.txt"; fail=$((fail + 1)); fi
   # A run of an older installer that was killed (no cleanup) left its package and unpack folder: the next real run deletes
   # them; a dry run changes nothing outside its temp folder, so it leaves them.
   lo="$out/home-linux-leftover"; mkdir -p "$lo/.local/opt/.cinder-phoenix.cinder-new"
   : >"$lo/.local/opt/.cinder-phoenix.cinder-download"
   mkdir -p "$lo/.local/opt/.cinder-brotli.aB3xY9/bin" "$lo/.local/opt/.cinder-brotli.Zz1234/lib" "$lo/.local/opt/.cinder-brotli.mydata"
   : >"$lo/.local/opt/.cinder-brotli.aB3xY9/pyvenv.cfg"; echo mine >"$lo/.local/opt/.cinder-brotli.mydata/notes"
   run linux-leftover-dry linux x86_64 home-linux-leftover 0 --yes
   lo_dry=$(LC_ALL=C ls -A "$lo/.local/opt" | tr '\n' ' ')
   sh -c '. "$1"; os=linux dry_run= dir_arg= phx_owned= prev_owned= owned_default=$2/.local/opt/cinder-phoenix; phoenix_leftovers' \
      sh "$out/install-lib.sh" "$lo"
   if [ "$lo_dry" = ".cinder-brotli.Zz1234 .cinder-brotli.aB3xY9 .cinder-brotli.mydata .cinder-phoenix.cinder-download .cinder-phoenix.cinder-new " ] &&
      [ "$(ls -A "$lo/.local/opt")" = .cinder-brotli.mydata ]; then
      printf 'ok    %-26s a dry run keeps them, a real one deletes them\n' linux-leftover
   else printf 'FAIL  %-26s after the dry run: %s; after: %s\n' linux-leftover "$lo_dry" "$(ls -A "$lo/.local/opt" | tr '\n' ' ')"; fail=$((fail + 1)); fi
fi

# Too little room for Discord's app where it goes (a stand-in df: 1 MB free). A real run stops before
# downloading; a dry run says so and goes on.
mkdir -p "$out/dfbin"
printf '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted on\\nfake 100000 98976 1024 99%% /\\n"\n' >"$out/dfbin/df"
chmod +x "$out/dfbin/df"
dfpath=$(cd "$out/dfbin" && pwd):$PATH
with_env PATH="$dfpath" run linux-no-room linux x86_64 home-linux-empty 0 --yes
has linux-no-room "not enough free space for Discord's app in ~/.local/opt/cinder-phoenix: it needs about 8.0 MB, 1.0 MB is free"
has linux-no-room "(a real run would stop here)"
# (stands for the temporary folder too, where the dry run would unpack it)
has linux-no-room "this dry run leaves out Discord's app: it needs about 8.0 MB in "
lacks linux-no-room "and Discord's app ("
nr_out=$(PATH=$dfpath sh -c '. "$1"; os=linux dry_run= verbose= log=/dev/null home=/nonexistent dir_arg=$2/opt/cinder-phoenix phx_owned= prev_owned=
   pick_size=300000000 c_bad= c_reset= g_bad=x; phoenix_room; echo went on' sh "$out/install-lib.sh" "$out" 2>&1)
case $nr_out in
   *"not enough free space"*"it needs about 1.2 GB, 1.0 MB is free"*) case $nr_out in *"went on"*) nr_ok= ;; *) nr_ok=1 ;; esac ;;
   *) nr_ok= ;;
esac
if [ -n "$nr_ok" ]; then printf 'ok    %-26s a real run stops\n' linux-no-room-real
else printf 'FAIL  %-26s %s\n' linux-no-room-real "$nr_out"; fail=$((fail + 1)); fi
nr_out=$(sh -c '. "$1"; room_said 1660000 1621000; echo; room_said 1660000 1000000' sh "$out/install-lib.sh")
if [ "$nr_out" = "it needs about 1.7 GB, and 39.9 MB of that is missing
it needs about 1.7 GB, 1.0 GB is free" ]; then printf 'ok    %-26s never the same number twice\n' linux-no-room-numbers
else printf 'FAIL  %-26s %s\n' linux-no-room-numbers "$nr_out"; fail=$((fail + 1)); fi

# The swap of a downloaded Phoenix (install_phoenix, sourced; the unpack is a stand-in that copies a
# tree). A first rename that fails (the folder is a mount point: EBUSY) fails the step and leaves the
# old Phoenix as it was, not the new one moved inside it.
if [ "$(uname -s)" = Linux ]; then
   sw="$out/swap"; mkdir -p "$sw/work" "$sw/src-new/bin" "$sw/src-v1/bin" "$sw/src-appimage/usr/bin"
   elf=$fix/home-linux-phoenix/Applications/discord-phoenix/bin/discord-phoenix
   cp "$elf" "$sw/src-new/bin/discord-phoenix"
   cp "$elf" "$sw/src-v1/bin/DiscordDevelopment"; printf '{"version": 1}\n' >"$sw/src-v1/discord-packaging.json"
   cp "$elf" "$sw/src-appimage/usr/bin/discord-phoenix"
   # sw_run NAME TREE [mv-fails]: install_phoenix of TREE over $sw/NAME/opt/cinder-phoenix (an old one there)
   sw_run() {
      mkdir -p "$sw/$1/opt/cinder-phoenix/bin"
      cp "$elf" "$sw/$1/opt/cinder-phoenix/bin/discord-phoenix"; printf 'old\npinned\n' >"$sw/$1/opt/cinder-phoenix/.cinder-phoenix"
      sh -c '
         . "$1"
         src=$3
         unpack_phoenix() { mkdir -p "$2" && cp -R "$src/." "$2"; }
         if [ "$4" = mv-fails ]; then
            mv() { case $2 in *.cinder-old) echo "mv: cannot move: Device or resource busy" >&2; return 1 ;; esac; command mv "$@"; }
         fi
         os=linux dry_run= verbose= work=$2/work log=$2/log dir_arg=$2/opt/cinder-phoenix phx_owned= prev_owned=
         owned_default=$dir_arg pick_version=new pick_channel= c_dim= c_reset=
         install_phoenix "$2/pkg"' sh "$out/install-lib.sh" "$sw/$1" "$2" "${3:-}" >"$out/swap-$1.txt" 2>&1
      sw_rc=$?
   }
   sw_run busy "$sw/src-new" mv-fails
   if [ "$sw_rc" != 0 ] && [ "$(sed -n 1p "$sw/busy/opt/cinder-phoenix/.cinder-phoenix")" = old ] &&
      [ "$(LC_ALL=C ls -A "$sw/busy/opt/cinder-phoenix")" = "$(printf '.cinder-phoenix\nbin')" ] && [ "$(ls -A "$sw/busy/opt")" = cinder-phoenix ]; then
      printf 'ok    %-26s a failed first rename fails the step\n' swap-busy
   else printf 'FAIL  %-26s exit %s; in the folder: %s; next to it: %s\n' swap-busy "$sw_rc" \
      "$(ls -A "$sw/busy/opt/cinder-phoenix" | tr '\n' ' ')" "$(ls -A "$sw/busy/opt" | tr '\n' ' ')"; fail=$((fail + 1)); fi
   # A package whose binary is packaging version 1's bin/DiscordDevelopment is a Phoenix too.
   sw_run v1 "$sw/src-v1"
   if [ "$sw_rc" = 0 ] && [ -f "$sw/v1/opt/cinder-phoenix/bin/DiscordDevelopment" ]; then printf 'ok    %-26s bin/DiscordDevelopment accepted\n' swap-v1
   else printf 'FAIL  %-26s exit %s, see %s\n' swap-v1 "$sw_rc" "$out/swap-v1.txt"; fail=$((fail + 1)); fi
   # An extracted AppImage (no discord-packaging.json): found, and nothing printed on the screen.
   sw_err=$(sh -c '. "$1"; linux_phoenix_binary "$2" >/dev/null' sh "$out/install-lib.sh" "$sw/src-appimage" 2>&1)
   if [ -z "$sw_err" ]; then printf 'ok    %-26s no "cannot open" on the screen\n' appimage-quiet
   else printf 'FAIL  %-26s printed: %s\n' appimage-quiet "$sw_err"; fail=$((fail + 1)); fi
   # Stopped between the two renames: the old Phoenix is moved aside, the new one still in the
   # unpack folder. The cleanup puts the old one back before it deletes the unpack folder.
   mid="$sw/mid/opt"; mkdir -p "$mid/.cinder-phoenix.cinder-old/bin" "$mid/.cinder-phoenix.cinder-new/bin"
   cp "$elf" "$mid/.cinder-phoenix.cinder-old/bin/discord-phoenix"; printf 'old\npinned\n' >"$mid/.cinder-phoenix.cinder-old/.cinder-phoenix"
   sh -c '. "$1"; os=linux dry_run= dir_arg=$2/cinder-phoenix phx_owned= prev_owned= owned_default=$dir_arg; phoenix_leftovers' \
      sh "$out/install-lib.sh" "$mid"
   if [ "$(ls -A "$mid")" = cinder-phoenix ] && [ "$(sed -n 1p "$mid/cinder-phoenix/.cinder-phoenix")" = old ]; then
      printf 'ok    %-26s the old Phoenix is put back\n' swap-stopped
   else printf 'FAIL  %-26s left: %s\n' swap-stopped "$(ls -A "$mid" | tr '\n' ' ')"; fail=$((fail + 1)); fi
   # The `discord` command (linux_mode) starts the launcher whatever its path holds: a quote, `$(...)`.
   oddh="$sw/it's \$(touch PWNED) \"q\" \`id\`"; mkdir -p "$oddh/.local/bin" "$oddh/.local/share/cinder"
   printf '#!/bin/sh\nprintf "%%s\\n" launcher "$@"\n' >"$oddh/.local/bin/cinder"; chmod +x "$oddh/.local/bin/cinder"
   sh -c '. "$1"; os=linux dry_run= verbose= work=$3 log=$3/log mode=replace home=$2 bindir=$2/.local/bin data_home=$2/.local/share
      state_dir=$data_home/cinder; linux_mode' sh "$out/install-lib.sh" "$oddh" "$sw/work" >"$out/odd-discord.txt" 2>&1
   od_got=$(cd "$sw" && sh "$oddh/.local/bin/discord" "a b" 2>&1)
   if [ "$od_got" = "$(printf 'launcher\na b')" ] && [ ! -e "$sw/PWNED" ]; then printf 'ok    %-26s quoted for the shell\n' odd-discord
   else printf 'FAIL  %-26s got: %s\n' odd-discord "$od_got"; fail=$((fail + 1)); fi
fi

# Killed (kill -9) between the swap's two renames: the downloaded Phoenix is only at
# .cinder-phoenix.cinder-old. The next real run puts it back before it looks for a Phoenix, so it finds the
# folder, not the one moved aside (install and uninstall; real runs from the fixture release).
if [ "$(uname -s)" = Linux ]; then
   # kn_home NAME: a home with Cinder installed for its downloaded Phoenix, stopped mid-swap
   kn_home() {
      kh="$out/home-$1"; mkdir -p "$kh/.local/opt" "$kh/.local/share/cinder/app/patcher" "$kh/.local/bin"
      cp -R "$fix/home-linux-installed/.local/opt/cinder-phoenix" "$kh/.local/opt/.cinder-phoenix.cinder-old"
      printf 'version=0.8.1+old\nmode=replace\nphoenix=%s\nphoenix_owned=%s\nchannel=stable\n' \
         "$kh/.local/opt/cinder-phoenix/bin/discord-phoenix" "$kh/.local/opt/cinder-phoenix" >"$kh/.local/share/cinder/install.conf"
      : >"$kh/.local/share/cinder/app/patcher/linux.py"
   }
   kn_run() {   # NAME ARGS...: a real run of install.sh in home NAME
      kn_n=$1; shift
      env -u CINDER_DATA_DIR -u XDG_DATA_HOME -u CINDER_FIXTURES HOME="$out/home-$kn_n" CINDER_TEST_HOME="$out/home-$kn_n" \
         CINDER_ALLOW_LOCAL=1 sh "$script" "$@" >"$out/$kn_n.sh.txt" 2>&1
   }
   kn_home killed-install; kn_run killed-install --repair --yes
   kn_conf=$(sed -n 's/^phoenix=//p' "$out/home-killed-install/.local/share/cinder/install.conf")
   if [ "$kn_conf" = "$out/home-killed-install/.local/opt/cinder-phoenix/bin/discord-phoenix" ] &&
      [ -f "$out/home-killed-install/.local/opt/cinder-phoenix/.cinder-phoenix" ]; then
      printf 'ok    %-26s put back before the search\n' killed-install
   else printf 'FAIL  %-26s install.conf phoenix=%s, see %s\n' killed-install "$kn_conf" "$out/killed-install.sh.txt"; fail=$((fail + 1)); fi
   kn_home killed-uninstall; kn_run killed-uninstall --uninstall --yes
   if [ "$(ls -A "$out/home-killed-uninstall/.local/opt")" = cinder-phoenix ]; then
      printf 'ok    %-26s put back before the uninstall\n' killed-uninstall
   else printf 'FAIL  %-26s left: %s\n' killed-uninstall "$(ls -A "$out/home-killed-uninstall/.local/opt" | tr '\n' ' ')"; fail=$((fail + 1)); fi
   # cinder-phoenix.old is the user's, also a copy of the app with Cinder's marker in it: it stays where it is, and it is
   # not taken for the downloaded app. Only with the finished unpack folder of a killed older installer beside
   # it is it moved back, not when an unpack was only stopped.
   for fo_n in foreign copy killed stopped; do
      fo="$sw/old-$fo_n/opt"; mkdir -p "$fo/cinder-phoenix.old/bin"; cp "$elf" "$fo/cinder-phoenix.old/bin/discord-phoenix"
      echo mine >"$fo/cinder-phoenix.old/notes"
      [ "$fo_n" = foreign ] || printf 'old\npinned\n' >"$fo/cinder-phoenix.old/.cinder-phoenix"
      case $fo_n in killed | stopped) mkdir -p "$fo/.cinder-phoenix.cinder-new/bin" ;; esac
      [ "$fo_n" != killed ] || printf 'new\npinned\n' >"$fo/.cinder-phoenix.cinder-new/.cinder-phoenix"
      fo_own=$(sh -c '. "$1"; os=linux dry_run= dir_arg= phx_owned= prev_owned= prev_phoenix= owned_default=$2/cinder-phoenix home=$2/none
         state_dir=$2/none phoenix_arg=$2/cinder-phoenix.old; [ "$3" != killed ] || { phoenix_arg= prev_owned=$owned_default; }; unset CINDER_PHOENIX
         phoenix_leftovers; find_phoenix; printf %s "$phx_owned"' sh "$out/install-lib.sh" "$fo" "$fo_n")
      case $fo_n in killed) fo_want=cinder-phoenix fo_wown=$fo/cinder-phoenix ;; *) fo_want=cinder-phoenix.old fo_wown= ;; esac
      if [ "$(ls -A "$fo")" = "$fo_want" ] && [ "$fo_own" = "$fo_wown" ] && [ "$(cat "$fo/$fo_want/notes")" = mine ]; then printf 'ok    %-26s %s\n' "old-$fo_n" "$fo_want is there"
      else printf 'FAIL  %-26s left: %s; owned: %s\n' "old-$fo_n" "$(ls -A "$fo" | tr '\n' ' ')" "$fo_own"; fail=$((fail + 1)); fi
   done
   # An app moved aside that cannot be deleted (rm leaves it): the step fails instead of moving the folder inside it.
   mkdir -p "$sw/stuck/opt/.cinder-phoenix.cinder-old/x"
   sw_run_stuck() {
      mkdir -p "$sw/stuck/opt/cinder-phoenix/bin"
      cp "$elf" "$sw/stuck/opt/cinder-phoenix/bin/discord-phoenix"; printf 'old\npinned\n' >"$sw/stuck/opt/cinder-phoenix/.cinder-phoenix"
      sh -c '
         . "$1"
         src=$3
         unpack_phoenix() { mkdir -p "$2" && cp -R "$src/." "$2"; }
         rm() { case "$*" in *.cinder-old) echo "rm: cannot remove: Permission denied" >&2; return 1 ;; esac; command rm "$@"; }
         os=linux dry_run= verbose= work=$2/work log=$2/log dir_arg=$2/opt/cinder-phoenix phx_owned= prev_owned=
         owned_default=$dir_arg pick_version=new pick_channel= c_dim= c_reset=
         install_phoenix "$2/pkg"' sh "$out/install-lib.sh" "$sw/stuck" "$sw/src-new" >"$out/swap-stuck.txt" 2>&1
      sw_rc=$?
   }
   sw_run_stuck
   if [ "$sw_rc" != 0 ] && [ "$(sed -n 1p "$sw/stuck/opt/cinder-phoenix/.cinder-phoenix" 2>/dev/null)" = old ] &&
      [ "$(ls -A "$sw/stuck/opt/.cinder-phoenix.cinder-old")" = x ]; then
      printf 'ok    %-26s an undeletable old app fails the step\n' swap-stuck-old
   else printf 'FAIL  %-26s exit %s; .old holds: %s\n' swap-stuck-old "$sw_rc" "$(ls -A "$sw/stuck/opt/.cinder-phoenix.cinder-old" | tr '\n' ' ')"; fail=$((fail + 1)); fi
fi

# Ctrl-C while a step runs (a slowed-down download): the terminal sends SIGINT to the whole process
# group, and the step, a background job of a script, ignores it. Closing the terminal sends SIGHUP. Nothing of the run may be left.
if command -v pgrep >/dev/null 2>&1; then
   for cc_sig in INT:130:linux-ctrl-c HUP:129:linux-terminal-closed; do
      cc_name=${cc_sig#*:*:} cc_want=${cc_sig#*:} cc_want=${cc_want%%:*} cc_sig=${cc_sig%%:*}
      mkdir "$out/$cc_name.tmp"
      # its own process group (pgrep -g), with the signals as at a terminal (a job of this script has SIGINT ignored)
      TMPDIR=$out/$cc_name.tmp CINDER_TEST_SLOW=1 CINDER_TEST_OS=linux CINDER_TEST_ARCH=x86_64 CINDER_TEST_HOME="$fix/home-linux-empty" \
         python3 -c 'import os, signal, sys; [signal.signal(s, signal.SIG_DFL) for s in (signal.SIGINT, signal.SIGHUP)]; os.setpgid(0, 0); os.execvp("sh", ["sh"] + sys.argv[1:])' \
         "$script" --dry-run --yes >"$out/$cc_name.sh.txt" 2>&1 &
      cc_pid=$!
      cc_i=0   # until the first download runs
      while [ $cc_i -lt 300 ] && ! grep -q '^Installing' "$out/$cc_name.sh.txt"; do sleep 0.1; cc_i=$((cc_i + 1)); done
      sleep 0.3
      kill -s "$cc_sig" -- "-$cc_pid" 2>/dev/null
      wait "$cc_pid"; cc_rc=$?
      sleep 0.1
      cc_left=$(pgrep -g "$cc_pid" | tr '\n' ' ')
      cc_tmp=$(cd "$out/$cc_name.tmp" && ls -d cinder-install.?????? 2>/dev/null)   # (the log of the dry run stays)
      if [ "$cc_rc" = "$cc_want" ] && [ -z "$cc_left$cc_tmp" ]; then printf 'ok    %-26s exit %s, nothing left\n' "$cc_name" "$cc_want"
      else printf 'FAIL  %-26s exit %s, still running: %s, left: %s\n' "$cc_name" "$cc_rc" "$cc_left" "$cc_tmp"; fail=$((fail + 1)); fi
      [ -n "$cc_left" ] && kill -KILL $cc_left 2>/dev/null
   done
fi

# --window (the cinder-setup package's menu entry): a stand-in zenity on PATH writes what each window
# would say into the transcript (after the run's own output), and answers like a user.
#   ZENITY_ANSWER=cancel  the question is cancelled; the result window is closed (no Discord started)
#   ZENITY_ANSWER=copy    not the Discord that was found: a download
#   ZENITY_ANSWER=nolinks No to the question about discord:// links
mkdir -p "$out/zbin"
cat >"$out/zbin/zenity" <<'ZEOF'
#!/bin/sh
printf 'ZENITY %s\n' "$*" >>"$ZENITY_LOG"
case "$*" in
   *--progress*)
      # ZENITY_PROGRESS=die: the window is gone at once; =quit: it closes after a few lines
      [ "${ZENITY_PROGRESS:-}" = die ] && exit 1
      n=0
      while IFS= read -r l; do
         printf 'PROGRESS %s\n' "$l" >>"$ZENITY_LOG"
         n=$((n + 1)); [ "${ZENITY_PROGRESS:-}" = quit ] && [ $n -ge 3 ] && exit 1
      done; exit 0 ;;
   *"is ready"*) exit 1 ;;
   *"Use it?"*) [ "${ZENITY_ANSWER:-}" = copy ] && exit 1; exit 0 ;;
   *"Open discord://"*) [ "${ZENITY_ANSWER:-}" = nolinks ] && exit 1; exit 0 ;;
   *--question*) [ "${ZENITY_ANSWER:-}" = cancel ] && exit 1; exit 0 ;;
esac
exit 0
ZEOF
chmod +x "$out/zbin/zenity"
zpath=$(cd "$out/zbin" && pwd):$PATH
wrun() {   # NAME OS ARCH HOME EXPECTED_EXIT ARGS...: run with the stand-in zenity and a display
   zlog="$out/$1.zenity.txt"; : >"$zlog"
   with_env PATH="$zpath" DISPLAY=:9 ZENITY_LOG="$zlog" run "$@" --window
   cat "$zlog" >>"$out/$1.sh.txt"
}
wrun linux-window         linux x86_64  home-linux-empty      0
has linux-window "ZENITY --question --title=Cinder"
has linux-window "Install Cinder 0."
has linux-window "Cinder will:"
has linux-window "Good to know: Cinder runs on Discord's new desktop app"
has linux-window "--ok-label=Install"
# the stand-in presses the OK button, which says "No" there
has linux-window "Do you want to see privacy notes on plugins?"
has linux-window "--ok-label=No --cancel-label=Yes --default-cancel"
has linux-window "ZENITY --progress --pulsate --title=Cinder --width=420 --text=Checking for the newest Cinder..."
has linux-window "download Discord's new desktop app (2.0."
# the progress window shows the whole list: done, the current step with its detail line, and the rest
has linux-window "PROGRESS # ▸ Download Discord's new app from Discord\n· Set up Discord's new app"
has linux-window "PROGRESS # ✓ Download Discord's new app from Discord (2.0 MB, verified)\n▸ Set up Discord's new app"
has linux-window "▸ Download Cinder 0.9.0\n      0 B of "
has linux-window "▸ Get Cinder ready for your Discord (a few seconds)\n      Locating "
has linux-window "\n· Finish"
has linux-window "PROGRESS 100"
has linux-window "is ready (dry run: nothing changed)"
has linux-window "Cinder works with this version of Discord"
has linux-window "--ok-label=Open Discord"
lacks linux-window "ZENITY --error"
lacks linux-window "Open discord://"   # (replace: the links open in Discord, which is Cinder's then)
wrun linux-window-links linux x86_64 home-linux-phoenix 0 --mode alongside --verbose
has linux-window-links "ZENITY --question --title=Cinder --width=520 --text=Open discord:// links, such as invites from your browser, in Discord with Cinder?"
has linux-window-links "--default-cancel --ok-label=Yes --cancel-label=No"
has linux-window-links "discord:// links open in Discord with Cinder: on"
with_env ZENITY_ANSWER=nolinks wrun linux-window-nolinks linux x86_64 home-linux-phoenix 0 --mode alongside --verbose
has linux-window-nolinks "discord:// links open in Discord with Cinder: off"
with_env ZENITY_ANSWER=cancel wrun linux-window-cancel linux x86_64 home-linux-empty 1
has linux-window-cancel " cancelled"
lacks linux-window-cancel "ZENITY --error"
lacks linux-window-cancel "privacy notes"
lacks linux-window-cancel "ZENITY --progress --title=Cinder --width=520"
# One that was found by searching: a window of its own names it, and the plan does again after a yes.
wrun linux-window-found   linux x86_64  home-linux-phoenix    0
has linux-window-found "Cinder found Discord's new app in ~/Applications/discord-phoenix. Use it?"
has linux-window-found "use the Discord in ~/Applications/discord-phoenix"
lacks linux-window-found "download Discord's new desktop app"
with_env ZENITY_ANSWER=copy wrun linux-window-copy linux x86_64 home-linux-phoenix 0
has linux-window-copy "download Discord's new desktop app"
lacks linux-window-copy "use the Discord in"
# Cinder's own folder, and no record of that: a download would go there too, so the other button changes nothing.
rm -rf "$out/home-linux-kept"; mkdir -p "$out/home-linux-kept/.local/opt"
cp -R "$fix/home-linux-installed/.local/opt/cinder-phoenix" "$out/home-linux-kept/.local/opt/"
with_env ZENITY_ANSWER=copy wrun linux-window-kept linux x86_64 home-linux-kept 1
has linux-window-kept "Cinder found Discord's new app in ~/.local/opt/cinder-phoenix. Use it?"
has linux-window-kept "If not, nothing is changed"
has linux-window-kept "--ok-label=Use it --cancel-label=Cancel"
lacks linux-window-kept "ZENITY --error"
lacks linux-window-kept "Install Cinder"
wrun linux-window-kept-yes linux x86_64 home-linux-kept 0
has linux-window-kept-yes "use the Discord in ~/.local/opt/cinder-phoenix"
wrun linux-window-aarch64 linux aarch64 home-linux-empty      1
has linux-window-aarch64 "ZENITY --error"
has linux-window-aarch64 "has no build for linux-aarch64 yet"
# The progress window dies at once, or is closed partway: the install still finishes and says so.
with_env ZENITY_PROGRESS=die wrun linux-window-nowin linux x86_64 home-linux-empty 0
has linux-window-nowin "is ready (dry run: nothing changed)"
with_env ZENITY_PROGRESS=quit wrun linux-window-closed linux x86_64 home-linux-empty 0
has linux-window-closed "is ready (dry run: nothing changed)"
lacks linux-window-closed "▸ Finish"
# --verbose: the terminal gets the long summary, the window still gets its result
wrun linux-window-verbose linux x86_64  home-linux-empty      0 --verbose
has linux-window-verbose "is ready (dry run: nothing changed)"
has linux-window-verbose "--ok-label=Open Discord"

# The window texts (install.sh's own functions, sourced): colour codes from a terminal run are
# dropped; dialog texts are Pango markup; progress lines are plain text that zenity runs through
# g_strcompress (a backslash doubled, "\n" for a line break).
sed '$d' "$script" >"$out/install-lib.sh"
esc=$(printf '\033')
w_esc=$(printf '%sA & <B> C\\D%s' "$esc[1;31m" "$esc[0m" | sh -c '. "$1"; win_esc' sh "$out/install-lib.sh")
w_plain=$(printf '%sA & B\\C%s\nline 2' "$esc[2m" "$esc[0m" | sh -c '. "$1"; win_plain' sh "$out/install-lib.sh")
if [ "$w_esc" = 'A &amp; &lt;B&gt; C\D' ] && [ "$w_plain" = 'A & B\\C\nline 2' ]; then
   printf 'ok    %-26s markup and plain lines\n' window-text
else printf 'FAIL  %-26s win_esc=%s win_plain=%s\n' window-text "$w_esc" "$w_plain"; fail=$((fail + 1)); fi

# cinder-setup (the package's menu entry): Discord with Cinder only after a finished install.
sbin="$out/setup-bin"; mkdir -p "$sbin"
sed "s|exec sh /usr/share/cinder-setup/install.sh --window|echo INSTALLER; exit 0|; s|@VERSION@|0.9.0|" \
   "$here/../linux-pkg/cinder-setup" >"$sbin/cinder-setup"
setup_case() {   # NAME WANT (INSTALLER or LAUNCHER) SETUP...: HOME with SETUP done, then cinder-setup
   sh_home="$out/setup-$1"; mkdir -p "$sh_home/.local/bin" "$sh_home/.local/share/cinder"
   printf "#!/bin/sh\ndata='%s'\necho LAUNCHER\n" "$sh_home/.local/share/cinder" >"$sh_home/.local/bin/cinder"; chmod +x "$sh_home/.local/bin/cinder"
   n=$1 w=$2; shift 2
   for f in "$@"; do printf '%s\n' "${f#*=}" >"$sh_home/.local/share/cinder/${f%%=*}"; done
   got=$(env -u XDG_DATA_HOME HOME="$sh_home" XDG_RUNTIME_DIR="$sh_home" sh "$sbin/cinder-setup")
   if [ "$got" = "$w" ]; then printf 'ok    %-26s %s\n' "setup-$n" "$got"
   else printf 'FAIL  %-26s %s (want %s)\n' "setup-$n" "$got" "$w"; fail=$((fail + 1)); fi
}
setup_case half-install INSTALLER                       # launcher written, scan failed: no install.conf
setup_case half-discord INSTALLER "install.conf=phoenix_owned=/x"   # ... or it only names the Discord that was downloaded
setup_case finished LAUNCHER "install.conf=version=0.9.0"
setup_case checkout LAUNCHER 'linux.json={"source": "/src/cinder"}'
setup_case script-linux-json INSTALLER 'linux.json={"phoenix": "/x"}'
# A second click while the installer runs (its lock held): a window says so, no second installer.
if command -v flock >/dev/null 2>&1; then
   sh_home="$out/setup-locked"; mkdir -p "$sh_home"
   ZENITY_LOG="$out/setup-locked.zenity.txt"; export ZENITY_LOG; : >"$ZENITY_LOG"
   got=$(flock "$sh_home/cinder-setup.lock" env -u XDG_DATA_HOME HOME="$sh_home" XDG_RUNTIME_DIR="$sh_home" PATH="$zpath" sh "$sbin/cinder-setup")
   if [ -z "$got" ] && grep -q "already being installed" "$ZENITY_LOG"; then printf 'ok    %-26s %s\n' setup-locked "a window, no installer"
   else printf 'FAIL  %-26s got %s\n' setup-locked "$got"; fail=$((fail + 1)); fi
fi

# make_deb refuses CRLF files (a Windows checkout): "#!/bin/sh\r" would be "not found".
crlf="$out/crlf/install"; mkdir -p "$crlf"
cp -R "$here/../linux-pkg" "$crlf/linux-pkg"; cp "$script" "$crlf/install.sh"
sed 's/$/\r/' "$here/../linux-pkg/dev.inimi.Cinder.desktop" >"$crlf/linux-pkg/dev.inimi.Cinder.desktop"
if python3 "$crlf/linux-pkg/make_deb.py" --version 0.9.0 --out "$out/crlf/out" >"$out/crlf.txt" 2>&1; then
   printf 'FAIL  %-26s built a .deb from CRLF files\n' deb-crlf; fail=$((fail + 1))
elif grep -q "CR line ends" "$out/crlf.txt" && [ ! -d "$out/crlf/out" ]; then printf 'ok    %-26s refused\n' deb-crlf
else printf 'FAIL  %-26s see %s\n' deb-crlf "$out/crlf.txt"; fail=$((fail + 1)); fi

ZENITY_LOG="$out/linux-window-nodisplay.zenity.txt"; export ZENITY_LOG
PATH=$zpath env -u DISPLAY -u WAYLAND_DISPLAY sh -c "CINDER_TEST_OS=linux CINDER_TEST_ARCH=x86_64 CINDER_TEST_HOME='$fix/home-linux-empty' sh '$script' --dry-run --window" >"$out/linux-window-nodisplay.sh.txt" 2>&1
[ $? = 1 ] && printf 'ok    %-26s exit 1\n' linux-window-nodisplay || { printf 'FAIL  %-26s exit not 1\n' linux-window-nodisplay; fail=$((fail + 1)); }
has linux-window-nodisplay "--window needs zenity and a desktop session"

# discord:// links next to another Discord: only after a yes, and nobody is asked with --yes.
run linux-links-on linux x86_64 home-linux-phoenix 0 --yes --mode alongside --links on --verbose
has linux-links-on "open discord:// links"
has linux-links-on "discord:// links open in Discord with Cinder: on"
lacks linux-alongside "open discord:// links"
lacks linux-alongside "discord:// links open in"
run linux-links-wrong linux x86_64 home-linux-phoenix 1 --yes --links maybe
has linux-links-wrong "--links is on or off, not 'maybe'"
run macos-links macos arm64 home-macos-empty 1 --yes --links on
has macos-links "--links is for Linux"

# What Discord's app can't run on is said before anything is downloaded (patcher/tests/test_linux_needs.py has
# the single checks). A made-up system: no loader for ordinary programs, as on NixOS.
sys="$out/nixos"; mkdir -p "$sys/etc" "$sys/proc/self"
: >"$sys/etc/NIXOS"; echo "/dev/a / ext4 rw 0 0" >"$sys/proc/self/mounts"
with_env CINDER_TEST_SYSTEM="$sys" run linux-nixos linux x86_64 home-linux-empty 0 --yes
has linux-nixos "programs.nix-ld.enable = true"
has linux-nixos "(a real run would stop here)"
echo "/dev/a / ext4 rw,noexec 0 0" >"$sys/proc/self/mounts"; rm "$sys/etc/NIXOS"
mkdir -p "$sys/lib64"; : >"$sys/lib64/ld-linux-x86-64.so.2"
with_env CINDER_TEST_SYSTEM="$sys" run linux-noexec linux x86_64 home-linux-empty 0 --yes
has linux-noexec "is on a filesystem mounted noexec, which runs no programs. Pick another folder with --dir."
lacks linux-noexec "nix-ld"
with_env CINDER_TEST_SYSTEM="$sys" run linux-riscv linux riscv64 home-linux-empty 1 --yes
has linux-riscv "only runs on 64-bit Intel and AMD computers"
lacks linux-riscv "Set up Discord"
# The menu entry of the package cinder-setup is the package's: an uninstall says how to remove it, also when Cinder is gone already.
with_env CINDER_TEST_SYSTEM="$sys" run linux-uninstall-script linux x86_64 home-linux-installed 0 --uninstall --yes
lacks linux-uninstall-script "cinder-setup"
mkdir -p "$sys/usr/bin"; : >"$sys/usr/bin/cinder-setup"
for up in installed empty; do
   with_env CINDER_TEST_SYSTEM="$sys" run linux-uninstall-pkg-$up linux x86_64 home-linux-$up 0 --uninstall --yes
   has linux-uninstall-pkg-$up "belongs to the package cinder-setup. To remove that too: sudo apt remove cinder-setup"
done

has linux-map "would use $fix/fixtures/patch-map.json if it is signed and matches this Discord build, else the local scan (experimental)"
own_home_end || fail=$((fail + 1))
exit $fail
