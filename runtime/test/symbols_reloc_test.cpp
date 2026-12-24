// core/symbols.cpp's head check on a data symbol that holds pointers, in a real image Windows has
// moved (this test's own exe, ASLR): the map has the file's bytes, the loaded image the pointers
// the loader changed. As settings_category_table on Phoenix for Windows ARM64 (+8: a pointer), which
// before this check was "bytes at ... do not match this build". Also: a wrong byte beside the
// pointers, a pointer that is off, a head that starts or ends inside a pointer, and an image that
// isn't a loaded module (a test's own array) stay mismatches.
//   test\symbols_reloc_test.cmd (from runtime\); x64, and for ARM64 with platform\win_arm64\include's MinHook.h
#include <windows.h>
#include "core/health.h"
#include "core/hook_batch.h"
#include "core/log.h"
#include "core/symbols.h"
#include <MinHook.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

static std::vector<std::string> g_log;
void vp_log(const char* fmt, ...) {
    char buf[2048];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    g_log.push_back(buf);
}
void cinder_health(const char*, const char*, bool, const std::string&) {}
MH_STATUS WINAPI MH_CreateHook(LPVOID, LPVOID, LPVOID*) { return MH_OK; }
MH_STATUS WINAPI MH_EnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_DisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueEnableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_QueueDisableHook(LPVOID) { return MH_OK; }
MH_STATUS WINAPI MH_ApplyQueued() { return MH_OK; }
const char* WINAPI MH_StatusToString(MH_STATUS) { return "MH_OK"; }

static int g_checks = 0, g_fail = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_fail++; printf("FAIL line %d: %s\n", __LINE__, #c); } } while (0)

// A table as Phoenix's category table starts: a number, then pointers into the image (base
// relocations, DIR64), then a number. In .rdata, as the loader leaves it.
static int g_a = 1, g_b = 2;
struct Table { uint64_t count; const void* first; const void* second; uint64_t tail; };
extern "C" const Table kTable = {1, &g_a, &g_b, 0x1122334455667788ull};

// The file's bytes at rva (from this exe's file on disk), or empty.
static std::string file_bytes(const uint8_t* base, uint64_t rva, size_t n) {
    wchar_t path[MAX_PATH];
    if (!GetModuleFileNameW(nullptr, path, MAX_PATH)) return {};
    FILE* f = nullptr;
    if (_wfopen_s(&f, path, L"rb") || !f) return {};
    std::string all;
    char buf[65536];
    for (size_t k; (k = fread(buf, 1, sizeof buf, f)) > 0;) all.append(buf, k);
    fclose(f);
    auto* nt = (const IMAGE_NT_HEADERS*)(base + ((const IMAGE_DOS_HEADER*)base)->e_lfanew);
    auto* sec = IMAGE_FIRST_SECTION(nt);
    for (WORD i = 0; i < nt->FileHeader.NumberOfSections; i++)
        if (rva >= sec[i].VirtualAddress && rva + n <= (uint64_t)sec[i].VirtualAddress + sec[i].SizeOfRawData) {
            uint64_t at = sec[i].PointerToRawData + (rva - sec[i].VirtualAddress);
            return at + n <= all.size() ? all.substr((size_t)at, n) : std::string();
        }
    return {};
}

static std::string hex(const std::string& b) {
    static const char* d = "0123456789abcdef";
    std::string s;
    for (unsigned char c : b) { s += d[c >> 4]; s += d[c & 15]; }
    return s;
}

int main() {
    uint8_t* base = (uint8_t*)GetModuleHandleW(nullptr);
    const uint64_t rva = (uint64_t)((const uint8_t*)&kTable - base);
    const std::string file = file_bytes(base, rva, sizeof kTable);
    CHECK(file.size() == sizeof kTable);
    if (file.size() != sizeof kTable) { printf("FAIL: the table's bytes in the file not found\n"); return 1; }
    // the case: the loader moved the image, so the pointers differ from the file's
    CHECK(memcmp(file.data(), &kTable, sizeof kTable) != 0);
    CHECK(memcmp(file.data(), &kTable, 8) == 0 && memcmp(file.data() + 24, &kTable.tail, 8) == 0);
    if (memcmp(file.data(), &kTable, sizeof kTable) == 0) printf("note: this run's image was not moved: nothing to show\n");

    std::string wrong_byte = file, wrong_ptr = file;
    wrong_byte[1] ^= 1;                      // the count, not a pointer
    wrong_ptr[8] ^= 8;                       // the first pointer, 8 bytes off
    const std::string map = "{\"version\": \"1\", \"symbols\": {"
        "\"table\": {\"rva\": " + std::to_string(rva) + ", \"head\": \"" + hex(file) + "\"}, "
        "\"head16\": {\"rva\": " + std::to_string(rva) + ", \"head\": \"" + hex(file.substr(0, 16)) + "\"}, "
        "\"inside\": {\"rva\": " + std::to_string(rva + 4) + ", \"head\": \"" + hex(file.substr(4, 8)) + "\"}, "
        "\"ends_inside\": {\"rva\": " + std::to_string(rva + 20) + ", \"head\": \"" + hex(file.substr(20, 4)) + "\"}, "
        "\"no_pointer\": {\"rva\": " + std::to_string(rva + 24) + ", \"head\": \"" + hex(file.substr(24, 8)) + "\"}, "
        "\"wrong_byte\": {\"rva\": " + std::to_string(rva) + ", \"head\": \"" + hex(wrong_byte) + "\"}, "
        "\"wrong_ptr\": {\"rva\": " + std::to_string(rva) + ", \"head\": \"" + hex(wrong_ptr) + "\"}}}";
    cinder_symbols_load(map, base);
    CHECK(cinder_symbol("table") == (const uint8_t*)&kTable);              // the Surface's case
    CHECK(cinder_symbol("head16") == (const uint8_t*)&kTable);             // 16 bytes, as Phoenix's map
    CHECK(cinder_symbol("inside") == (const uint8_t*)&kTable + 4);         // starts inside the count, ends inside a pointer
    CHECK(cinder_symbol("ends_inside") == (const uint8_t*)&kTable + 20);   // the second pointer's last 4 bytes
    CHECK(cinder_symbol("no_pointer") == (const uint8_t*)&kTable + 24);    // plain, as before
    CHECK(cinder_symbol("wrong_byte") == nullptr);
    CHECK(cinder_symbol("wrong_ptr") == nullptr);
    int moved = 0;
    for (auto& l : g_log) moved += l.find("pointer(s) the loader moved") != std::string::npos;
    CHECK(moved == 4);                                                     // table, head16, inside, ends_inside

    // not a loaded module: no relocations looked for, the plain check only
    alignas(16) static uint8_t image[0x1000] = {};
    auto* dos = (IMAGE_DOS_HEADER*)image;
    dos->e_magic = IMAGE_DOS_SIGNATURE;
    dos->e_lfanew = 0x40;
    auto* nt = (IMAGE_NT_HEADERS64*)(image + 0x40);
    nt->Signature = IMAGE_NT_SIGNATURE;
    nt->OptionalHeader.Magic = IMAGE_NT_OPTIONAL_HDR64_MAGIC;
    nt->OptionalHeader.SizeOfImage = sizeof image;
    image[0x800] = 0x55;
    cinder_symbols_load(R"({"version": "1", "symbols": {"same": {"rva": 2048, "head": "55"}, "other": {"rva": 2048, "head": "56"}}})", image);
    CHECK(cinder_symbol("same") == image + 0x800);
    CHECK(cinder_symbol("other") == nullptr);

    printf("%s: %d of %d checks failed\n", g_fail ? "FAIL" : "PASS", g_fail, g_checks);
    return g_fail ? 1 : 0;
}
