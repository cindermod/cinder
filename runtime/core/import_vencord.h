// A Vencord settings export: the file at the start (import_vencord.cpp) and what is picked on Cinder's page.
#pragma once
#include <cstdint>
#include <filesystem>
#include <string>

// Real exports have some hundred KB, most of them QuickCSS.
constexpr uintmax_t kVencordFileMax = 4u << 20;

// core/js.cpp; js/cinder/vencordImport.js draws it.
bool cinder_js_preview_vencord(const std::string& text, bool from_file, const char* problem = "", uintmax_t max = kVencordFileMax);
void cinder_import_vencord_file(const std::filesystem::path& dir);
