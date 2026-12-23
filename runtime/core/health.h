#pragma once
// What Cinder could and could not set up on this Discord build, in one place: every hook's result,
// every symbol, field or struct-offset check that failed. Kept in memory and written to
// <data dir>/health.json (for `cinder --status` and bug reports) by a thread of its own, at most
// once a second and never from the thread that records, so recording costs a map insert.
// It holds names and reasons only: no ids, no message or account data.
#include <string>

// kind: "hook", "symbol", "field", "offsets" or "startup" (READY, INITIAL_GUILD and the plugins' start: those it
// went on without; IDENTIFY: whether it went by the plugins). ok=false entries say why in `why`.
void cinder_health(const char* kind, const char* name, bool ok, const std::string& why = std::string());
// Whether a feature works on this Discord, from what putting it in really came to: an id of js/cinder.js's FEATURES,
// or "hook.<Plugin>" for a plugin's own native side (core/plugins.h NativePatch). The last answer counts.
void cinder_feature(const char* id, bool on);
// {"<id>": "yes", "missing" (not found in this version of Discord) or "no" (Cinder has nothing for it on this
// platform yet)}, "" before the first one. js/cinder.js gets it as hostInfo().states.
std::string cinder_features_json();
// The current report as JSON: {"build", "entries": [{"kind","name","ok","why"}], "off": n, "features": as above}.
std::string cinder_health_json();
