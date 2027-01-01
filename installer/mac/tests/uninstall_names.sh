#!/bin/sh
# macOS only: what an uninstall deletes in Cinder's folder by name. Takes the lists and removeNamed out of
# CinderInstaller.swift and runs them in a temporary folder of its own: names like Cinder's that somebody gave their
# files stay, Cinder's own go.   sh installer/mac/tests/uninstall_names.sh
set -eu
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
{
   echo 'import Foundation'
   echo 'let fm = FileManager.default, cinderHome = CommandLine.arguments[1]'
   sed -n '/^let ourFolders = /,/^func doUninstall/p' installer/mac/CinderInstaller.swift | sed '$d'
   echo 'var failed: [String] = []'
   echo 'removeNamed(ourNames, folders: ourFolders, &failed)'
   echo 'if CommandLine.arguments[2] == "purge" { removeNamed(dataNames, folders: dataFolders, &failed) }'
   echo 'for f in failed { print(f) }'
   echo 'exit(failed.isEmpty ? 0 : 1)'
} >"$tmp/main.swift"
grep -q '^func removeNamed' "$tmp/main.swift" && grep -q '^let dataNames' "$tmp/main.swift" || { echo "the lists were not found"; exit 2; }
swiftc -swift-version 5 -o "$tmp/names" "$tmp/main.swift"

ours='.log.aB3xY9 .log.000000 progress.txt progress.txt.tmp progress-detail.txt stock-allowed takeover.json takeover.json.tmp
takeover.json.broken takeover.json.broken-1 takeover.json.broken-10 takeover.json.broken-99 build-result.txt wait-cancel launcher.lock'
data='.cinder-save-aB3xY9.tmp settings.json settings.json.tmp settings.json.damaged-1700000000123-0 settings.json.damaged-1700000000123-12
settings.json.last-good.json settings.json.last-good.json.tmp datastore.json datastore.json.tmp datastore.json.bad-1700000000 msglog.jsonl msglog.jsonl.old
notification-log.json notification-log.json.tmp health.json health.json.tmp errors.json cindercore.log cindercore.log.1 vpcore.log vpcore.log.1 launcher.log
launcher.log.1 install.log install.log.1 cinder.log cinder.log.1 redirect.log redirect.log.1
import-vencord.read.json cinder-settings-before-import-1700000000.json cinder-settings-before-import-1700000000-12.json
cinder-settings-before-import-1700000000.json.tmp cinder-settings-before-import-1700000000-7.json.tmp cinder-settings-before-import-1700000000-12.json.tmp'
theirs='.cinder-save-aB3xY.tmp .cinder-save-aB3xY99.tmp .cinder-save-aB3_Y9.tmp .cinder-save-aB3xY9.tmp.user .log.my-log .log.a.b.cd .log.my-notes .log.123456.txt .log.aB3xY .log.aB3xY99 .log.ab_def .log.åäöåäö progress.txt.tmp.user
progress.txt.user takeover.json.user takeover.json.broken-mine takeover.json.broken-1.user takeover.json.broken-100 takeover.json.bak
settings.json.damaged-mine settings.json.damaged-1700000000-0 settings.json.damaged-1700000000123-100 settings.json.last-good.json.user
settings.json.bak settings.json.user settings.json.tmp.user datastore.json.bak datastore.json.bad-mine datastore.json.bad-17000000001
msglog.jsonl.user msglog.jsonl.1 msglog.jsonl.old.user notification-log.json.user health.json.user cindercore.log.user cindercore.log.10 vpcore.log.user vpcore.log.10 launcher.log.user
install.log.user cinder.log.user redirect.log.user builds.user install.old.user themes.user userplugins-mine notes.txt
cinder-settings-before-import-mine.json cinder-settings-before-import-1700000000.json.bak cinder-settings-before-import-1700000000-100.json
cinder-settings-before-import-mine.json.tmp cinder-settings-before-import-1700000000.json.tmp.bak cinder-settings-before-import-1700000000-100.json.tmp
cinder-settings-before-import-1700000000.tmp'

fail=0
check() {   # HOW GONE STAYS
   d=$tmp/$1; mkdir "$d"
   for n in $ours $data $theirs; do echo x >"$d/$n"; done
   # (a folder with the name of a file, and a file with the name of a folder: not Cinder's)
   mkdir "$d/builds" "$d/install.tmp" "$d/themes" "$d/userplugins" "$d/.log.folder"; echo x >"$d/builds/x"; echo x >"$d/themes/x"; echo x >"$d/install.old"
   "$tmp/names" "$d" "$1" || { echo "FAIL  $1: something was not deleted"; fail=1; }
   for n in $2; do if [ -e "$d/$n" ]; then echo "FAIL  $1: $n is Cinder's and stays"; fail=1; fi; done
   for n in $3; do if [ ! -e "$d/$n" ]; then echo "FAIL  $1: $n is somebody's and was deleted"; fail=1; fi; done
}
check keep "$ours builds install.tmp" "$data $theirs themes/x userplugins .log.folder install.old"
check purge "$ours $data builds install.tmp themes userplugins" "$theirs .log.folder install.old"
# The names the runtime really writes (runtime/test/settings_test.cpp): settings it can't read, twice, and a good start.
clang++ -std=c++20 -O1 -fobjc-arc -arch arm64 -mmacosx-version-min=13.0 -Wno-deprecated-declarations -Iruntime -Iruntime/platform/mac/include \
   -DCINDER_SETTINGS_TEST -Iruntime/third_party/json runtime/test/settings_test.cpp runtime/core/settings.cpp runtime/platform/mac/platform_mac.mm \
   -framework Foundation -framework AppKit -framework ImageIO -framework CoreGraphics -o "$tmp/settings"
"$tmp/settings" "$tmp/real" snapshot && "$tmp/settings" "$tmp/real" truncated && "$tmp/settings" "$tmp/real" again || fail=1
for n in settings.json.damaged- settings.json.last-good.json; do ls "$tmp/real" | grep -q "^$n" || { echo "FAIL  the runtime wrote no $n"; fail=1; }; done
"$tmp/names" "$tmp/real" purge || fail=1
if [ -n "$(ls -A "$tmp/real")" ]; then echo "FAIL  purge: stays: $(ls -A "$tmp/real" | tr '\n' ' ')"; fail=1; fi

[ $fail = 0 ] && echo "ok    only Cinder's own names are deleted"
exit $fail
