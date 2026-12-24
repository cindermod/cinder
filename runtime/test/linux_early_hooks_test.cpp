// A stand-in for Discord on Linux: the built libcinder.so is loaded into it as into the real one, with a symbol map of
// its own (--map writes it). It has the pieces Cinder needs to hook what the gateway receives: the slot through which
// from_utf8 is called, the two places that call it for a frame, and the crash reports' switch.
// It hands a READY over as soon as the hook is in. Run by test/linux_early_hooks_test.sh, which reads the log.
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <string_view>
#include <chrono>
#include <thread>
#include <unistd.h>

struct Str { uint32_t tag; const char* p; size_t n; };   // Result<&str, Utf8Error>
extern "C" {
__attribute__((noinline, used)) void* from_utf8(void* out, const char* p, size_t n) {
    *(Str*)out = {0, p, n};
    return out;
}
// Alone on its page: Cinder makes the page read-only again after it changed the slot, as Discord's own is.
struct alignas(4096) Page { void* slot; char rest[4096 - sizeof(void*)]; };
Page got = {(void*)&from_utf8, {}};
void* parse_a(void* out, const char* p, size_t n);
void* parse_b(void* out, const char* p, size_t n);
extern const char ret_a[], ret_b[], gate[], __ehdr_start[];
}
asm(R"(
.text
parse_a:
    subq $8, %rsp
    call *got(%rip)
ret_a:
    addq $8, %rsp
    ret
parse_b:
    subq $8, %rsp
    call *got(%rip)
ret_b:
    addq $8, %rsp
    xorl %ecx, %ecx
    ret
gate:
    je 1f
    nop
1:  ret
)");

static void symbol(const char* name, const void* at, const void* bytes, const char* end) {
    printf("\"%s\": {\"rva\": %llu, \"head\": \"", name, (unsigned long long)((const char*)at - __ehdr_start));
    for (int i = 0; i < (bytes == at ? 4 : 8); i++) printf("%02x", ((const unsigned char*)bytes)[i]);
    printf("\"}%s", end);
}

int main(int argc, char** argv) {
    if (argc > 1 && !strcmp(argv[1], "--map")) {
        const uint64_t to = (uint64_t)((const char*)&from_utf8 - __ehdr_start);
        printf("{\"version\": \"linux-test\", \"symbols\": {");
        symbol("gateway_utf8_got", &got.slot, &to, ", ");
        symbol("gateway_utf8_ret_a", ret_a, ret_a, ", ");
        symbol("gateway_utf8_ret_b", ret_b, ret_b, ", ");
        symbol("crash_reports_gate_branch", gate, gate, "}, \"fields\": {}}\n");
        return 0;
    }
    using clock = std::chrono::steady_clock;
    const auto t0 = clock::now();
    auto ms = [&] { return (long long)std::chrono::duration_cast<std::chrono::milliseconds>(clock::now() - t0).count(); };
    while (__atomic_load_n(&got.slot, __ATOMIC_ACQUIRE) == (void*)&from_utf8) {
        if (ms() > 60000) { puts("no hook in 60 s"); return 1; }
        std::this_thread::sleep_for(std::chrono::microseconds(200));
    }
    const long long in = ms();
    const std::string ready = R"({"t":"READY","s":1,"op":0,"d":{"v":9,"user":{"id":"100000000000000001","username":"alice","discriminator":"0"},)"
                              R"("session_id":"00000000000000000000000000000000","guilds":[],"private_channels":[],"relationships":[],"users":[]}})";
    Str out{};
    parse_a(&out, ready.data(), ready.size());
    printf("hook in after %lld ms, READY handled after %lld ms\n", in, ms());
    if (out.tag || std::string_view(out.p, out.n).find("\"READY\"") == std::string_view::npos) { puts("READY did not come through"); return 1; }
    // the plugins' side of it runs on Cinder's own thread
    std::this_thread::sleep_for(std::chrono::milliseconds(1500));
    fflush(stdout);
    _exit(0);
}
