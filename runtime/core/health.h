#pragma once
// What Cinder could and could not set up on this Discord build, in one place: every hook's result,
// every symbol, field or struct-offset check that failed. Kept in memory and written to
// <data dir>/health.json (for `cinder --status` and bug reports) by a thread of its own, at most
// once a second and never from the thread that records, so recording costs a map insert.
// It holds names and reasons only: no ids, no message or account data.
#include <string>

// kind: "hook", "symbol", "field", "offsets", "file" (one of Cinder's that couldn't be written) or "startup" (READY, INITIAL_GUILD and the plugins' start: those it
// went on without; IDENTIFY: whether it went by the plugins) or "access" (Linux: Discord's "No Access" page; nothing when the user
// chose to leave it). ok=false entries say why in `why`.
void cinder_health(const char* kind, const char* name, bool ok, const std::string& why = std::string());
// The bundled plugins that lack something on this Discord, once the hooks are in: [{"name", "on" (the user has it
// switched on), "off" (it can do nothing, and why) or "lacks" (what of it doesn't work)}]. Not the user's own plugins.
void cinder_health_plugins(const std::string& json);
// The current report as JSON: {"build", "entries": [{"kind","name","ok","why"}], "off": n, "features": {id: {"state":
// "yes", "missing" (not in this version of Discord) or "no" (nothing for it on this platform yet), "why"}} (core/features.h),
// "plugins": as above, "release": Discord's version where "build" isn't one (Linux)}. The last three only once known. "safe": true
// after a start with plugins off (core/safe_mode.h): their native sides stay out then, so "plugins" isn't the whole list.
std::string cinder_health_json();
