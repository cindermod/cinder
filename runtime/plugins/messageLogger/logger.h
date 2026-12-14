#pragma once
#include <windows.h>
#include <cstdint>
#include <string>

struct MsgLogStats {
    size_t cached = 0, in_cache = 0, deletes_logged = 0, deletes_uncached = 0, edits_logged = 0, parse_errors = 0,
           frames_rewritten = 0;
};

void msglog_open(const std::wstring& path);
bool msglog_wants(const std::string& t);
// t = gateway event name, p/n = raw JSON of the whole frame.
// Returns a replacement frame for Phoenix to parse instead, or "" to leave it alone.
std::string msglog_on_event(const std::string& t, const uint8_t* p, size_t n);
MsgLogStats msglog_stats();
// True once the paint hook is live: rewrite with invisible line markers (Vencord look)
// instead of the text-only "-# (edited)" / "deleted" lines.
void msglog_set_styled(bool on);
