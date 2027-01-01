#!/bin/sh
# Discord's first events reach the plugins, however early they come: libcinder.so's hooks for Discord's session are in
# before the program's main() runs (core/vpcore.cpp session_hooks), READY waits for the plugins, and other events are
# kept until they have started (core/js.cpp EarlyEvents). Run the runtime build first (out/libcinder.so), then from runtime/:
#   sh test/first_events_test.sh   (Linux only)
# A small program stands in for Discord: it has the functions Cinder hooks, writes its own symbol map, and reads its
# frames in the first line of main(), long before the plugins are loaded.
set -eu
cd "$(dirname "$0")/.."
lib=$PWD/out/libcinder.so
[ -f "$lib" ] || { echo "run the runtime build first ($lib is missing)" >&2; exit 2; }
dir=$(mktemp -d "${TMPDIR:-/tmp}/cinder-first-events.XXXXXX")
dir=$(cd "$dir" && pwd -P)   # CINDER_TARGET is compared with the program's real path
holder=
trap '[ -z "$holder" ] || kill "$holder" 2>/dev/null || true; rm -rf "${dir:?}"' EXIT
trap 'exit 130' INT TERM
fail=0
ok() { if [ "$1" = 0 ]; then echo "ok   $2"; else echo "FAIL $2"; fail=1; fi; }

cat >"$dir/first.cpp" <<'CPP'
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <link.h>
#include <string>
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
using Parse = void* (*)(void* out, const uint8_t* text, size_t len);
extern "C" {
// core::str::from_utf8, as Phoenix's code gets it: called through a slot, from two places.
__attribute__((noinline)) void* from_utf8(void* out, const uint8_t* text, size_t len) {
    uint64_t r[3] = {0, (uint64_t)text, len};
    memcpy(out, r, sizeof r);
    return out;
}
alignas(4096) Parse slot[512] = {from_utf8};   // (a page of its own: Cinder leaves it read-only)
void* parse_a(void* out, const uint8_t* text, size_t len);
void* parse_b(void* out, const uint8_t* text, size_t len);
extern const uint8_t ret_a[], ret_b[], crash_gate[], buffer_frame_a[], buffer_frame_b[], static_clone[];
void* tray(void* out, uint64_t state, uint64_t has_size, uint64_t size);         // the tray icon's picture: none
uint64_t* picture(uint64_t* out, void* bundle, const char* path, size_t len);   // Discord's lookup of its own pictures: it has none
}
// A payload's functions; one of them frees it.
static void nothing() {}
static void (*const bytes_vtable[8])() = {nothing, nothing, nothing, nothing, nothing, nothing, nothing, nothing};
asm(R"(
.text
.globl tray, picture, parse_a, parse_b, ret_a, ret_b, crash_gate, buffer_frame_a, buffer_frame_b, static_clone
parse_a: sub $8, %rsp
    call *slot(%rip)
ret_a: add $8, %rsp
    ret
    .zero 16, 0xcc
parse_b: sub $8, %rsp
    call *slot(%rip)
ret_b: add $8, %rsp
    ret
    .zero 16, 0xcc
crash_gate: je 1f
    .zero 16, 0x90
1:  ret
    .balign 16
buffer_frame_a: mov %rdi, %rax
    mov %rsi, %rcx
    mov %rdx, %r8
    ret
    .zero 16, 0xcc
    .balign 16
buffer_frame_b: mov %rdi, %rax
    mov %rsi, %r8
    mov %rdx, %rcx
    ret
    .zero 16, 0xcc
    .balign 16
tray: mov %rdi, %rax
    movq $-1, (%rdi)
    ret
    .zero 16, 0xcc
    .balign 16
picture: mov %rdi, %rax
    movq $-2, (%rdi)
    ret
    .zero 16, 0xcc
    .balign 16
static_clone: mov %rdi, %rax
    mov %rdx, 8(%rdi)
    mov %rcx, 16(%rdi)
    movq $0, 24(%rdi)
    lea slot(%rip), %rcx
    mov %rcx, (%rdi)
    ret
    .zero 16, 0xcc
)");

static std::string hex(const uint8_t* p) {
    std::string s;
    char b[3];
    for (int i = 0; i < 16; i++) { snprintf(b, sizeof b, "%02x", p[i]); s += b; }
    return s;
}
static void write_map() {
    uintptr_t base = 0;
    dl_iterate_phdr([](dl_phdr_info* i, size_t, void* to) { *(uintptr_t*)to = i->dlpi_addr; return 1; }, &base);   // the first is the program
    uint8_t held[16] = {};   // what the slot holds in the file: the function's place in the image
    const uint64_t at = (uintptr_t)from_utf8 - base;
    memcpy(held, &at, 8);
    printf("{\"version\":\"made-up\",\"symbols\":{");
    auto put = [&](const char* name, const void* p, std::string head) {
        printf("%s\"%s\":{\"rva\":%llu,\"head\":\"%s\"}", strcmp(name, "gateway_utf8_got") ? "," : "", name, (unsigned long long)((uintptr_t)p - base), head.c_str());
    };
    put("gateway_utf8_got", slot, hex(held));
    put("gateway_utf8_ret_a", ret_a, hex(ret_a));
    put("gateway_utf8_ret_b", ret_b, hex(ret_b));
    put("crash_reports_gate_branch", crash_gate, hex(crash_gate));
    put("ws_buffer_frame_a", buffer_frame_a, hex(buffer_frame_a));
    put("ws_buffer_frame_b", buffer_frame_b, hex(buffer_frame_b));
    put("tray_icon_load", (const void*)tray, hex((const uint8_t*)tray));
    put("asset_embedded_get", (const void*)picture, hex((const uint8_t*)picture));
    put("bytes_static_clone", static_clone, hex(static_clone));
    printf("}}\n");
}

static int number = 0;
// What the program then reads: the frame, or what Cinder gave it for that.
static std::string event(const char* type, std::string d) {
    const std::string s = std::string("{\"t\":\"") + type + "\",\"s\":" + std::to_string(++number) + ",\"op\":0,\"d\":" + d + "}";
    uint64_t r[3];
    (number % 2 ? parse_a : parse_b)(r, (const uint8_t*)s.data(), s.size());
    return {(const char*)r[1], r[2]};
}
static void counted(int from, int to) { for (int i = from; i <= to; i++) event("COUNTED", "{\"n\":" + std::to_string(i) + "}"); }
static bool logged(const char* log, const char* what) {
    char line[4096];
    bool yes = false;
    if (FILE* f = fopen(log, "r")) {
        while (!yes && fgets(line, sizeof line, f)) yes = strstr(line, what);
        fclose(f);
    }
    return yes;
}
static void until(const char* log, const char* what) { for (int i = 0; i < 1200 && !logged(log, what); i++) usleep(50000); }

int main(int argc, char** argv) {
    if (argc < 3) { write_map(); return 0; }
    const char* log = argv[2];
    // Discord's own lock, before anything else (platform/linux/first.cpp).
    if (flock(open((std::string(getenv("HOME")) + "/app.lock").c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600), LOCK_EX | LOCK_NB) != 0) return 3;
    printf("hooked in: %d %d %d\n", slot[0] != from_utf8, *(volatile const uint8_t*)buffer_frame_a == 0xe9, *(volatile const uint8_t*)buffer_frame_b == 0xe9);
    uint64_t none[3] = {};
    const bool first_frame = *(volatile const uint8_t*)picture == 0xe9 && *(volatile const uint8_t*)tray == 0xe9;
    printf("first frame: %d %d\n", first_frame, picture(none, nullptr, "icons/a.svg", 11) == none && none[0] == ~1ull);
    const std::string hello = R"({"t":null,"s":null,"op":10,"d":{"heartbeat_interval":41250}})";
    // It signs in, as Discord does with what it has cached.
    const std::string identify = R"({"op":2,"d":{"token":"x","properties":{},"presence":{"status":"online","activities":[]},)"
                                 R"("client_state":{"guild_versions":{"100000000000000009":"5"},"private_channels_version":"7","read_state_version":12}}})";
    uint64_t frame[8] = {(uint64_t)bytes_vtable, (uint64_t)identify.data(), identify.size()}, out[8];
    if (!strcmp(argv[1], "ready") || !strcmp(argv[1], "alone")) {   // (the others' session is older; a sign-in waits until the plugins are loaded)
        ((void* (*)(void*, void*, void*, uint64_t*))(void*)buffer_frame_a)(out, out, out, frame);
        printf("asked for everything: %d\n", std::string((const char*)frame[1], frame[2]).find("\"guild_versions\":{}") != std::string::npos);
    }
    uint64_t r[3];
    parse_a(r, (const uint8_t*)hello.data(), hello.size());
    if (!strcmp(argv[1], "alone")) {   // Cinder has no thread of its own, so nothing here waits for one
        event("INITIAL_GUILD", R"({"id":"100000000000000009","channels":[]})");
        const std::string ready = event("READY", R"({"v":9,"user":{"id":"100000000000000001","username":"alice"},"guilds":[],"session_id":"abc"})");
        printf("READY as it came: %d\n", ready.find("\"session_id\":\"abc\"") != std::string::npos && ready.find("changed") == std::string::npos);
        fflush(stdout);
        _exit(0);
    }
    if (!strcmp(argv[1], "ready")) {
        event("INITIAL_GUILD", R"({"id":"100000000000000009","channels":[]})");
        until(log, "js: INITIAL_GUILD waited ");   // (the log is written by a thread of its own)
        const bool waited = logged(log, "js: INITIAL_GUILD waited ") && !logged(log, " and went on without: ");
        const std::string ready = event("READY", R"({"v":9,"user":{"id":"100000000000000001","username":"alice"},"guilds":[],"session_id":"abc"})");
        printf("INITIAL_GUILD waited for the plugins to start: %d\nREADY as a plugin changed it: %d\n", waited, ready.find("\"changed\":true") != std::string::npos);
        printf("without its NUL: %d\n", ready.find("\"name\":\"Alice\"") != std::string::npos && ready.find(R"("path":"\\u0000")") != std::string::npos);
        counted(1, 40);
    } else if (!strcmp(argv[1], "flood")) {   // more than Cinder keeps
        const std::string pad = ",\"pad\":\"" + std::string(1 << 20, 'x') + "\"}";
        for (int i = 1; i <= 70; i++) event("COUNTED", "{\"n\":" + std::to_string(i) + (i <= 65 ? pad : "}"));
        printf("before the plugins had started: %d\n", !logged(log, "js: plugins started in "));
    } else {   // a session older than the hooks: nothing waits
        counted(1, 40);
        printf("before the plugins were loaded: %d\n", !logged(log, "js: runtime "));
        for (int i = 0; i < 200; i++) { counted(41 + i, 41 + i); usleep(5000); }   // (on while they are loaded and start)
    }
    event("ONLY_AT_START", "{}");
    until(log, "js: plugins started in ");
    event("LAST", "{}");
    until(log, "first events: ");
    fflush(stdout);
    _exit(0);
}
CPP
[ -n "${CINDER_SANITIZE+set}" ] || CINDER_SANITIZE=$(cat out/sanitize 2>/dev/null || true)
. test/sanitize.inc
# shellcheck disable=SC2086
${CXX:-g++} -O1 -std=c++20 -w -rdynamic -fPIE -pie $SAN_FLAGS "$dir/first.cpp" -o "$dir/first" -ldl -pthread
mkdir "$dir/lib"
ln -s "$lib" "$dir/lib/libcinder.so"   # (Cinder reads the map beside it)
"$dir/first" >"$dir/lib/vp-symbols.json"
# In place of one of Cinder's plugins (CINDER_JS_DIR): it writes down what it gets. Loading it takes a while, and so does its
# start: INITIAL_GUILD comes right after the sign-in, which waited for the loading, and is to find the start still running.
mkdir -p "$dir/js/out/gen/plugins/viewRaw"
cat >"$dir/js/out/gen/plugins/viewRaw/index.js" <<'JS'
import definePlugin from "@utils/types";
import { FluxDispatcher } from "@webpack/common";
const work = () => { const until = Date.now() + 500; while (Date.now() < until); };
work();
const got = [];
export default definePlugin({
    name: "FirstEvents", description: "Notes the first events", authors: [], required: true,
    start() { work(); FluxDispatcher.subscribe("ONLY_AT_START", () => { got.push("asked-for-at-start"); }); },
    gateway: { READY: d => ({ ...d, changed: true, name: "Al\0ice", path: "\\u0000" }) },
    flux: {
        INITIAL_GUILD() { got.push("INITIAL_GUILD"); },
        READY() { got.push("READY"); },
        COUNTED(e) { got.push(e.n); },
        LAST() { console.log("first events: " + got.join(" ")); },
    },
});
JS
ulimit -c 0
lib_dir=lib limit=
run() {   # $1: ready, older, flood or alone, $2: a name for the run, $3: broken, when its files are, pipes, or held: the last Discord still ends
    at=$dir/$2
    mkdir -m 700 "$at" "$at/data" "$at/home"   # (Cinder takes no folder that others can look into)
    if [ "${3:-}" = broken ]; then mkdir "$at/data/settings.json"; echo '{"broken' >"$at/data/blocked.json"; fi
    if [ "${3:-}" = pipes ]; then mkfifo "$at/data/settings.json" "$at/data/blocked.json"; fi   # (nobody ever writes into them)
    if [ "${3:-}" = held ]; then
        flock -F "$at/data/core.lock" sleep 5 &
        holder=$!
        while flock -n "$at/data/core.lock" true; do kill -0 "$holder" 2>/dev/null || { ok 1 "something holds the lock"; break; }; sleep 0.1; done
    fi
    echo damaged >"$at/data/login-picture.bin"
    [ "$1" != alone ] || echo '{"plugins":{}}' >"$at/data/settings.json"   # (its backup is made on a thread)
    log=$at/data/cindercore.log
    r=0   # (nothing between env and the program: the first program that has Cinder loaded takes it out of the environment)
    # shellcheck disable=SC2086
    said=$(cd "$dir" && timeout 120 $limit env -i PATH=/usr/bin:/bin HOME="$at/home" ASAN_OPTIONS=detect_leaks=0 LD_PRELOAD="$SAN_PRELOAD$dir/$lib_dir/libcinder.so" \
      CINDER_TARGET="$dir/first" CINDER_DATA_DIR="$at/data" CINDER_JS_DIR="$dir/js" "$dir/first" "$1" "$log" 2>"$at/err") || r=$?
    got=$(sed -n 's/.*first events: //p' "$log" 2>/dev/null || true)
    ok $r "$2: the program ends by itself (exit $r) $(tail -c 300 "$at/err")"
}
says() { case $said in *"$1"*) r=0 ;; *) r=1 ;; esac; ok $r "$2"; }
in_log() { grep -q "$1" "$log" && r=0 || r=1; ok $r "$2"; }

line() { grep -n -m1 "$1" "$log" | cut -d: -f1; }
before() { a=$(line "$1"); b=$(line "$2"); [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ] && r=0 || r=1; ok $r "$3"; }

check_ready() {
says "hooked in: 1 1 1" "what Discord sends and gets is hooked before main()"
says "first frame: 1 1" "so is what Discord needs for its first frame, and it gets its own pictures until a theme is read"
before "hooks: batch session: " "hooks: batch first frame: 2 of 2 in" "that comes after the session's hooks"
[ "$(grep -c "hook asset_embedded_get @ " "$log")" = 1 ] && [ "$(grep -c "asset overrides: on, " "$log")" = 1 ] && r=0 || r=1
ok $r "and once, also when the start goes on on Cinder's thread"
before "the login picture of the last start isn't used: its size is wrong" "hooks: batch first frame: " "the login picture of the last start is looked for before the first frame, in Cinder's folder"
says "asked for everything: 1" "the first sign-in asks for everything"
says "INITIAL_GUILD waited for the plugins to start: 1" "the first event waits for the plugins"
says "READY as a plugin changed it: 1" "a plugin can change READY"
says "without its NUL: 1" "a NUL a plugin put in stays out of it"
[ "$got" = "INITIAL_GUILD READY $(seq -s ' ' 40) asked-for-at-start" ] && r=0 || r=1
ok $r "each event once, in order ($got)"
for hook in "hook gateway_utf8 @ .*MH_OK" "hook ws_buffer_frame_a @ .*MH_OK" "hook ws_buffer_frame_b @ .*MH_OK" "hooks: REST hooks in"; do
    before "$hook" "js: runtime " "before the plugins are compiled: $hook"
done
in_log "gateway: READY, " "the log says that READY came"
grep -q "READY MISSED\|READY PARTIAL" "$log" && r=1 || r=0
ok $r "and not that it was missed: $(grep 'gateway: READY' "$log" || true)"
}
run ready ready
check_ready
run ready "with files that can't be read" broken
check_ready
run ready "with files that nobody could read to the end" pipes
check_ready
run ready "opened again while the last one still ends" held
check_ready
wait "$holder"
holder=
in_log "start: the last Discord was still ending, waited " "the log says that it waited"
in_log "session is hooked before it goes on" "and when the hooks went in"
[ $fail = 0 ] || tail -n 30 "$log"

run older older
says "before the plugins were loaded: 1" "events that wait for nothing pass while the plugins are being loaded"
[ "$got" = "$(seq -s ' ' 240) asked-for-at-start" ] && r=0 || r=1
ok $r "the plugins get each once, in order ($got)"
in_log "came before the plugins had started; they get them now" "the log says so"
[ $fail = 0 ] || tail -n 30 "$log"

run flood flood
says "before the plugins had started: 1" "more than there is room for comes before the plugins have started"
[ "$got" = "$(seq -s ' ' 63)" ] && r=0 || r=1
ok $r "the plugins get what there was room for, without a gap ($got)"
in_log "gateway event(s) after those had no room" "the log says what is missing"
[ $fail = 0 ] || tail -n 30 "$log"

# A map without one of the two functions that send: neither is hooked, what Discord sends still is, and Cinder says so.
mkdir "$dir/part"
ln -s "$lib" "$dir/part/libcinder.so"
sed 's/"ws_buffer_frame_b"/"none"/' "$dir/lib/vp-symbols.json" >"$dir/part/vp-symbols.json"
lib_dir=part
run ready "with a function that isn't found"
lib_dir=lib
says "first frame: 1 1" "that keeps nothing else out"
says "hooked in: 1 0 0" "what isn't sent through both hooks passes none"
says "INITIAL_GUILD waited for the plugins to start: 1" "the first event waits all the same"
in_log "session is NOT hooked as it should be (what it gets: yes, what it sends: no" "the log says what is hooked"
grep -q "is hooked before its main" "$log" && r=1 || r=0
ok $r "and not that all of it is"
[ $fail = 0 ] || tail -n 30 "$log"

# A computer that gives no more threads (root always gets them): the hooks go in, Discord runs on without Cinder's plugins.
if [ "$(id -u)" != 0 ] && command -v prlimit >/dev/null; then
    began=$(date +%s)
    limit="prlimit --nproc=1"
    run alone "without a thread"
    [ $(($(date +%s) - began)) -lt 8 ] && r=0 || r=1
    ok $r "nothing waits for plugins that never come"
    says "hooked in: 1 1 1" "a step that fails doesn't keep the hooks out"
    says "first frame: 1 1" "nor those for the first frame"
    says "READY as it came: 1" "Discord gets its READY"
    in_log "start: settings: " "the log says which step failed"
    in_log "its thread could not be started" "and that Cinder is off"
    [ $fail = 0 ] || tail -n 30 "$log"
fi
exit $fail
