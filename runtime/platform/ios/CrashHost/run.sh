#!/bin/bash
# Real crashes, and what the next start says about them. macOS only, without a simulator. Run bundle.mjs first.
set -uo pipefail
cd "$(dirname "$0")/.."
exec 2>/dev/null   # the shell says each crash, too
work=${1:-$PWD/build/crash}; mkdir -p "$work"
swiftc -DDEBUG -Onone -swift-version 5 -o "$work/cinder-crash-host" CrashHost/main.swift Framework/{Trail,Crashes,Host,EngineThread,Store,Feature,Log,Secrets,Web}.swift System/{links,fetch}.swift \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __cinder -Xlinker Generated/cinder.bin 2>&1 | grep -E "error:" && exit 1
H() { "$work/cinder-crash-host" "$work/data" "$@"; } 2>/dev/null
bad=0
expect() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1"; echo "       want $2"; echo "       got  $3"; bad=1; fi; }
crash() { H crash "$1"; r=$?; [ $r -gt 128 ] || { echo "FAIL $1 didn't crash ($r)"; bad=1; }; }
# NoTrack and Settings are always on, and MessageLogger is by default.
OFF="It is off until the next start." STAYS="It stays off until you switch it on again."
all="runs: MessageLogger,NoTrack,Settings,TextReplace,Unindent"

one() {   # name, how, verdict, what is off, what runs
    H forget; crash "$2"
    expect "$1" "$3 / $4 / $5" "$(H say)"
}
sure() { echo "suspect(plugin: Optional(\"$1\"), feature: nil, sure: $2)"; }
one "a plugin's code" callback "$(sure TextReplace true)" "TextReplace: Discord closed while this plugin was running. $OFF" "runs: MessageLogger,NoTrack,Settings,Unindent"
one "the same, killed" kill-callback "$(sure TextReplace true)" "TextReplace: Discord closed while this plugin was running. $OFF" "runs: MessageLogger,NoTrack,Settings,Unindent"
one "a plugin inside another" inner "$(sure Unindent true)" "Unindent: Discord closed while this plugin was running. $OFF" "runs: MessageLogger,NoTrack,Settings,TextReplace"
one "back in the outer one" outer "$(sure TextReplace true)" "TextReplace: Discord closed while this plugin was running. $OFF" "runs: MessageLogger,NoTrack,Settings,Unindent"
one "a plugin that starts" start "$(sure Unindent true)" "Unindent: Discord closed while this plugin was running. $OFF" "runs: MessageLogger,NoTrack,Settings,TextReplace"
one "what it asked Discord to do" effect "$(sure Unindent true)" "Unindent: Discord closed while this plugin was running. $OFF" "runs: MessageLogger,NoTrack,Settings,TextReplace"
one "a moment later" after "$(sure Unindent false)" "Unindent: This plugin may have made Discord close. $OFF" "runs: MessageLogger,NoTrack,Settings,TextReplace"
one "just switched on" switched "$(sure TextReplace false)" "TextReplace: This plugin may have made Discord close. $OFF" "runs: MessageLogger,NoTrack,Settings,Unindent"
one "a feature" hook 'suspect(plugin: nil, feature: Optional("menu.message"), sure: true)' "menu.message: Discord closed while this part of Cinder was running. $OFF" "$all"
one "Discord's own crash" idle unknown "nothing is off" "$all"
one "ended in the background" away fine "nothing is off" "$all"
one "memory was short" memory fine "nothing is off" "$all"
one "an old note" old unknown "nothing is off" "$all"

# The same plugin again and again.
H forget; crash callback; H good >/dev/null
expect "it is tried again after one start" "fine / nothing is off / $all" "$(H say)"
crash callback
expect "the second time it stays off" "$(sure TextReplace true) / TextReplace: Discord closed twice while this plugin was running. $STAYS / runs: MessageLogger,NoTrack,Settings,Unindent" "$(H say)"
for i in 1 2 3 4 5 6; do H good >/dev/null; done
expect "however often Discord starts" "fine / TextReplace: Discord closed twice while this plugin was running. $STAYS / runs: MessageLogger,NoTrack,Settings,Unindent" "$(H say)"
expect "one button" "nothing is off" "$(H try-again)"
expect "and it runs" "fine / nothing is off / $all" "$(H say)"
H forget; crash callback; for i in 1 2 3 4 5 6; do H good >/dev/null; done; crash callback
expect "after five good starts the first time is forgotten" "$(sure TextReplace true) / TextReplace: Discord closed while this plugin was running. $OFF / runs: MessageLogger,NoTrack,Settings,Unindent" "$(H say)"
H forget
[ $bad = 0 ] && echo "all fine"
exit $bad
