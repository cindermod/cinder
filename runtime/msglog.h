#pragma once
#include <windows.h>
#include <cstdint>
#include <string>

struct MsgLogStats {
    size_t cached = 0, in_cache = 0, deletes_logged = 0, deletes_uncached = 0, edits_logged = 0, parse_errors = 0;
};

void msglog_open(const std::wstring& path);
// t = gateway event name, p/n = raw JSON of the whole frame
void msglog_on_event(const std::string& t, const uint8_t* p, size_t n);
MsgLogStats msglog_stats();
