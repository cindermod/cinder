#pragma once
// LoadingQuotes: plugin text in place of the tips on Phoenix's connecting screen (core/loading_quotes.cpp,
// js/@api/LoadingQuotes.js).
#include <string>

// Hooks loading_tip_text with the quotes saved in settings.json (Cinder.loadingQuotes) of the plugins
// that are on, so the first connecting screen already has them. Call it before the plugins start
// (vpcore.cpp: early_hooks on Windows, session_hooks on Linux). Logs whether it could be on before the screen's first tip.
void loading_quotes_install();
// The quotes of every source, as JSON {"<plugin>": {"quotes": [...], "discord": bool}}, from JS:
// replaces what the screen shows from now on and saves it for the next start. True when the
// hook is on (this build has loading_tip_text and it checked out).
bool loading_quotes_set(const std::string& json);
// Whether the hook is on.
bool loading_quotes_active();
