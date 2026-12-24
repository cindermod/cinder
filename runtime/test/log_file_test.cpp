// core/log_file.h: only a plain file with one name is a log. Everything here happens in the folder given as argument,
// which the caller has just made and removes; the links in it only point to files in it.
#include "core/log_file.h"
#include <fstream>
#include <initializer_list>
#include <sstream>
#ifdef _WIN32
#pragma comment(lib, "advapi32.lib")
#endif
namespace fs = std::filesystem;

static int bad = 0, total = 0;
// got: in order, so what a run says comes before what it has left behind (the operands of + have no order).
static void check(const char* what, std::initializer_list<std::string> parts, const std::string& want) {
    std::string got;
    for (const auto& p : parts) got += (got.empty() ? "" : "|") + p;
    total++;
    if (got == want) return;
    bad++;
    printf("FAIL %s\n    got  %s\n    want %s\n", what, got.c_str(), want.c_str());
}
static std::string text(const fs::path& p) { std::ifstream f(p, std::ios::binary); std::stringstream s; s << f.rdbuf(); std::string t = s.str(); t.erase(std::remove(t.begin(), t.end(), '\r'), t.end()); return t; }
static void put(const fs::path& p, const std::string& t) { std::ofstream(p, std::ios::binary) << t; }
static const std::string NOTE = std::string(cinder_log_note(false)) + "\n", MINE = "12:00 my own letter\n";

// The log's name: cindercore.log, and vpcore.log as Cinder called it before 1.0.0. Every case runs with both.
static std::string LOG;

// Opens LOG in the folder and writes a line. What was refused, or "no log".
static std::string run(const fs::path& folder, bool ids = false, CinderLogUse use = CinderLogUse::alone) {
    std::vector<std::string> refused;
    FILE* f = cinder_log_open(folder, LOG.c_str(), ids, use, &refused);
    if (f) { fprintf(f, "line\n"); fclose(f); }
    std::string out = f ? "written" : "no log";
    for (const auto& r : refused) out += " " + r;
    return out;
}

static void cases(const fs::path& root, int argc, char** argv) {
    int n = 0;
    auto folder = [&] { fs::path d = root / ("case" + std::to_string(++n)); fs::create_directory(d); return d; };
    std::error_code ec;
    {   // plain ones
        fs::path d = folder();
        check("a new log", {run(d), text(d / LOG)}, "written|" + NOTE + "line\n");
        check("goes on", {run(d), text(d / LOG)}, "written|" + NOTE + "line\nline\n");
        put(d / LOG, "12:00:01.250 old\n"); put(d / "launcher.log", "2026-12-22 12:00:01,250 INFO old\n"); put(d / "install.log.1", NOTE + "kept\n"); put(d / "redirect.log", "");
        check("old ones start again", {run(d), text(d / LOG), text(d / "launcher.log"), text(d / "install.log.1"), text(d / "redirect.log")},
              "written|" + NOTE + "line\n|" + NOTE + "|" + NOTE + "kept\n|");
        fs::create_directory(d / "ptb"); put(d / "ptb" / "launcher.log", "2026-12-22 12:00:01,250 INFO old\n");
        run(d);
        check("another channel's as well", {text(d / "ptb" / "launcher.log")}, NOTE);
    }
    {   // files that only have the name of a log
        fs::path d = folder();
        put(d / LOG, MINE); put(d / "install.log", MINE); put(d / "launcher.log.1", MINE);
        check("somebody's own files stay", {run(d), text(d / LOG), text(d / "install.log"), text(d / "launcher.log.1")}, "no log launcher.log.1 install.log|" + MINE + "|" + MINE + "|" + MINE);
    }
    {   // log-ids.txt was there for one Discord, and another channel's starts without it
        fs::path d = folder();
        const std::string shows = std::string(cinder_log_note(true)) + "\n";
        check("it says that it shows ids", {run(d, true), text(d / LOG)}, "written|" + shows + "line\n");
        check("and goes on saying it while the first one may write them", {run(d, false, CinderLogUse::beside), text(d / LOG)}, "written|" + shows + "line\nline\n");
        check("alone it starts again", {run(d), text(d / LOG)}, "written|" + NOTE + "line\n");
        check("showing ids is said at once", {run(d, true, CinderLogUse::beside), text(d / LOG)}, "written|" + shows + "line\n");
    }
    {   // nobody knows whether another Cinder writes: nothing changes, not even an old log
        fs::path d = folder();
        const std::string shows = std::string(cinder_log_note(true)) + "\n", old = "2026-12-22 12:00:01,250 INFO old\n";
        put(d / LOG, shows + "ids\n"); put(d / "launcher.log", old);
        for (bool ids : {false, true})
            check("without the lock the log stays", {run(d, ids, CinderLogUse::unknown), text(d / LOG), text(d / "launcher.log")}, "no log|" + shows + "ids\n|" + old);
#ifdef _WIN32
        // Two other channels, each with a real mutex that is absent, there, or there and closed to this process.
        const std::wstring name = L"Local\\CinderLogTest-" + std::to_wstring(GetCurrentProcessId()) + L"-";
        SECURITY_DESCRIPTOR nobody; ACL none;
        InitializeAcl(&none, sizeof none, ACL_REVISION);
        InitializeSecurityDescriptor(&nobody, SECURITY_DESCRIPTOR_REVISION);
        SetSecurityDescriptorDacl(&nobody, TRUE, &none, FALSE);
        SECURITY_ATTRIBUTES closed{sizeof closed, &nobody, FALSE};
        HANDLE there = CreateMutexW(nullptr, FALSE, (name + L"found").c_str()), shut = CreateMutexW(&closed, FALSE, (name + L"denied").c_str());
        auto say = [](CinderLogUse u) { return std::string(u == CinderLogUse::alone ? "alone" : u == CinderLogUse::beside ? "beside" : "unknown"); };
        const struct { const wchar_t *first, *second; const char* want; } looks[] = {
            {L"absent", L"absent", "alone"},   {L"absent", L"found", "beside"},   {L"absent", L"denied", "unknown"},
            {L"found", L"absent", "beside"},   {L"found", L"found", "beside"},    {L"found", L"denied", "unknown"},
            {L"denied", L"absent", "unknown"}, {L"denied", L"found", "unknown"},  {L"denied", L"denied", "unknown"}};
        for (const auto& l : looks)
            for (CinderLogUse start : {CinderLogUse::alone, CinderLogUse::unknown}) {   // unknown: its own mutex couldn't be made
                SetLastError(ERROR_FILE_NOT_FOUND);
                const CinderLogUse use = cinder_log_look(cinder_log_look(start, (name + l.first).c_str()), (name + l.second).c_str());
                check(("the other channels: " + fs::path(l.first).string() + ", " + fs::path(l.second).string()).c_str(), {say(start), say(use)},
                      say(start) + "|" + (start == CinderLogUse::unknown ? "unknown" : l.want));
            }
        check("both mutexes of this test were made", {there && shut ? "yes" : "no"}, "yes");
        if (there) CloseHandle(there);
        if (shut) CloseHandle(shut);
#else
        auto lock = [](const fs::path& p) { const CinderLock l = cinder_take_lock(p); return std::string(l == CinderLock::mine ? "mine" : l == CinderLock::others ? "others" : "failed"); };
        fs::create_directory(d / "odd.lock");
        check("the lock: a folder in its place, taken, taken already", {lock(d / "odd.lock"), lock(d / "core.lock"), lock(d / "core.lock")}, "failed|mine|others");
#endif
    }
    {   // a symbolic link
        fs::path d = folder(), letter = d / "letter.txt";
        put(letter, MINE);
        fs::create_symlink(letter, d / LOG, ec);
        if (ec) printf("SKIP symbolic links: %s\n", ec.message().c_str());
        else {
            fs::create_symlink(letter, d / "launcher.log"); fs::create_symlink(d / "nothing", d / "install.log");
            check("links: nothing is written", {run(d), text(letter)}, "no log launcher.log install.log|" + MINE);
            check("and they are still links", {std::to_string(fs::is_symlink(d / LOG)), std::to_string(fs::is_symlink(d / "launcher.log")), std::to_string(fs::exists(d / "nothing"))}, "1|1|0");
        }
    }
    {   // a second name of a file
        fs::path d = folder(), letter = d / "letter.txt";
        put(letter, MINE);
        fs::create_hard_link(letter, d / LOG); fs::create_hard_link(letter, d / "launcher.log.1");
        check("hard links: nothing is written", {run(d), text(letter), std::to_string(fs::hard_link_count(letter))}, "no log launcher.log.1|" + MINE + "|3");
    }
    {   // folders, one that can't be written
        fs::path d = folder();
        fs::create_directory(d / LOG); fs::create_directory(d / "redirect.log");
        check("folders: left alone", {run(d), std::to_string(fs::is_directory(d / LOG))}, "no log redirect.log|1");
        fs::path r = folder();
        put(r / LOG, MINE); put(r / "launcher.log", MINE);
        for (const std::string& f : {LOG, std::string("launcher.log")}) fs::permissions(r / f, fs::perms::owner_read);
#ifndef _WIN32
        if (geteuid() != 0)
#endif
        check("read only: left alone", {run(r), text(r / LOG), text(r / "launcher.log")}, "no log launcher.log|" + MINE + "|" + MINE);
        for (const std::string& f : {LOG, std::string("launcher.log")}) fs::permissions(r / f, fs::perms::owner_all);
    }
    // On Windows a link needs a privilege. The caller can make them: "links" has a link cindercore.log (or vpcore.log) to letter.txt in it, and
    // "junction" is one to the folder "disk".
    if (argc > 2) {
        const fs::path made = argv[2], letter = made / "links" / "letter.txt";
        if (fs::symlink_status(made / "links" / LOG).type() != fs::file_type::not_found) check("a link made by the caller", {run(made / "links"), text(letter)}, "no log|" + MINE);
        check("a junction works", {run(made / "junction"), text(made / "disk" / LOG)}, "written|" + NOTE + "line\n");
        // "channel" has a junction ptb to the folder "projects" in it, where an install.log of somebody's is.
        const fs::path log = made / "projects" / "install.log";
        check("a channel's folder that is a junction", {run(made / "channel"), text(log)}, "written ptb|" + MINE);
    }
    {   // the folder itself is a link: that is how people keep it on another disk
        fs::path real = folder(), link = root / "linked";
        put(real / LOG, "12:00:01.250 old\n");
        fs::create_directory_symlink(real, link, ec);
        if (ec) printf("SKIP a linked folder: %s\n", ec.message().c_str());
        else check("a linked folder works", {run(link), text(real / LOG)}, "written|" + NOTE + "line\n");
        check("a folder that isn't there", {run(root / "nowhere")}, "no log");
        fs::path home = folder(), projects = folder();
        put(projects / "install.log", MINE); put(projects / "launcher.log.1", MINE);
        fs::create_directory_symlink(projects, home / "ptb", ec);
        put(home / "canary", MINE);   // and a file where the other one should be
        if (!ec) check("a channel's folder that is a link: left alone, and named once", {run(home), text(projects / "install.log"), text(projects / "launcher.log.1"), text(home / "canary")},
                       "written ptb canary|" + MINE + "|" + MINE + "|" + MINE);
    }
#ifndef _WIN32
    {   // open to others in an older Cinder; and a lock through a link would make the file behind it
        fs::path d = folder();
        put(d / LOG, "12:00:01.250 old\n");
        fs::permissions(d / LOG, fs::perms(0644));
        check("an old log becomes private", {run(d), std::to_string((int)fs::status(d / LOG).permissions())}, "written|384");
        fs::create_symlink(d / "behind", d / "link.lock");
        check("no lock through a link", {std::to_string(cinder_take_lock(d / "link.lock") == CinderLock::failed), std::to_string(fs::exists(d / "behind"))}, "1|0");
    }
    {   // a long log becomes the older half
        const std::string many(2 << 20, 'x'), was = NOTE + "12:00:01.250 " + many + "\n", older = NOTE + "the one before\n";
        auto sizes = [](const fs::path& p) { return std::to_string(text(p).size()); };
        fs::path d = folder();
        put(d / LOG, NOTE + "short\n");
        check("a short log goes on", {run(d), text(d / LOG), std::to_string(fs::exists(d / (LOG + ".1")))}, "written|" + NOTE + "short\nline\n|0");
        put(d / LOG, was);
        check("a long one gets the older name", {run(d), text(d / LOG), std::to_string(text(d / (LOG + ".1")) == was)}, "written|" + NOTE + "line\n|1");
        put(d / LOG, was); put(d / (LOG + ".1"), older);
        check("in place of the older one before it", {run(d), text(d / LOG), std::to_string(text(d / (LOG + ".1")) == was)}, "written|" + NOTE + "line\n|1");
        put(d / LOG, was); put(d / (LOG + ".1"), older);
        check("not beside another Cinder", {run(d, false, CinderLogUse::beside), sizes(d / LOG), text(d / (LOG + ".1"))}, "written|" + std::to_string(was.size() + 5) + "|" + older);
        put(d / LOG, was); put(d / (LOG + ".1"), MINE);
        check("somebody's own file with the older name stays", {run(d), text(d / LOG), text(d / (LOG + ".1"))}, "written " + LOG + ".1|" + NOTE + "line\n|" + MINE);
        fs::remove(d / (LOG + ".1")); put(d / "letter.txt", MINE); fs::create_symlink(d / "letter.txt", d / (LOG + ".1")); put(d / LOG, was);
        check("a link as well", {run(d), text(d / LOG), text(d / "letter.txt"), std::to_string(fs::is_symlink(d / (LOG + ".1")))}, "written " + LOG + ".1|" + NOTE + "line\n|" + MINE + "|1");
        fs::path e = folder();
        put(e / LOG, NOTE + many + "\n");
        run(e, true);
        check("the first line of the new one says that it shows ids", {text(e / LOG)}, std::string(cinder_log_note(true)) + "\nline\n");
    }
    {   // a pipe, which would hold up the start, and somebody else's folder
        fs::path d = folder();
        mkfifo((d / LOG).c_str(), 0600);
        check("a pipe", {run(d)}, "no log");
        CinderLogGot got = CinderLogGot::none;
        if (geteuid() != 0) check("somebody else's folder", {std::to_string(cinder_log_open_fd("/etc", LOG, true, &got)), std::to_string(got == CinderLogGot::refused), std::to_string(fs::exists("/etc/" + LOG))}, "-1|1|0");
    }
#endif
}

int main(int argc, char** argv) {
    if (argc < 2) return 2;
    const fs::path root = fs::path(argv[1]);
    if (!fs::is_empty(root)) { printf("the folder must be empty\n"); return 2; }
    for (const char* name : {"cindercore.log", "vpcore.log"}) {
        LOG = name;
        const fs::path d = root / fs::path(name).stem();
        fs::create_directory(d);
        cases(d, argc, argv);
    }
    {   // an update from a test build that wrote vpcore.log: it stays as it is beside the new log
        const fs::path d = root / "update";
        fs::create_directory(d);
        LOG = "cindercore.log";
        put(d / "vpcore.log", NOTE + "a line of the old build\n"); put(d / "vpcore.log.1", NOTE + "older\n");
        check("the old log stays", {run(d), text(d / "cindercore.log"), text(d / "vpcore.log"), text(d / "vpcore.log.1")},
              "written|" + NOTE + "line\n|" + NOTE + "a line of the old build\n|" + NOTE + "older\n");
        put(d / "vpcore.log", MINE);
        check("and somebody's own vpcore.log too", {run(d), text(d / "vpcore.log")}, "written vpcore.log|" + MINE);
    }
    {   // what one run writes
        CinderLogLimit l;
        auto pass = [&](const char* fmt) { const char* p = l.pass(fmt); return std::string(p == fmt ? "as it is" : !p ? "nothing" : p == CinderLogLimit::kLast ? "the last line" : p); };
        check("up to the limit", {pass("%s")}, "as it is");
        l.bytes = CinderLogLimit::kBytes + 1;
        check("a crash is written after it, also on Windows", {pass("crash? exception %08lx"), pass("%s"), pass("%s"), pass("crash?   stack[%d] %s")}, "as it is|the last line|nothing|as it is");
    }
    printf("%d/%d\n", total - bad, total);
    return bad != 0;
}
