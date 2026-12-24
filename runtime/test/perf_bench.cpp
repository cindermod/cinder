// What Cinder costs, measured on the objects of a finished build (test/perf_bench.sh links and runs
// this): the plugins' start, READY of two sizes, a channel's history, the message menu and the message
// cache. No Discord: it calls what the hooks call, with made-up data.
//
//   perf_bench LIBRARY_BYTES EXPORTS      prints one line of JSON; exits 1 when a value is over its limit
//   perf_bench part NAME                  one run of one part (kParts), its values as they are: for test/bench_compare.py
//
// It uses only functions that a runtime from before this file has too, so one source measures both (see
// perf_bench.sh). Each part runs in processes of its own, so none finds the caches or the heap of another.
// *_cpu_ms and *_us are CPU time, which another program on the machine hardly changes; *_wall_ms is what a
// clock says, and is only printed. The limits are far above what a slow machine needs: they catch something
// that became several times slower, not a few percent.
#include "core/context_menu.h"
#include "core/deferred.h"
#include "core/gateway_events.h"
#include "core/js.h"
#include "core/settings.h"
#include "json.hpp"
#include "plugins/messageLogger/logger.h"
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <functional>
#include <malloc.h>
#include <string>
#include <sys/wait.h>
#include <unistd.h>
#include <vector>

bool cinder_js_channel_click(uint64_t channel_id, int clicks);   // core/js.cpp

using json = nlohmann::ordered_json;
namespace fs = std::filesystem;

namespace {

double clock_ms(clockid_t which) {
    timespec t{};
    clock_gettime(which, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}
double wall_ms() { return clock_ms(CLOCK_MONOTONIC); }
double thread_ms() { return clock_ms(CLOCK_THREAD_CPUTIME_ID); }
double process_ms() { return clock_ms(CLOCK_PROCESS_CPUTIME_ID); }

double at(std::vector<double> v, double part) {
    if (v.empty()) return -1;
    std::sort(v.begin(), v.end());
    return v[std::min(v.size() - 1, (size_t)((double)v.size() * part))];
}
double median(std::vector<double> v) { return at(std::move(v), 0.5); }
double rounded(double v) { return (double)(long long)(v * 100 + (v < 0 ? -0.5 : 0.5)) / 100; }

double rss_mb() {
    long size = 0, resident = 0;
    if (FILE* f = fopen("/proc/self/statm", "r")) {
        if (fscanf(f, "%ld %ld", &size, &resident) != 2) resident = 0;
        fclose(f);
    }
    return (double)resident * (double)sysconf(_SC_PAGESIZE) / 1e6;
}

// ---- made-up data ---------------------------------------------------------------------------------
const uint64_t kMessage = 1200000000000000000ull, kServer = 700000000000000000ull;

json message(int i) {
    const std::string id = std::to_string(kMessage + (uint64_t)i), author = "90000000000000" + std::to_string(1000 + i % 500);
    json m = {
        {"type", 0}, {"tts", false}, {"timestamp", "2026-01-01T10:00:00.000000+00:00"}, {"pinned", false}, {"nonce", id},
        {"mentions", json::array()}, {"mention_roles", json::array()}, {"mention_everyone", false},
        {"member", {{"roles", {"1100000000000000001", "1100000000000000002", "1100000000000000003"}}, {"premium_since", nullptr},
                    {"pending", false}, {"nick", "Alice"}, {"mute", false}, {"joined_at", "2022-01-01T10:00:00.000000+00:00"},
                    {"flags", 0}, {"deaf", false}, {"communication_disabled_until", nullptr}, {"banner", nullptr}, {"avatar", nullptr}}},
        {"id", id}, {"flags", 0}, {"embeds", json::array()}, {"edited_timestamp", nullptr},
        {"content", "hello there, this is message number " + std::to_string(i) + " and it is of typical length"},
        {"components", json::array()}, {"channel_type", 0}, {"channel_id", "10000000000000" + std::to_string(1000 + i % 50)},
        {"author", {{"username", "user" + std::to_string(i % 500)}, {"public_flags", 0}, {"primary_guild", nullptr}, {"id", author},
                    {"global_name", "Alice"}, {"display_name_styles", nullptr}, {"discriminator", "0"}, {"collectibles", nullptr},
                    {"clan", nullptr}, {"avatar_decoration_data", nullptr}, {"avatar", "0123456789abcdef0123456789abcdef"}}},
        {"attachments", json::array()}, {"guild_id", std::to_string(kServer)},
    };
    if (i % 5 == 0)
        m["embeds"].push_back({{"type", "article"}, {"url", "https://example.com/a"}, {"title", "An example title"},
                               {"description", "Some description that is rather long, as descriptions of articles tend to be in practice."},
                               {"thumbnail", {{"width", 1200}, {"height", 630}, {"url", "https://example.com/i.png"}}}});
    return m;
}
std::string dispatch(const char* type, const json& d) {
    static int seq = 0;   // (the same number again is the same frame to core/gateway_events.cpp)
    return json{{"t", type}, {"s", ++seq}, {"op", 0}, {"d", d}}.dump();
}

// A READY with so many servers of 100 channels, 40 roles and 60 emoji each: 60 of them are 3.6 MB, 200 are 12 MB.
std::string ready(int servers) {
    uint64_t next = kServer;
    auto id = [&next] { return std::to_string(++next); };
    json d = {
        {"v", 9}, {"user", {{"id", "900000000000000001"}, {"username", "me"}, {"premium_type", 0}}}, {"session_id", "abc"},
        {"resume_gateway_url", "wss://example.com"}, {"relationships", json::array()}, {"private_channels", json::array()},
        {"users", json::array()}, {"read_state", {{"entries", json::array()}}}, {"user_guild_settings", {{"entries", json::array()}}},
        {"merged_members", json::array()}, {"experiments", json::array()}, {"guild_experiments", json::array()}, {"guilds", json::array()},
    };
    for (int g = 0; g < servers; g++) {
        const std::string server = id(), parent = "700000000000000999";
        json s = {{"id", server}, {"properties", {{"id", server}, {"name", "Server"}, {"owner_id", "900000000000000001"}, {"features", json::array()}}},
                  {"member_count", 1000}, {"joined_at", "2022-01-01T10:00:00"}, {"channels", json::array()}, {"roles", json::array()}, {"emojis", json::array()},
                  {"stickers", json::array()}, {"threads", json::array()}, {"data_mode", "full"}};
        for (int c = 0; c < 100; c++)
            s["channels"].push_back({{"version", 1733000000000}, {"type", 0}, {"topic", "A topic of a channel, somewhat long"}, {"rate_limit_per_user", 0}, {"position", c},
                                     {"permission_overwrites", {{{"type", 0}, {"id", server}, {"deny", "1024"}, {"allow", "0"}}, {{"type", 0}, {"id", parent}, {"deny", "0"}, {"allow", "1024"}}}},
                                     {"parent_id", parent}, {"nsfw", false}, {"name", "channel-name"}, {"last_message_id", id()}, {"id", id()}, {"flags", 0}});
        for (int r = 0; r < 40; r++)
            s["roles"].push_back({{"version", 1733000000000}, {"unicode_emoji", nullptr}, {"tags", json::object()}, {"position", r}, {"permissions", "2248473465835073"}, {"name", "role"},
                                  {"mentionable", false}, {"managed", false}, {"id", id()}, {"icon", nullptr}, {"hoist", true}, {"flags", 0}, {"color", 3447003}});
        for (int e = 0; e < 60; e++)
            s["emojis"].push_back({{"version", 1733000000000}, {"roles", json::array()}, {"require_colons", true}, {"name", "emoji"}, {"managed", false}, {"id", id()}, {"available", true}, {"animated", false}});
        d["guilds"].push_back(std::move(s));
    }
    return dispatch("READY", d);
}

// ---- the parts, each in a process of its own ------------------------------------------------------
fs::path g_dir;

// Until nothing in this process has worked for a while (the JS thread has gone through its jobs).
void settle() {
    double last = process_ms();
    for (int quiet = 0; quiet < 10;) {
        usleep(20000);
        double now = process_ms();
        quiet = now - last < 1 ? quiet + 1 : 0;
        last = now;
    }
}
void open_data() {
    cinder_settings_init(g_dir / "settings.json");
    msglog_open(g_dir / "msglog.jsonl");
}
bool start_js() {
    open_data();
    if (!cinder_js_init(g_dir / "userplugins")) return false;
    cinder_js_start();
    settle();
    return true;
}
// With MessageLogger on (off, it keeps no messages), unless other settings were given.
void logger_on() {
    if (!fs::exists(g_dir / "settings.json"))
        std::ofstream(g_dir / "settings.json") << R"({"plugins":{"MessageLogger":{"enabled":true}}})";
}
json failed() { return {{"failed", true}}; }

json bench_init() {
    open_data();
    double w = wall_ms(), c = thread_ms();
    if (!cinder_js_init(g_dir / "userplugins")) return failed();
    json out = {{"js_init_cpu_ms", thread_ms() - c}, {"js_init_wall_ms", wall_ms() - w}};
    c = process_ms();
    cinder_js_start();
    settle();
    out["js_start_cpu_ms"] = process_ms() - c;
    out["js_boot_cpu_ms"] = out["js_init_cpu_ms"].get<double>() + out["js_start_cpu_ms"].get<double>();   // (a plugin may be read at either)
    out["js_rss_mb"] = rss_mb();
    return out;
}

// _gateway: how long Phoenix's gateway thread is kept (CPU). _total: all of it, with what the JS thread does
// after. _wait: the longest a click on a channel waited for JavaScript meanwhile (wall time).
json bench_ready(int servers, const std::string& key) {
    if (!start_js()) return failed();
    std::string text = ready(servers);
    double mb = (double)text.size() / 1e6, before = process_ms(), wall = wall_ms(), c = thread_ms(), wait = 0;
    malloc_trim(0);   // what making it took isn't Cinder's
    const double rss = rss_mb() - mb;
    cinder_gateway_frame((const uint8_t*)text.data(), text.size());
    double gateway = thread_ms() - c;
    wall = wall_ms() - wall;
    text = {};
    for (int quiet = 0, i = 0; quiet < 10 && i < 1000; i++) {
        double had = process_ms(), w = wall_ms();
        cinder_js_channel_click(1, 1);
        wait = std::max(wait, wall_ms() - w);
        usleep(20000);
        quiet = process_ms() - had < 2 ? quiet + 1 : 0;
    }
    return {{key + "_mb", mb}, {key + "_gateway_cpu_ms", gateway}, {key + "_total_cpu_ms", process_ms() - before},
            {key + "_gateway_wall_ms", wall}, {key + "_wait_wall_ms", wait}, {key + "_rss_added_mb", rss_mb() - rss}, {key + "_rss_mb", rss_mb()}};
}

// history50_total_cpu_ms: with what other threads do for it after Discord has its answer.
json bench_history(int opens) {
    if (!start_js()) return failed();
    std::vector<double> took, waited, all;
    size_t bytes = 0;
    for (int k = 0; k < opens; k++) {
        json list = json::array();
        for (int i = 0; i < 50; i++) list.push_back(message(k * 50 + i));
        const std::string body = list.dump();
        bytes = body.size();
        double before = process_ms(), w = wall_ms(), c = thread_ms();
        cinder_js_http("res:GET /channels/:id/messages", "/channels/100000000000001000/messages?limit=50", 200, body);
        took.push_back(thread_ms() - c);
        waited.push_back(wall_ms() - w);
        settle();
        all.push_back(process_ms() - before);
    }
    return {{"history50_kb", (double)bytes / 1024}, {"history50_cpu_ms", median(took)}, {"history50_wall_ms", median(waited)},
            {"history50_total_cpu_ms", median(all)}};
}

json bench_menu() {
    logger_on();
    if (!start_js()) return failed();
    for (int i = 0; i < 300; i++) {
        const std::string f = dispatch("MESSAGE_CREATE", message(i));
        cinder_gateway_frame((const uint8_t*)f.data(), f.size());
    }
    settle();
    std::vector<double> known, unknown, waited;
    for (int i = 0; i < 100; i++) {   // (another message each time: the last one's menu is kept)
        double w = wall_ms(), c = thread_ms();
        context_menu_message_items(kMessage + (uint64_t)i);
        known.push_back((thread_ms() - c) * 1000);
        waited.push_back((wall_ms() - w) * 1000);
        c = thread_ms();
        context_menu_message_items(kMessage + 5000000 + (uint64_t)i);
        unknown.push_back((thread_ms() - c) * 1000);
    }
    return {{"menu_us", median(known)}, {"menu_p90_us", at(known, 0.9)}, {"menu_unknown_us", median(unknown)}, {"menu_wall_us", median(waited)}};
}

json bench_cache() {
    logger_on();
    open_data();
    const int n = 5000;
    std::vector<std::string> frames;
    size_t bytes = 0;
    for (int i = 0; i < n; i++) { frames.push_back(dispatch("MESSAGE_CREATE", message(i))); bytes += frames.back().size(); }
    size_t before = mallinfo2().uordblks;
    double c = process_ms();
    for (int i = 0; i < n; i++) {
        msglog_on_event("MESSAGE_CREATE", (const uint8_t*)frames[(size_t)i].data(), frames[(size_t)i].size());
        if (i % 100 == 99) cinder_defer_drain();
    }
    cinder_defer_drain();
    double took = process_ms() - c;
    size_t after = mallinfo2().uordblks;
    double kept = (double)msglog_stats().in_cache;
    return {{"cache_messages", kept}, {"cache_bytes_per_message", kept > 0 ? ((double)after - (double)before) / kept : -1},
            {"cache_message_json_bytes", (double)bytes / n}, {"cache_us_per_message", took * 1000 / n}};
}

const std::pair<const char*, std::function<json()>> kParts[] = {
    {"init", bench_init}, {"ready_3_6", [] { return bench_ready(60, "ready_3_6"); }}, {"ready_12", [] { return bench_ready(200, "ready_12"); }},
    {"history", [] { return bench_history(10); }}, {"menu", bench_menu}, {"cache", bench_cache},
};

// The folder of this process, with the settings.json to measure with.
void own_folder() {
    g_dir /= std::to_string(getpid());
    fs::create_directories(g_dir);
    if (const char* s = getenv("CINDER_BENCH_SETTINGS"); s && *s) fs::copy_file(s, g_dir / "settings.json");
}

// Runs a part `times` times, a new process and a new folder each time: the median of each value.
bool run(json& all, int times, const std::function<json()>& part) {
    std::vector<std::pair<std::string, std::vector<double>>> values;
    for (int i = 0; i < times; i++) {
        int p[2];
        if (pipe(p)) return false;
        fflush(nullptr);
        pid_t pid = fork();
        if (pid < 0) return false;
        if (pid == 0) {
            close(p[0]);
            own_folder();
            const std::string out = part().dump();
            const bool ok = write(p[1], out.data(), out.size()) == (ssize_t)out.size();
            _exit(ok ? 0 : 1);   // (the JS thread runs on: no destructors)
        }
        close(p[1]);
        std::string text;
        char buf[4096];
        for (ssize_t n; (n = read(p[0], buf, sizeof buf)) > 0;) text.append(buf, (size_t)n);
        close(p[0]);
        int status = 0;
        waitpid(pid, &status, 0);
        json got = json::parse(text, nullptr, false);
        if (status || !got.is_object() || got.contains("failed")) return false;
        for (auto& [k, v] : got.items()) {
            auto it = std::find_if(values.begin(), values.end(), [&k](const auto& e) { return e.first == k; });
            if (it == values.end()) it = values.insert(values.end(), {k, {}});
            it->second.push_back(v.get<double>());
        }
    }
    for (const auto& [k, v] : values) all[k] = rounded(median(v));
    return true;
}

// What fails the run: several times what each took when it was written down.
const std::pair<const char*, double> kLimits[] = {
    {"library_mb", 10},
    {"js_init_cpu_ms", 400}, {"js_start_cpu_ms", 400},
    {"ready_3_6_gateway_cpu_ms", 400}, {"ready_12_gateway_cpu_ms", 1500},
    {"ready_3_6_total_cpu_ms", 2500}, {"ready_12_total_cpu_ms", 8000},
    {"history50_cpu_ms", 60}, {"menu_us", 1500}, {"menu_unknown_us", 1500}, {"cache_bytes_per_message", 12000},
};

}  // namespace

int main(int argc, char** argv) {
    char dir[] = "/tmp/cinder-perf-bench.XXXXXX";
    if (!mkdtemp(dir)) return 2;
    g_dir = dir;
    if (argc > 2 && !strcmp(argv[1], "part")) {
        json got = failed();
        for (const auto& [name, part] : kParts)
            if (!strcmp(argv[2], name)) { own_folder(); got = part(); }
        std::error_code ec;
        fs::remove_all(dir, ec);
        printf("%s\n", got.dump().c_str());
        fflush(stdout);
        _exit(got.contains("failed") ? 1 : 0);
    }
    json all;
    all["library_mb"] = rounded(argc > 1 ? atof(argv[1]) / 1e6 : 0);
    all["exports"] = argc > 2 ? atof(argv[2]) : 0;
    bool ok = run(all, 7, bench_init) && run(all, 3, [] { return bench_ready(60, "ready_3_6"); }) &&
              run(all, 3, [] { return bench_ready(200, "ready_12"); }) && run(all, 1, [] { return bench_history(40); }) &&
              run(all, 1, bench_menu) && run(all, 1, bench_cache);
    std::error_code ec;
    fs::remove_all(g_dir, ec);
    printf("%s\n", all.dump().c_str());
    if (!ok) { fprintf(stderr, "FAIL: a part of the bench did not run\n"); return 1; }
    int over = 0;
    for (const auto& [k, limit] : kLimits)
        if (all[k].get<double>() > limit) { over++; fprintf(stderr, "FAIL: %s is %g, over its limit of %g\n", k, all[k].get<double>(), limit); }
    return over ? 1 : 0;
}
