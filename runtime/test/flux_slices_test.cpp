// core/flux_slices.h: a big gateway event cut into pieces for the JS thread. Every piece is put back
// together as cinder.js does (__cinder.fluxPiece), here with nlohmann::json, and must give the value
// JSON.parse gives for the whole text; pieces stay near the slice size; a broken text fails and is
// handed over whole. Built and run by test/flux_slices_test.sh.
#include <chrono>
#include <cstdio>
#include <random>
#include <string>
#include <vector>
#include "core/flux_slices.h"
#include "json.hpp"

using json = nlohmann::ordered_json;

static int g_checks = 0, g_failed = 0;
#define CHECK(c) do { g_checks++; if (!(c)) { g_failed++; printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); } } while (0)

struct Cut {
    json value;
    bool ok = false;
    size_t pieces = 0, biggest = 0;
};

// Puts the pieces back together as cinder.js's fluxPiece does: a member assigned again keeps its
// place and takes the later value, as in JSON.parse.
static Cut rebuild(const std::string& text, size_t slice) {
    Cut c;
    JsonSlicer sl(text.data(), text.size(), slice);
    JsonPiece p;
    std::vector<json*> stack;
    json root;
    bool have_root = false;
    while (sl.next(p)) {
        c.pieces++;
        json* top = stack.empty() ? nullptr : stack.back();
        std::string key = p.key_len ? json::parse(text.substr(p.key_pos, p.key_len)).get<std::string>() : std::string();
        switch (p.op) {
            case JsonPiece::Members: {
                if (p.len > c.biggest) c.biggest = p.len;
                json part = json::parse("{" + text.substr(p.pos, p.len) + "}");
                for (auto& [k, v] : part.items()) (*top)[k] = v;
                break;
            }
            case JsonPiece::Items: {
                if (p.len > c.biggest) c.biggest = p.len;
                json part = json::parse("[" + text.substr(p.pos, p.len) + "]");
                for (auto& v : part) top->push_back(v);
                break;
            }
            case JsonPiece::OpenObject:
            case JsonPiece::OpenArray: {
                json fresh = p.op == JsonPiece::OpenObject ? json::object() : json::array();
                json* at;
                if (!top) { root = fresh; have_root = true; at = &root; }
                else if (top->is_array()) { top->push_back(fresh); at = &top->back(); }
                else { (*top)[key] = fresh; at = &(*top)[key]; }
                stack.push_back(at);
                break;
            }
            case JsonPiece::Close:
                stack.pop_back();
                break;
        }
    }
    c.ok = !sl.failed() && have_root && stack.empty();
    c.value = root;
    return c;
}

static bool same_as_whole(const std::string& text, size_t slice, Cut* out = nullptr) {
    Cut c = rebuild(text, slice);
    if (out) *out = c;
    return c.ok && c.value == json::parse(text);
}

// A READY shaped like Discord's: many users, guilds with channels and roles, read states.
static std::string ready_text(int guilds, int users) {
    json d = json::object();
    d["v"] = 9;
    d["user"] = {{"id", "1"}, {"username", "me"}};
    d["session_id"] = "abc";
    json gs = json::array();
    for (int g = 0; g < guilds; g++) {
        json ch = json::array(), roles = json::array();
        for (int k = 0; k < 95; k++)
            ch.push_back({{"id", std::to_string(200000000000000000LL + g * 1000 + k)}, {"type", 0}, {"name", "channel-" + std::to_string(k)},
                          {"topic", "a topic with \"quotes\", [brackets] and {braces}"}, {"position", k},
                          {"permission_overwrites", json::array({{{"id", "1"}, {"type", 0}, {"allow", "0"}, {"deny", "1024"}}})}});
        for (int r = 0; r < 60; r++) roles.push_back({{"id", std::to_string(r)}, {"name", "role\\" + std::to_string(r)}, {"color", r * 999}});
        gs.push_back({{"id", std::to_string(700000000000000000LL + g)}, {"properties", {{"name", "guild " + std::to_string(g)}}},
                      {"channels", ch}, {"roles", roles}, {"member_count", 1000}});
    }
    d["guilds"] = gs;
    json us = json::array();
    for (int i = 0; i < users; i++) us.push_back({{"id", std::to_string(100000000000000000LL + i)}, {"username", "user" + std::to_string(i)}, {"bot", false}});
    d["users"] = us;
    d["read_state"] = {{"entries", json::array()}, {"partial", false}};
    return json({{"t", "READY"}, {"s", 1}, {"op", 0}, {"d", d}}).dump();
}

// A random value up to `depth` deep.
static json random_value(std::mt19937& rng, int depth) {
    auto pick = [&](int n) { return (int)(rng() % n); };
    int kind = depth > 0 ? pick(9) : pick(6);
    static const char* strs[] = {"", "a", "with \"quote\"", "back\\slash\\", "]}{[", "tab\tnew\nline", "ünïcødé ✓", "\\\""};
    switch (kind) {
        case 0: return nullptr;
        case 1: return pick(2) == 0;
        case 2: return pick(100000) - 50000;
        case 3: return pick(1000) / 7.0;
        case 4: case 5: return strs[pick(8)];
        case 6: case 7: {
            json o = json::object();
            for (int i = pick(6); i > 0; i--) o[strs[pick(8)] + std::to_string(pick(5))] = random_value(rng, depth - 1);
            return o;
        }
        default: {
            json a = json::array();
            for (int i = pick(6); i > 0; i--) a.push_back(random_value(rng, depth - 1));
            return a;
        }
    }
}

// Whitespace JSON allows between tokens, as another writer could put it.
static std::string spaced(const std::string& compact) {
    std::string out;
    bool in_str = false;
    for (size_t i = 0; i < compact.size(); i++) {
        char c = compact[i];
        out += c;
        if (in_str) {
            if (c == '\\') { out += compact[++i]; continue; }
            if (c == '"') in_str = false;
            continue;
        }
        if (c == '"') { in_str = true; continue; }
        if (c == ',' || c == ':' || c == '{' || c == '[') out += " \n\t";
    }
    return " \r\n" + out + "\n ";
}

int main() {
    // A READY of a few MB, shaped as an account in 99 servers gets it (a real one for such an account is about 12 MB).
    {
        std::string text = ready_text(99, 10000);
        auto t0 = std::chrono::steady_clock::now();
        Cut c;
        bool same = same_as_whole(text, kFluxSliceBytes, &c);
        double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
        printf("READY of %zu bytes: %zu pieces, the biggest %zu bytes (slice %zu), rebuilt %s (%.0f ms with the checks)\n",
               text.size(), c.pieces, c.biggest, kFluxSliceBytes, same ? "the same" : "DIFFERENT", ms);
        CHECK(same);
        CHECK(c.biggest <= 2 * kFluxSliceBytes);
        CHECK(c.pieces >= text.size() / (2 * kFluxSliceBytes));
        CHECK(text.size() >= kFluxSlicedFrameBytes);
    }

    // Hand-made texts, at slices from 1 byte (every container opened, every member alone) up.
    {
        const char* texts[] = {
            "{}", "[]", "{\"a\":{}}", "[[],[[]],{}]", "{\"a\":1,\"b\":[1,2,{\"c\":\"}]\"}],\"d\":null}",
            "{\"q\":\"a\\\"b\\\\\",\"r\":\"\\\\\",\"s\":[\"\\\\\\\"\"]}", "{\"dup\":1,\"x\":2,\"dup\":3}",
            "{\"__proto__\":{\"p\":1},\"k\\u0041\":true}", " {\n\t\"a\" : [ 1 , -2.5e3 , true , false ] , \"b\" : \"\" } \n",
            "{\"big\":\"" "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" "\"}",
        };
        int bad = 0, n = 0;
        for (const char* t : texts)
            for (size_t slice : {1, 2, 3, 5, 8, 16, 64, 4096}) {
                n++;
                if (!same_as_whole(t, slice)) { bad++; printf("FAIL rebuild at slice %zu: %s\n", slice, t); }
            }
        printf("hand-made texts: %d of %d rebuilt the same\n", n - bad, n);
        CHECK(bad == 0);
    }

    // Random values, compact and spaced out, at random slice sizes.
    {
        std::mt19937 rng(1234);
        int bad = 0, n = 0;
        for (int i = 0; i < 2000; i++) {
            json v = json::object();
            for (int k = (int)(rng() % 8); k > 0; k--) v["k" + std::to_string(k)] = random_value(rng, 5);
            std::string t = v.dump();
            if (i % 2) t = spaced(t);
            size_t slice = 1 + rng() % 300;
            n++;
            if (!same_as_whole(t, slice)) { if (bad++ < 3) printf("FAIL random at slice %zu: %s\n", slice, t.c_str()); }
        }
        printf("random values: %d of %d rebuilt the same\n", n - bad, n);
        CHECK(bad == 0);
    }

    // Broken texts fail, at any slice, rather than give a value.
    {
        const char* broken[] = {"", "   ", "42", "\"s\"", "{", "{\"a\":1", "{\"a\" 1}", "{\"a\":1,}x", "{\"a\":\"open}",
                                "{\"a\":[1,2}", "{\"a\":1}garbage", "{a:1}", "[1 2]", "{\"a\":{\"b\":[1,{\"c\":2}]}"};
        int bad = 0, n = 0;
        for (const char* t : broken)
            for (size_t slice : {1, 4, 4096}) {
                n++;
                // Refused: the slicer fails, or (structure it does not check) a piece fails to parse.
                bool refused;
                try { refused = !rebuild(t, slice).ok; } catch (const json::exception&) { refused = true; }
                if (!refused) { bad++; printf("FAIL broken text accepted at slice %zu: %s\n", slice, t); }
            }
        printf("broken texts: %d of %d refused\n", n - bad, n);
        CHECK(bad == 0);
    }

    // The pump: fluxBegin, a fluxPiece per piece, fluxStep while it says "more", with between()
    // before every call but the first; a text that does not cut is dropped with fluxAbort.
    {
        std::vector<std::string> calls;
        int steps = 0, betweens = 0;
        auto call = [&](const char* fn, std::initializer_list<std::string> args) -> std::string {
            std::string c = fn;
            if (c == "fluxPiece") c += ":" + *args.begin();
            calls.push_back(c);
            if (c == "fluxStep") return ++steps < 3 ? "more" : "";
            return "";
        };
        auto between = [&] { betweens++; };
        std::string text = "{\"t\":\"X\",\"d\":{\"a\":[1,2,3]}}";
        bool ok = flux_in_slices("X", text, call, between);
        std::string seq;
        for (auto& c : calls) seq += c + " ";
        printf("pump: %s(%d between)\n", seq.c_str(), betweens);
        CHECK(ok);
        CHECK(calls.front() == "fluxBegin");
        CHECK(calls.back() == "fluxStep" && steps == 3);
        CHECK(betweens == (int)calls.size() - 1);
        calls.clear();
        ok = flux_in_slices("X", "{\"t\":\"X\",\"d\":", call, between);
        CHECK(!ok);
        CHECK(calls.back() == "fluxAbort");
    }

    printf("%d checks, %d failed\n", g_checks, g_failed);
    return g_failed ? 1 : 0;
}
