#include "core/run_tool.h"
#include <algorithm>
#include <chrono>
#include <cstring>
#include <map>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

#ifdef _WIN32
namespace {
std::wstring wide(const std::string& s) {
    std::wstring w(s.size(), L'\0');
    w.resize((size_t)MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), (int)w.size()));
    return w;
}
struct Handle {
    HANDLE h = nullptr;
    ~Handle() { close(); }
    void close() { if (h) CloseHandle(h); h = nullptr; }
};
struct NoCase { bool operator()(const std::wstring& a, const std::wstring& b) const { return _wcsicmp(a.c_str(), b.c_str()) < 0; } };
std::wstring environment(const RunTool& t) {
    std::map<std::wstring, std::wstring, NoCase> all;
    if (wchar_t* block = GetEnvironmentStringsW()) {
        for (const wchar_t* p = block; *p; p += wcslen(p) + 1)
            if (const wchar_t* eq = wcschr(p + 1, L'=')) all[std::wstring(p, eq)] = eq + 1;
        FreeEnvironmentStringsW(block);
    }
    for (const auto& [name, value] : t.env) if (value.empty()) all.erase(wide(name)); else all[wide(name)] = wide(value);
    std::wstring out;
    for (const auto& [name, value] : all) (out += name + L"=" + value) += L'\0';
    return out += L'\0';
}
}  // namespace

RanTool run_tool(const RunTool& t) {
    RanTool r;
    SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
    Handle read, write, nothing, job;
    if (!CreatePipe(&read.h, &write.h, &inherit, 0)) return r;
    SetHandleInformation(read.h, HANDLE_FLAG_INHERIT, 0);
    nothing.h = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0, nullptr);
    if (nothing.h == INVALID_HANDLE_VALUE) { nothing.h = nullptr; return r; }
    job.h = CreateJobObjectW(nullptr, nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit{};
    limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_PRIORITY_CLASS;
    limit.BasicLimitInformation.PriorityClass = BELOW_NORMAL_PRIORITY_CLASS;
    limit.JobMemoryLimit = t.memory_mb << 20;
    if (!job.h || !SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &limit, sizeof limit)) return r;

    // Only these two handles go to it: Discord has others that could be inherited.
    HANDLE pass[] = {nothing.h, write.h};
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    std::vector<char> space(size);
    auto* list = (LPPROC_THREAD_ATTRIBUTE_LIST)space.data();
    if (!InitializeProcThreadAttributeList(list, 1, 0, &size)) return r;
    STARTUPINFOEXW si{};
    si.StartupInfo.cb = sizeof si;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = nothing.h;
    si.StartupInfo.hStdOutput = si.StartupInfo.hStdError = write.h;
    si.lpAttributeList = list;
    std::wstring line = L"\"" + t.program.wstring() + L"\"", env = environment(t);
    for (const std::string& a : t.args) line += L" " + wide(a);
    PROCESS_INFORMATION pi{};
    const BOOL ok = UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, pass, sizeof pass, nullptr, nullptr) &&
        CreateProcessW(t.program.c_str(), line.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
                       env.data(), t.folder.empty() ? nullptr : t.folder.c_str(), &si.StartupInfo, &pi);
    DeleteProcThreadAttributeList(list);
    if (!ok) return r;
    Handle process{pi.hProcess}, thread{pi.hThread};
    if (!AssignProcessToJobObject(job.h, process.h)) { TerminateProcess(process.h, 1); return r; }
    r.started = true;
    ResumeThread(thread.h);
    write.close();
    const uint64_t end = GetTickCount64() + (uint64_t)t.seconds * 1000;
    // (a process that it leaves behind can keep the pipe open: once it has ended, what is there is read and no more)
    for (bool over = false;;) {
        DWORD there = 0, got = 0;
        if (!PeekNamedPipe(read.h, nullptr, 0, nullptr, &there, nullptr)) break;
        if (there) {
            char buf[4096];
            if (!ReadFile(read.h, buf, (std::min)(there, (DWORD)sizeof buf), &got, nullptr)) break;
            r.output.append(buf, (std::min)((size_t)got, t.output - (std::min)(r.output.size(), t.output)));
            continue;
        }
        if (over) break;
        if (GetTickCount64() > end) { r.too_long = true; TerminateJobObject(job.h, 1); break; }
        over = WaitForSingleObject(process.h, 20) == WAIT_OBJECT_0;
    }
    WaitForSingleObject(process.h, r.too_long ? 5000 : (DWORD)(end > GetTickCount64() ? end - GetTickCount64() : 0));
    DWORD code = 1;
    if (!r.too_long && GetExitCodeProcess(process.h, &code) && code != STILL_ACTIVE) r.code = (int)code;
    return r;
}
#else
static uint64_t now_ms() { return (uint64_t)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
RanTool run_tool(const RunTool& t) {
    RanTool r;
    // Everything that needs memory is ready before the fork: other threads can hold the allocator's lock in it.
    std::vector<std::string> args{t.program.string()}, env;
    args.insert(args.end(), t.args.begin(), t.args.end());
    for (char** e = environ; e && *e; e++) {
        const std::string s = *e, name = s.substr(0, s.find('='));
        if (std::none_of(t.env.begin(), t.env.end(), [&](const auto& v) { return v.first == name; })) env.push_back(s);
    }
    for (const auto& [name, value] : t.env) if (!value.empty()) env.push_back(name + "=" + value);
    auto pointers = [](std::vector<std::string>& v) { std::vector<char*> p; for (std::string& s : v) p.push_back(s.data()); p.push_back(nullptr); return p; };
    std::vector<char*> argv = pointers(args), envp = pointers(env);
    const std::string folder = t.folder.string();
    // Ends the process group once Discord is gone, also after a crash: "alive" ends then, as only Discord can write into it.
    // (PR_SET_PDEATHSIG reaches the program and nothing that it started: g++ has a cc1plus.)
    char sh[] = "/bin/sh", c[] = "-c", wait_and_end[] = "read x; kill -KILL 0";
    char* const watcher[] = {sh, c, wait_and_end, nullptr};
    int out[2], alive[2];
    if (pipe(out) != 0) return r;
    if (pipe(alive) != 0) { close(out[0]); close(out[1]); return r; }
    for (int fd : {out[0], out[1], alive[0], alive[1]}) fcntl(fd, F_SETFD, FD_CLOEXEC);
    const int nothing = open("/dev/null", O_RDONLY | O_CLOEXEC);
    const rlimit memory{(rlim_t)t.memory_mb << 20, (rlim_t)t.memory_mb << 20}, cpu{(rlim_t)t.seconds, (rlim_t)t.seconds};
    const int most = (int)std::min<long>(sysconf(_SC_OPEN_MAX) > 0 ? sysconf(_SC_OPEN_MAX) : 1024, 65536);
    const pid_t pid = fork();
    if (pid == 0) {
        setpgid(0, 0);
        sigset_t none;
        sigemptyset(&none);
        sigprocmask(SIG_SETMASK, &none, nullptr);
        for (int s : {SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT, SIGPIPE, SIGINT, SIGTERM, SIGCHLD}) signal(s, SIG_DFL);
        const pid_t between = fork();   // (it ends at once, so the program has no child that it doesn't know)
        if (between == 0) {
            if (fork() != 0) _exit(0);
            dup2(alive[0], 0); dup2(nothing, 1); dup2(nothing, 2);
            for (int fd = 3; fd < most; fd++) close(fd);
            execve(watcher[0], watcher, envp.data());
            _exit(127);
        }
        while (between > 0 && waitpid(between, nullptr, 0) < 0 && errno == EINTR) { }
        dup2(nothing, 0); dup2(out[1], 1); dup2(out[1], 2);
        for (int fd = 3; fd < most; fd++) close(fd);
        setpriority(PRIO_PROCESS, 0, 10);
#ifdef __linux__
        setrlimit(RLIMIT_AS, &memory);
#endif
        setrlimit(RLIMIT_CPU, &cpu);
        if (!folder.empty() && chdir(folder.c_str()) != 0) _exit(127);
        execve(argv[0], argv.data(), envp.data());
        _exit(127);
    }
    close(out[1]);
    if (nothing >= 0) close(nothing);
    close(alive[0]);
    if (pid < 0) { close(out[0]); close(alive[1]); return r; }
    (void)memory;
    setpgid(pid, pid);   // (also here: whoever comes first)
    r.started = true;
    const uint64_t end = now_ms() + (uint64_t)t.seconds * 1000;
    int status = 0;
    bool over = false;
    // Not taken off the list yet, so its number stays its own until its group is ended below. An error: Discord waits for
    // any child of its own and was first, so how it ended isn't known (whoever asked looks at what it made).
    auto ended = [&] {
        siginfo_t i{};
        return waitid(P_PID, (id_t)pid, &i, WEXITED | WNOHANG | WNOWAIT) != 0 ? errno != EINTR : i.si_pid == pid;
    };
    for (;;) {
        pollfd p{out[0], POLLIN, 0};
        const int n = poll(&p, 1, over ? 0 : 50);
        if (n > 0) {
            char buf[4096];
            const ssize_t got = ::read(out[0], buf, sizeof buf);
            if (got <= 0) break;
            r.output.append(buf, std::min((size_t)got, t.output - std::min(r.output.size(), t.output)));
            continue;
        }
        if (over) break;
        if (now_ms() > end) { r.too_long = true; break; }
        over = ended();
    }
    while (!over && !r.too_long) {   // (it closed its output and goes on)
        over = ended();
        if (!over && now_ms() > end) r.too_long = true;
        if (!over) usleep(20000);
    }
    kill(-pid, SIGKILL);   // whatever it left behind, too
    while (waitpid(pid, &status, 0) < 0 && errno == EINTR) { }
    close(out[0]);
    close(alive[1]);
    if (!r.too_long && WIFEXITED(status)) r.code = WEXITSTATUS(status);
    return r;
}
#endif
