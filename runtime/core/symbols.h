#pragma once
// Symbols from vp-symbols.json (written by the patcher's locators for this exact Discord build).
#include <cstdint>
#include <cstring>
#include <string>

// Installs the map (its JSON text) for the image loaded at image_base; symbol rvas are relative
// to it. Call once, before any lookup.
void cinder_symbols_load(std::string json, uint8_t* image_base);
// From here on this symbol is answered as if the map did not have it (core/broken.h).
void cinder_symbol_block(const std::string& name);

// Phoenix's executable in memory: its base and the end of its mapped image (Windows, Linux).
uint8_t* cinder_exe_base();
uint8_t* cinder_exe_end();

// Address of a symbol whose first bytes still match this build, nullptr otherwise (logged).
uint8_t* cinder_symbol(const char* name);
uint8_t* cinder_symbol_opt(const char* name);   // no log when absent
// Address of a symbol without the first-bytes check, nullptr when absent: for data whose bytes
// change at load (pointers rebased by dyld). The caller must check what it finds there.
uint8_t* cinder_symbol_unchecked(const char* name);
// A symbol's "head" (its first bytes as hex, as the patcher wrote them), "" when absent.
std::string cinder_symbol_head(const char* name);
// Detour (MinHook API) on a verified symbol. Logs the outcome; false if missing or not installed.
bool cinder_hook(const char* name, void* detour, void** orig);

// The build Cinder's fixed struct offsets were checked on. On any other build a subsystem that
// still uses fixed offsets stays off (see cinder_offsets_checked), so a Discord update cannot
// make Cinder read or write the wrong fields.
constexpr const char* kCinderBaseline = "phoenix-2.0.101321";
// The Phoenix version of the symbol map ("phoenix-2.0.101321"), "" if unknown.
const char* cinder_build();
// The same for people: Discord's build number where the map has it ("name", patcher/linux.py), else cinder_build().
const char* cinder_build_name();
bool cinder_is_baseline();
// Whether `build` is a Linux one ("linux-<build id>"). A plugin that names the Windows builds its functions were
// compared on needs no such list there: cinder-scan checks the code it relies on in each build it scans.
inline bool cinder_build_is_scanned(const char* build) { return std::strncmp(build, "linux-", 6) == 0; }
// True on the baseline build. Elsewhere logs "<what> off: ..." once and returns false.
bool cinder_offsets_checked(const char* what);
// A struct offset found by the patcher for this build (patcher/fields.py). On the baseline build
// without a found value it is `baseline`. Unknown: kNoField, and the caller must turn its
// feature off.
constexpr int64_t kNoField = INT64_MIN;
int64_t cinder_field(const char* name, int64_t baseline);
// A field the map may or may not have (newer patchers add it on every build): its value, else
// `absent`, without a log or health entry.
int64_t cinder_field_opt(const char* name, int64_t absent);
