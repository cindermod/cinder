// A stand-in for Phoenix that the built libcinder.so is preloaded into (test/preload_test.sh). It has
// the few functions that Cinder looks for in a program before main(), and nothing of Discord.
//   preload_test map            the symbol map for this program (vp-symbols.json)
//   preload_test allow FOLDER KEY   user-plugins.json with the user's yes for the user plugin KEY in this data folder
//   preload_test loaded         until the log says that the plugins started, then exit()
//   preload_test exit MS [keyboard]   exit() after MS milliseconds, whatever Cinder is doing
//   preload_test saved N        exit() once the test's plugin has saved its Nth value; prints the last one it said
//   preload_test full           exit() soon after the log says that nothing more goes into it
//   preload_test keyboard       makes a wl_keyboard as Phoenix does, then as loaded
//   preload_test crash HOW      as loaded, then a crash: null, null-handler, null-once, overflow, threads, abort, raise
//   preload_test ignored        as loaded, with a SIGSEGV that was sent while it is ignored
#include <dlfcn.h>
#include <link.h>
#include <signal.h>
#include <unistd.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <sstream>
#include <string>
#include <thread>
#include "core/user_plugins.h"

void vp_log(const char*, ...) {}

// gate: a check with a "je" for crash_reports_gate_branch. clone: the shape gateway_out.cpp reads
// (the lea at +16). frame_a and frame_b: something that can be hooked.
__asm__(R"(
    .text
    .p2align 4
gate:
    test %edi, %edi
gate_branch:
    je 1f
    mov $1, %eax
    ret
1:  xor %eax, %eax
    ret
    .p2align 4
clone:
    mov %rcx, %rax
    mov %r8, 8(%rcx)
    mov %r9, 16(%rcx)
    andq $0, 24(%rcx)
    lea clone(%rip), %rcx
    ret
    .p2align 4
frame_a:
    mov %rdi, %rax
    mov %rsi, %rdx
    mov %rdx, %rcx
    ret
    .p2align 4
frame_b:
    mov %rsi, %rax
    mov %rdi, %rdx
    mov %rdx, %rcx
    ret
    .p2align 4
)");
extern "C" const uint8_t gate[], gate_branch[], clone_[] __asm__("clone"), frame_a[], frame_b[];

static void print_map() {
    uintptr_t base = 0;
    dl_iterate_phdr([](dl_phdr_info* i, size_t, void* out) { *(uintptr_t*)out = i->dlpi_addr; return 1; }, &base);
    const struct { const char* name; const uint8_t* at; int bytes; } all[] = {
        {"crash_reports_gate_branch", gate_branch, 2}, {"bytes_static_clone", clone_, 16},
        {"ws_buffer_frame_a", frame_a, 8}, {"ws_buffer_frame_b", frame_b, 8}};
    printf("{\"version\": \"test\", \"fields\": {}, \"symbols\": {");
    const char* sep = "";
    for (const auto& s : all) {
        printf("%s\"%s\": {\"rva\": %llu, \"head\": \"", sep, s.name, (unsigned long long)((uintptr_t)s.at - base));
        for (int i = 0; i < s.bytes; i++) printf("%02x", s.at[i]);
        printf("\"}");
        sep = ", ";
    }
    printf("}}\n");
}

static std::string log_text() {
    std::ifstream f(std::string(getenv("CINDER_DATA_DIR")) + "/cindercore.log");
    if (!f) f.open(std::string(getenv("CINDER_DATA_DIR")) + "/vpcore.log");   // a build from before 1.0.0 (test/bench_compare.py)
    std::stringstream s;
    s << f.rdbuf();
    return s.str();
}
static bool wait_for(const char* text) {
    for (int i = 0; i < 6000; i++) {
        if (log_text().find(text) != std::string::npos) return true;
        usleep(10000);
    }
    fprintf(stderr, "the log never said \"%s\"\n", text);
    return false;
}

static int on_key(const void*, void*, uint32_t, const void*, void*) { return 0; }
static bool make_keyboard() {
    void* h = dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_LOCAL);
    auto add = h ? (int (*)(void*, int (*)(const void*, void*, uint32_t, const void*, void*), const void*, void*))dlsym(h, "wl_proxy_add_dispatcher") : nullptr;
    return add && add((void*)"wl_keyboard", on_key, nullptr, nullptr) == 0;
}

// What a crash reporter or Rust's runtime does: it says so, and lets the default action end the program.
static void own_handler(int sig, siginfo_t*, void*) {
    static const char said[] = "own handler\n";
    (void)!write(1, said, sizeof said - 1);
    signal(sig, SIG_DFL);
}

// One that counts on SA_RESETHAND: it only returns, and the next fault is the system's.
static void once_handler(int, siginfo_t*, void*) {
    static const char said[] = "own handler\n";
    (void)!write(1, said, sizeof said - 1);
}

__attribute__((noinline)) static int deeper(int n) {
    if (n < 0) return 0;
    volatile char here[200];
    here[n % 200] = (char)n;
    return deeper(n + 1) + here[(n + 1) % 200];
}

__attribute__((noinline)) static void crash(const char* how) {
    const bool once = !strcmp(how, "null-once");
    if (once || !strcmp(how, "null-handler")) {
        struct sigaction a = {};
        a.sa_sigaction = once ? once_handler : own_handler;
        a.sa_flags = SA_SIGINFO | (once ? (int)SA_RESETHAND : 0);
        sigaction(SIGSEGV, &a, nullptr);
    }
    if (!strcmp(how, "overflow")) {
        static char other[65536];   // as Rust's runtime gives its threads
        stack_t st = {};
        st.ss_sp = other;
        st.ss_size = sizeof other;
        sigaltstack(&st, nullptr);
        deeper(0);
    }
    if (!strcmp(how, "threads")) {   // what one thread broke, the others run into at the same time
        static pthread_barrier_t together;
        pthread_barrier_init(&together, nullptr, 4);
        for (int i = 0; i < 4; i++) std::thread([] { pthread_barrier_wait(&together); *(volatile int*)8 = 1; }).detach();
        pause();
    }
    if (!strcmp(how, "abort")) abort();
    if (!strcmp(how, "raise")) raise(SIGSEGV);
    volatile int* p = (volatile int*)8;
    *p = 1;
}

int main(int argc, char** argv) {
    const std::string mode = argc > 1 ? argv[1] : "";
    if (mode == "map") { print_map(); return 0; }
    if (mode == "allow" && argc > 3) {
        const std::string data = argv[2];
        const userplugins::Plugin p = userplugins::collect(data + "/userplugins", argv[3], [](const std::string& path, std::string& out) {
            std::ifstream in(path, std::ios::binary);
            out.assign(std::istreambuf_iterator<char>(in), {});
            return (bool)in;
        });
        if (p.files.empty()) return 9;
        userplugins::Record r;
        userplugins::answer(r, p.key, p.hash, true);
        std::ofstream(data + "/user-plugins.json") << userplugins::dump(r);
        return 0;
    }
    const char* pre = getenv("LD_PRELOAD");
    if ((pre && strstr(pre, "libcinder")) || getenv("CINDER_TARGET")) {
        fprintf(stderr, "what Phoenix starts would load Cinder too\n");
        return 3;
    }
    if (((mode == "exit" && argc > 3) || mode == "keyboard") && !make_keyboard()) return 4;
    if (mode == "exit") { usleep(atoi(argv[2]) * 1000); exit(0); }
    if (!wait_for("js: plugins started in ")) return 5;
    if (mode == "crash") { crash(argv[2]); return 6; }
    if (mode == "ignored") { signal(SIGSEGV, SIG_IGN); raise(SIGSEGV); }
    if (mode == "full") {
        if (!wait_for("logs: 5 MB since Discord started")) return 8;
        usleep(300000);   // (what comes now stays out)
    }
    if (mode == "saved") {
        if (!wait_for(("saved " + std::string(argv[2]) + "\n").c_str())) return 7;
        const std::string log = log_text();
        printf("%d\n", atoi(log.c_str() + log.rfind("saved ") + 6));
        fflush(stdout);
    }
    exit(0);
}
