#pragma once
#include <cstdint>
#include <string>
// Research hooks, only in a build with CINDER_PROBES and there only when the list file exists. See probe.cpp.
void probes_install(const std::wstring& list_path, uint8_t* exe_base);
