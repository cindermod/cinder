#pragma once
// The start counter (core/starts.h) for the running Discord. Windows only.
#include <string>

#ifdef _WIN32
// First thing once this process is known to be the one Discord, before any hook. dir: Cinder's
// folder; channel: "" or "-ptb", "-canary"; self: vpcore.dll. False: set nothing up. Discord ended
// right after starting too often; the user has been told (this waits for the window).
bool starts_begin(const std::wstring& dir, const wchar_t* channel, void* self);
// Cinder ends Discord on purpose, or it ran long enough: not a bad start. Any thread.
void starts_ended();
// DllMain's DLL_PROCESS_DETACH: Discord ends by itself. A bad start only with a crash's exit code.
// (A crash or a kill doesn't come through here at all, and stays a bad start.)
void starts_process_ends();
#endif
