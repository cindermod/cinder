// Linux test: VcNarrator's narrator (plugins/vcNarrator/native.cpp) against a fake speech-dispatcher:
// an SSIP server on a unix socket in this process, and fake `spd-say` / `speech-dispatcher`
// programs first on PATH (linux_vcnarrator_test.sh) that log how they were run. Checks the SSIP
// lines sent, the rate and volume kept per connection, the escaping of lines starting with ".",
// the order of announcements, a refusal (one fresh connection, then dropped), `speech-dispatcher
// --spawn` once when there is no socket, spd-say when there is still none, and a stalled speechd:
// speak() never blocks and drops past 64 queued.
// Run: runtime/test/linux_vcnarrator_test.sh (Linux only).
#include <fcntl.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
#include <atomic>
#include <cstdarg>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "json.hpp"
#include "core/plugins.h"

using json = nlohmann::json;
void vp_log(const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    char buf[512];
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    static std::mutex mu;
    std::lock_guard<std::mutex> lk(mu);
    std::ofstream(std::string(getenv("FAKE_DIR")) + "/vp.log", std::ios::app) << buf << "\n";
}

// The plugin's helpers register themselves here.
static std::map<std::string, NativeHelperFn>& helpers() { static std::map<std::string, NativeHelperFn> m; return m; }
NativeHelper::NativeHelper(const char* p, const char* n, NativeHelperFn f, bool portable) : plugin(p), name(n), fn(f), portable(portable) {
    helpers()[n] = f;
}

static int n = 0, bad = 0;
static void check(const char* name, bool ok) {
    n++;
    if (!ok) bad++;
    printf("%s %s\n", ok ? "PASS" : "FAIL", name);
}
static bool wait_for(const std::function<bool()>& done, int ms = 5000) {
    for (int i = 0; i < ms / 10; i++) {
        if (done()) return true;
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    return done();
}
static std::vector<std::string> lines_of(const std::string& file) {
    std::ifstream f(std::string(getenv("FAKE_DIR")) + "/" + file);
    std::vector<std::string> out;
    for (std::string l; std::getline(f, l);) out.push_back(l);
    return out;
}

// ---- the fake speech-dispatcher: one connection at a time, every line received kept.
// STALL: answers nothing; STALL_AFTER_TEXT: takes SPEAK and the text, never confirms it.
enum Mode { OK, FAIL_SPEAK, STALL, STALL_AFTER_TEXT };
struct Server {
    std::string path;
    std::atomic<Mode> mode{OK};
    std::mutex mu;
    std::vector<std::string> got;   // lines received, CRLF stripped
    std::atomic<int> spoken{0}, connections{0};
    int lfd = -1;
    std::atomic<int> cfd{-1};   // the connection being served
    std::atomic<bool> stop{false};
    std::thread th;

    void start(const std::string& p) {
        path = p;
        unlink(p.c_str());
        lfd = socket(AF_UNIX, SOCK_STREAM, 0);
        sockaddr_un a{};
        a.sun_family = AF_UNIX;
        strcpy(a.sun_path, p.c_str());
        if (bind(lfd, (sockaddr*)&a, sizeof a) != 0 || listen(lfd, 4) != 0) { perror("server"); exit(2); }
        stop = false;
        th = std::thread([this] { run(); });
    }
    void halt() {
        stop = true;
        shutdown(lfd, SHUT_RDWR);
        close(lfd);
        int c = cfd.load();
        if (c >= 0) shutdown(c, SHUT_RDWR);
        th.join();
        unlink(path.c_str());
    }
    void run() {
        while (!stop) {
            int c = accept(lfd, nullptr, nullptr);
            if (c < 0) return;
            connections++;
            cfd = c;
            serve(c);
            cfd = -1;
            close(c);
        }
    }
    void serve(int c) {
        std::string in;
        bool data = false;
        auto say = [&](const char* s) { send(c, s, strlen(s), MSG_NOSIGNAL); };
        for (;;) {
            size_t nl;
            while ((nl = in.find("\r\n")) != std::string::npos) {
                std::string line = in.substr(0, nl);
                in.erase(0, nl + 2);
                { std::lock_guard<std::mutex> lk(mu); got.push_back(line); }
                if (mode == STALL) continue;
                if (data) {
                    if (line == ".") { data = false; spoken++; if (mode != STALL_AFTER_TEXT) say("225-21\r\n225 OK MESSAGE QUEUED\r\n"); }
                } else if (line == "SPEAK") {
                    if (mode == FAIL_SPEAK) { say("401 ERR NOT ALLOWED\r\n"); }
                    else { data = true; say("230 OK RECEIVING DATA\r\n"); }
                } else if (line == "CANCEL SELF") {
                    say("210 OK CANCELED\r\n");
                } else if (line.rfind("SET SELF ", 0) == 0) {
                    say("208 OK SET\r\n");
                } else {
                    say("300 ERR UNKNOWN\r\n");
                }
            }
            char buf[1024];
            ssize_t k = recv(c, buf, sizeof buf, 0);
            if (k <= 0) return;
            in.append(buf, (size_t)k);
        }
    }
    std::vector<std::string> take() { std::lock_guard<std::mutex> lk(mu); auto g = got; got.clear(); return g; }
};

static bool speak(const std::string& text, double volume = 1, double rate = 1) {
    return helpers()["speak"](json::array({text, nullptr, volume, rate})).get<bool>();
}
static bool has_log(const char* what) {
    for (auto& l : lines_of("vp.log")) if (l.find(what) != std::string::npos) return true;
    return false;
}
static std::string join(const std::vector<std::string>& v) {
    std::string s;
    for (auto& x : v) s += (s.empty() ? "" : "|") + x;
    return s;
}

// A fresh process whose first speechd accepts the connection and never answers: it gives up after
// one 2 s wait, without spawning another speechd (that used to cost ~63 s of silence).
static int fresh_stall(const std::string& sock) {
    Server srv;
    srv.mode = STALL;
    srv.start(sock);
    auto t0 = std::chrono::steady_clock::now();
    speak("hello");
    bool gave_up = wait_for([] { return has_log("refused or did not answer"); }, 10000);
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    check("fresh stall: gives up after one reply timeout (under 3 s)", gave_up && ms < 3000);
    check("fresh stall: no speech-dispatcher spawned (one already answered the connect)", lines_of("speech-dispatcher.log").empty());
    check("fresh stall: one connection", srv.connections == 1);
    printf("\n%d/%d passed\n", n - bad, n);
    fflush(stdout);
    _exit(bad ? 1 : 0);
}

int main(int argc, char** argv) {
    std::string dir = getenv("FAKE_DIR");
    std::string sock = dir + "/speech-dispatcher/speechd.sock";
    if (argc > 1 && std::string(argv[1]) == "fresh-stall") return fresh_stall(sock);
    Server srv;
    srv.start(sock);

    check("voices: speech-dispatcher's default voice", helpers()["voices"](json::array())[0]["voiceURI"] == "spd-say");

    check("speak queues and returns at once", speak("hello there"));
    wait_for([&] { return srv.spoken == 1; });
    check("SSIP: client name, message priority (queued, not cancelling), rate 0, volume 100, SPEAK, the text, the end",
          join(srv.take()) == "SET SELF CLIENT_NAME user:cinder:vcnarrator|SET SELF PRIORITY message|SET SELF RATE 0|SET SELF VOLUME 100|SPEAK|hello there|.");

    speak("again");
    wait_for([&] { return srv.spoken == 2; });
    check("same connection, same rate and volume: only SPEAK and the text", join(srv.take()) == "SPEAK|again|.");

    speak(".\n.hidden\nline\r\nlast", 0.5, 2);
    wait_for([&] { return srv.spoken == 3; });
    check("new rate (2x: 63, log3 as on Windows) and volume (0.5: 0); lines starting with . escaped",
          join(srv.take()) == "SET SELF RATE 63|SET SELF VOLUME 0|SPEAK|..|..hidden|line|last|.");

    for (int i = 0; i < 5; i++) speak("n" + std::to_string(i));
    wait_for([&] { return srv.spoken == 8; });
    std::string order;
    for (auto& l : srv.take()) if (l.size() == 2 && l[0] == 'n') order += l[1];
    check("in the order spoken", order == "01234");
    check("one connection for all of it", srv.connections == 1);

    srv.mode = FAIL_SPEAK;
    speak("refused");
    check("SSIP refuses: logged once, dropped", wait_for([] { return has_log("refused or did not answer"); }));
    check("refused: one fresh connection tried", srv.connections == 2);
    check("refused: not handed to spd-say (it talks to the same speechd)", lines_of("spd-say.log").empty());
    srv.mode = OK;
    speak("back");
    wait_for([&] { return srv.spoken == 9; });
    check("next one: the socket again (a new connection, rate/volume set again)",
          srv.connections == 3 && join(srv.take()).find("SET SELF RATE 0|SET SELF VOLUME 100|SPEAK|back") != std::string::npos);
    check("nothing else logged", lines_of("vp.log").size() == 1);

    // speechd took the text, then never confirmed it: not sent again (it would be said twice).
    srv.mode = STALL_AFTER_TEXT;
    int conns = srv.connections;
    speak("only once");
    wait_for([&] { return srv.connections > conns || srv.spoken == 10; });
    std::this_thread::sleep_for(std::chrono::milliseconds(2600));   // past the 2 s reply timeout
    int copies = 0;
    for (auto& l : srv.take()) copies += l == "only once";
    check("accepted then no reply: the text sent once, no retry", copies == 1 && srv.connections == conns);
    srv.mode = OK;
    speak("then");
    wait_for([&] { return srv.spoken == 11; });
    srv.take();

    // stop(): the queue dropped, speechd told to cancel ours.
    helpers()["stop"](json::array());
    check("stop: CANCEL SELF sent", wait_for([&] { for (auto& l : srv.take()) if (l == "CANCEL SELF") return true; return false; }));

    // No socket: `speech-dispatcher --spawn` once; the fake marks it, the test starts listening.
    srv.halt();
    std::thread([&] {
        wait_for([] { return !lines_of("speech-dispatcher.log").empty(); }, 5000);
        srv.start(sock);
    }).detach();
    int before = srv.spoken;
    // A descriptor Phoenix left open without close-on-exec: the spawned speechd must not get it.
    dup2(open("/dev/null", O_RDONLY), 77);
    speak("after spawn");
    check("no socket: speech-dispatcher --spawn, then the socket", wait_for([&] { return srv.spoken == before + 1; }, 6000));
    bool leaked = false;
    for (auto& l : lines_of("fds.log")) leaked |= l == "77";
    check("the spawned speechd got none of Phoenix's other descriptors", !lines_of("fds.log").empty() && !leaked);
    check("spawned (SPEECHD_CMD) with --spawn on the socket looked for",
          join(lines_of("speech-dispatcher.log")) == "--spawn --communication-method unix_socket --socket-path " + sock);

    srv.halt();
    size_t spd = lines_of("spd-say.log").size();
    speak("no daemon");
    wait_for([&] { return lines_of("spd-say.log").size() == spd + 1; });
    check("no socket again: no second spawn, spd-say", lines_of("speech-dispatcher.log").size() == 1 && lines_of("spd-say.log").back() == "-r 0 -i 100 -- no daemon");
    check("the spd-say fallback is logged", has_log("using spd-say"));

    // A stalled speechd: it takes the lines and never answers.
    srv.start(sock);
    srv.mode = STALL;
    auto t0 = std::chrono::steady_clock::now();
    int queued = 0;
    for (int i = 0; i < 100; i++) queued += speak("flood " + std::to_string(i));
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
    check("stalled: 100 speak() calls return within 100 ms", ms < 100);
    check("stalled: about 64 queued, the rest dropped", queued >= 64 && queued <= 66);
    auto log = lines_of("vp.log");
    int drops = 0;
    for (auto& l : log) drops += l.find("not keeping up") != std::string::npos;
    check("the drop is logged once", drops == 1);

    printf("\n%d/%d passed\n", n - bad, n);
    fflush(stdout);
    _exit(bad ? 1 : 0);   // the narrator thread is still waiting on the stalled server
}
