// Linux test: os_spawn / os_run (platform/linux/os.cpp) when glibc can't close the inherited
// descriptors. glibc closes them with close_range (Linux 5.9+), else by listing /proc/self/fd, and
// fails the whole spawn when it can do neither. A child process here fakes that with a seccomp
// filter: close_range answers ENOSYS and opening a directory answers ENOENT. Checks that the filter
// really breaks a plain closefrom spawn (so the test can't pass by accident), that os_spawn and
// os_run still start the program (with the descriptors), that this is logged once and later spawns
// skip the closing, that a missing program is still a failure, and that without the filter fd 77
// stays out of the child.
// Run: runtime/test/linux_spawn_test.sh (Linux only).
#include <fcntl.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <spawn.h>
#include <stddef.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
#include <cerrno>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <sstream>
#include <string>

#include "platform/linux/os.h"

static std::string g_dir;
void vp_log(const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char buf[512];
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    std::ofstream(g_dir + "/vp.log", std::ios::app) << buf << "\n";
}

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
    fflush(stdout);
}
static std::string slurp(const std::string& f) {
    std::ifstream in(f);
    std::stringstream ss;
    ss << in.rdbuf();
    return ss.str();
}
static int count(const std::string& hay, const std::string& needle) {
    int c = 0;
    for (size_t i = hay.find(needle); i != std::string::npos; i = hay.find(needle, i + 1)) c++;
    return c;
}
// Waits for the detached child's marker file (os_spawn doesn't wait).
static std::string wait_file(const std::string& f) {
    for (int i = 0; i < 500; i++) {
        std::string s = slurp(f);
        if (!s.empty() && s.back() == '\n') return s;
        usleep(10000);
    }
    return slurp(f);
}

// close_range -> ENOSYS (a kernel before 5.9); openat/open with O_DIRECTORY -> ENOENT (no /proc).
static bool no_close_range_no_proc() {
#ifndef __NR_close_range
#define __NR_close_range 436
#endif
    struct sock_filter f[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_close_range, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_openat, 0, 3),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[2])),
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, O_DIRECTORY, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOENT),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    struct sock_fprog prog = {(unsigned short)(sizeof f / sizeof f[0]), f};
    return prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == 0 && prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog) == 0;
}

// The fake program: writes "<tag> 77=open|closed" to its marker file.
static std::string g_prog;

static void filtered_run() {
    if (!no_close_range_no_proc()) {
        check("seccomp filter installed", false);
        return;
    }
    // The filter really breaks closing: a plain spawn with closefrom fails.
    {
        posix_spawn_file_actions_t fa;
        posix_spawn_file_actions_init(&fa);
        posix_spawn_file_actions_addclosefrom_np(&fa, 3);
        const char* a[] = {"true", nullptr};
        pid_t pid;
        int rc = posix_spawnp(&pid, "true", &fa, nullptr, (char* const*)a, environ);
        posix_spawn_file_actions_destroy(&fa);
        if (rc == 0) waitpid(pid, nullptr, 0);
        check("filtered: a plain closefrom spawn fails (the filter works)", rc != 0);
    }
    std::string m1 = g_dir + "/m1", m2 = g_dir + "/m2";
    const char* a1[] = {g_prog.c_str(), m1.c_str(), "first", nullptr};
    check("filtered: os_spawn still starts the program", os_spawn(a1));
    std::string out = wait_file(m1);
    check("filtered: the program ran", out.rfind("first ", 0) == 0);
    check("filtered: fd 77 was inherited (the trade)", out.find("77=open") != std::string::npos);
    std::string log = slurp(g_dir + "/vp.log");
    check("filtered: logged once, with the reason", count(log, "could not close inherited descriptors") == 1 &&
                                                        log.find("No such file or directory") != std::string::npos);

    const char* a2[] = {g_prog.c_str(), m2.c_str(), "second", nullptr};
    check("filtered: a later os_spawn starts too", os_spawn(a2));
    check("filtered: ... and ran", wait_file(m2).rfind("second ", 0) == 0);
    int st = 0;
    const char* echo[] = {"echo", "hi", nullptr};
    check("filtered: os_run gives the output", os_run(echo, &st) == "hi\n" && st == 0);
    check("filtered: not logged again", count(slurp(g_dir + "/vp.log"), "could not close") == 1);

    const char* missing[] = {"cinder-no-such-program", nullptr};
    check("filtered: a missing program is still a failure", !os_spawn(missing));
}

int main(int argc, char** argv) {
    if (argc < 3) {
        fprintf(stderr, "usage: linux_spawn_test DIR PROG\n");
        return 2;
    }
    g_dir = argv[1];
    g_prog = argv[2];
    dup2(open("/dev/null", O_RDONLY), 77);   // not close-on-exec: as Phoenix's own descriptors can be

    // Unfiltered first: closing works, so fd 77 stays out of the child and nothing is logged.
    std::string m0 = g_dir + "/m0";
    const char* a0[] = {g_prog.c_str(), m0.c_str(), "plain", nullptr};
    check("plain: os_spawn starts the program", os_spawn(a0));
    std::string out = wait_file(m0);
    check("plain: fd 77 was closed in the child", out.find("77=closed") != std::string::npos);
    check("plain: nothing logged", slurp(g_dir + "/vp.log").empty());

    // A program that may hang, or never stop writing
    auto now = [] { timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; };
    int rc = 0;
    const char* slow[] = {"sh", "-c", "echo first; sleep 30", nullptr};
    double from = now();
    check("os_run_for: one that hangs is ended in time, without an answer", os_run_for(slow, &rc, 300, 1000).empty() && rc == -1 && now() - from < 5);
    const char* closed[] = {"sh", "-c", "echo first; exec >&-; sleep 30", nullptr};
    from = now();
    check("os_run_for: also one that has said all it says", os_run_for(closed, &rc, 300, 1000).empty() && rc == -1 && now() - from < 5);
    const char* fine[] = {"sh", "-c", "printf 'a b'; exit 3", nullptr};
    check("os_run_for: what it says and its status", os_run_for(fine, &rc, 20000, 1000) == "a b" && rc == 3);
    check("os_run_for: more than it may say is nothing", os_run_for(fine, &rc, 20000, 2).empty() && rc == -1);
    const char* none[] = {"cinder-no-such-program", nullptr};
    check("os_run_for: a missing program", os_run_for(none, &rc, 1000, 1000).empty() && rc == -1);

    auto report = [](const char* name) { return os_support_report((g_dir + "/" + name).c_str()); };
    check("the support report, without the last line's end", report("good") == "Cinder support report\nSystem: Linux (x86_64)");
    check("... not one that ended with an error", report("failed").empty());
    check("... nor what another program says", report("other").empty());
    check("... nor one without an end", report("endless").empty());
    check("... nor without a launcher", report("missing").empty() && os_support_report(nullptr).empty() && os_support_report("").empty());

    // The filtered part runs in a child process, so the filter stays out of this one; its results
    // come back on stdout (shared) and its exit status carries its failure count.
    fflush(stdout);
    pid_t pid = fork();
    if (pid == 0) {
        n = bad = 0;
        filtered_run();
        fflush(stdout);
        _exit(bad ? 1 : 0);
    }
    int st = 0;
    waitpid(pid, &st, 0);
    bool child_ok = WIFEXITED(st) && WEXITSTATUS(st) == 0;
    check("filtered part passed", child_ok);

    printf("%d/%d passed\n", n - bad, n);
    return bad ? 1 : 0;
}
