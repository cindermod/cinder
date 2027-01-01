// A stand-in for Phoenix, started with a finished libcinder.so in LD_PRELOAD (linux_start_test.sh). It has
// nothing of Discord in it: a crash report gate where the symbol map says it is, no network, and a normal end.
//   phoenix map                     prints a symbol map for this program: the gate, the question and nothing else
//   phoenix run on|off SECOND LOG TEXT   waits until LOG has TEXT, looks at what Cinder did and ends. on|off: whether crash
//                                   reports are still on. SECOND: "" or the LD_PRELOAD of a second start in between
//   phoenix second on|off           Cinder isn't in this one: nothing but its constructor ran
//   phoenix stuck                   opened while the last one doesn't end: it runs without Cinder, after a wait
//   phoenix beside                  opened while one with another folder runs: it runs without Cinder, at once
//   phoenix ends SECONDS            what goes on a while and then ends with a lot of memory, which takes the system some time
//   phoenix child                   a program that Phoenix starts: libcinder.so isn't in it, another library is
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <link.h>
#include <netdb.h>
#include <spawn.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>
#include <vector>

extern char** environ;

// gate(1): 1 with crash reports on. The je is what Cinder turns into a jmp (core/vpcore.cpp crash_reports_off).
extern "C" int gate(int on);
extern "C" const unsigned char gate_branch[];
asm(R"(
    .text
    .globl gate, gate_branch
    .type gate, @function
gate:
    test %edi, %edi
gate_branch:
    je 1f
    mov $1, %eax
    ret
1:  xor %eax, %eax
    ret
    .size gate, . - gate
)");

// question(1): "does this user have access?", as Discord's ends: what it asks says no (2: nobody is signed in yet). Cinder
// changes the sete into a yes (core/app_access.h).
extern "C" int question(int signed_in);
extern "C" const unsigned char question_answer[];
asm(R"(
    .text
    .globl question, question_answer
    .type question, @function
question:
    mov $2, %al
    test %edi, %edi
    je 1f
    push %rax
    call evaluator
    cmp $1, %al
question_answer:
    sete %al
    add $8, %rsp
1:  movzbl %al, %eax
    ret
    .size question, . - question
evaluator:
    xor %eax, %eax
    ret
)");

// No library in this process reaches anybody: Cinder's plugins ask here before they ask libc.
static std::atomic<int> g_refused{0};
extern "C" int connect(int, const sockaddr*, socklen_t) { g_refused++; errno = ECONNREFUSED; return -1; }
extern "C" int getaddrinfo(const char*, const char*, const addrinfo*, addrinfo** out) { g_refused++; *out = nullptr; return EAI_FAIL; }

static int g_bad = 0;
static void check(const char* what, bool ok) {
    printf("%s %s\n", ok ? "PASS" : "FAIL", what);
    if (!ok) g_bad = 1;
}

static std::string slurp(const char* path) {
    std::ifstream f(path);
    return {std::istreambuf_iterator<char>(f), {}};
}

static bool mapped(const char* name) { return slurp("/proc/self/maps").find(name) != std::string::npos; }

static int threads() {
    int n = 0;
    if (DIR* d = opendir("/proc/self/task")) {
        while (dirent* e = readdir(d)) n += e->d_name[0] != '.';
        closedir(d);
    }
    return n;
}

// This program again, through posix_spawnp as Phoenix does it (Cinder's own stands in front of libc's). Its exit code.
static int again(std::vector<const char*> args, std::vector<std::string> env = {}) {
    static char self[4096];
    ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
    if (n <= 0) return -1;
    args.insert(args.begin(), self);
    args.push_back(nullptr);
    std::vector<char*> envp;
    for (char** e = environ; *e; e++) envp.push_back(*e);
    for (auto& e : env) envp.push_back(e.data());
    envp.push_back(nullptr);
    pid_t pid = 0;
    int status = 0;
    if (posix_spawnp(&pid, self, nullptr, nullptr, (char* const*)args.data(), envp.data()) != 0) return -1;
    return waitpid(pid, &status, 0) == pid && WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

// As Phoenix does it at the beginning of its main(): only the one that gets its app.lock goes on. The lock stays with the process.
static bool take(const char* name) {
    const int fd = open((std::string(getenv("HOME")) + "/" + name).c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
    return fd >= 0 && flock(fd, LOCK_EX | LOCK_NB) == 0;
}

int main(int argc, char** argv) {
    setvbuf(stdout, nullptr, _IOLBF, 0);
    const std::string mode = argc > 1 ? argv[1] : "";
    if (mode == "map") {
        uintptr_t base = 0;
        dl_iterate_phdr([](dl_phdr_info* i, size_t, void* out) { *(uintptr_t*)out = i->dlpi_addr; return 1; }, &base);   // the first is this program
        printf(R"({"version": "phoenix-0.0.1", "symbols": {"crash_reports_gate_branch": {"rva": %lu, "head": ")", (unsigned long)((uintptr_t)gate_branch - base));
        for (int i = 0; i < 6; i++) printf("%02x", gate_branch[i]);
        printf(R"("}, "app_access_answer": {"rva": %lu, "head": ")", (unsigned long)((uintptr_t)question_answer - base));
        for (int i = 0; i < 8; i++) printf("%02x", question_answer[i]);
        printf("\"}}, \"fields\": {}}\n");
        return 0;
    }
    if (mode == "child") {
        check("in a program that Phoenix starts: libcinder.so isn't loaded, another preloaded library is", !mapped("/libcinder") && mapped("/other.so"));
        return g_bad;
    }
    if (mode == "second" && argc == 3) {
        check("a second start: Cinder does nothing in it", mapped("/libcinder") && threads() == 1);
        check("a second start: crash reports as in the first", gate(1) == (strcmp(argv[2], "on") == 0));
        const auto from = std::chrono::steady_clock::now();
        check("a second start: it takes a lock, and not the one of the first", take("second.lock") && !take("app.lock"));
        check("a second start: it isn't held up, and Cinder still does nothing in it", threads() == 1 && std::chrono::steady_clock::now() - from < std::chrono::seconds(2));
        return g_bad;
    }
    if (mode == "stuck") {
        const auto from = std::chrono::steady_clock::now();
        const bool got = take("app.lock");
        const auto took = std::chrono::steady_clock::now() - from;
        check("the last one doesn't end: this one goes on after a wait", got && took > std::chrono::seconds(10) && took < std::chrono::seconds(20));
        return g_bad;
    }
    if (mode == "ends" && argc == 3) {
        std::vector<char> memory(400u << 20, 1);
        sleep((unsigned)atoi(argv[2]));
        _exit(memory[memory.size() / 2] - 1);
    }
    if (mode == "beside") {
        const auto from = std::chrono::steady_clock::now();
        const bool got = take("app.lock");
        check("one with another folder runs: this one goes on at once", got && threads() == 1 && std::chrono::steady_clock::now() - from < std::chrono::seconds(2));
        return g_bad;
    }
    if (mode != "run" || argc != 6) return 2;

    check("the lock of the only one is taken", take("app.lock"));
    check("Cinder's thread runs when Phoenix goes on", threads() > 1);
    const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(120);
    bool there = false;
    while (!(there = slurp(argv[4]).find(argv[5]) != std::string::npos) && std::chrono::steady_clock::now() < end)
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
    check((std::string("the start gets to: ") + argv[5]).c_str(), there);
    const char* pre = getenv("LD_PRELOAD");
    check("libcinder.so is out of LD_PRELOAD, another library stays in it", pre && !strstr(pre, "libcinder") && strstr(pre, "/other.so"));
    check("CINDER_TARGET is gone", !getenv("CINDER_TARGET"));
    check(strcmp(argv[2], "on") == 0 ? "crash reports are as they were" : "crash reports are off", gate(1) == (strcmp(argv[2], "on") == 0));
    const char* access = getenv("TEST_ACCESS");
    const bool open = access && strcmp(access, "open") == 0;
    check(open ? "the question about access says yes" : "the question about access says what Discord says", question(1) == (open ? 1 : 0));
    check("with nobody signed in it still says so", question(0) == 2);
    check("the program it starts next ends well", again({"child"}) == 0);
    if (*argv[3]) {
        unsetenv("LD_PRELOAD");
        char self[4096];
        ssize_t n = readlink("/proc/self/exe", self, sizeof self - 1);
        check("a second one beside it ends well",
              again({"second", argv[2]}, {std::string("LD_PRELOAD=") + argv[3], "CINDER_TARGET=" + std::string(self, n > 0 ? (size_t)n : 0)}) == 0);
    }
    printf("(%d connections refused)\n", g_refused.load());
    return g_bad;   // through exit(), with Cinder's threads still running, as when Discord quits
}
