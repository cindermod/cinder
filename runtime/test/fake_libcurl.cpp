// Stands in for libcurl.so.4 in test/fetch_test.sh. FAKE_CURL_REFUSES says which options it refuses:
//   nothing           libcurl 7.85 and newer
//   names             an older one: no CURLOPT_PROTOCOLS_STR and CURLOPT_REDIR_PROTOCOLS_STR
//   redirect limits   neither way to limit redirects
//   limits            no way to limit protocols at all
//   tls, body, hops   CURLOPT_SSLVERSION; CURLOPT_WRITEFUNCTION; CURLOPT_MAXREDIRS
// A request answers 200 with the options it had (and says so if it had a limit on its whole time). With FAKE_CURL_REAL (a path) everything it doesn't
// refuse goes to that libcurl.
#include <dlfcn.h>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <string>

namespace {
enum { TIMEOUT = 13, TIMEOUT_MS = 155, SSLVERSION = 32, FOLLOWLOCATION = 52, MAXREDIRS = 68, PROTOCOLS = 181, REDIR_PROTOCOLS = 182, WRITEDATA = 10001,
       PROTOCOLS_STR = 10318, REDIR_PROTOCOLS_STR = 10319, WRITEFUNCTION = 20011, RESPONSE_CODE = 0x200002 };
struct Handle { std::map<int, long> numbers; std::map<int, void*> pointers; };

bool refused(int o) {
    const char* e = getenv("FAKE_CURL_REFUSES");
    std::string r = e ? e : "";
    bool names = o == PROTOCOLS_STR || o == REDIR_PROTOCOLS_STR, redirects = o == REDIR_PROTOCOLS_STR || o == REDIR_PROTOCOLS;
    return (r == "names" && names) || (r == "redirect limits" && redirects) || (r == "limits" && (names || redirects || o == PROTOCOLS)) ||
           (r == "tls" && o == SSLVERSION) || (r == "body" && o == WRITEFUNCTION) || (r == "hops" && o == MAXREDIRS);
}
void* real(const char* name) {
    static void* lib = [] {
        const char* path = getenv("FAKE_CURL_REAL");
        void* h = path ? dlopen(path, RTLD_NOW | RTLD_LOCAL) : nullptr;
        if (path && !h) { fprintf(stderr, "fake libcurl: %s\n", dlerror()); abort(); }
        return h;
    }();
    return lib ? dlsym(lib, name) : nullptr;
}
template <class F> F fn(const char* name) { return (F)real(name); }

// What the names or the bits allow, and which of the two said so.
std::string limit(Handle* h, int names, int bits) {
    if (auto p = h->pointers.find(names); p != h->pointers.end()) return std::string((const char*)p->second) + "/names";
    if (auto n = h->numbers.find(bits); n != h->numbers.end())
        return std::string(n->second == 3 ? "http,https" : n->second == 2 ? "https" : "?") + "/bits";
    return "anything";
}
}  // namespace

extern "C" {
int curl_global_init(long flags) { auto f = fn<int (*)(long)>("curl_global_init"); return f ? f(flags) : 0; }
void* curl_easy_init() { auto f = fn<void* (*)()>("curl_easy_init"); return f ? f() : new Handle; }
int curl_easy_setopt(void* h, int o, ...) {
    if (refused(o)) return 48;   // CURLE_UNKNOWN_OPTION
    va_list a;
    va_start(a, o);
    bool number = o < 10000 || o >= 30000;   // CURLOPTTYPE_LONG, CURLOPTTYPE_OFF_T
    long n = number ? va_arg(a, long) : 0;
    void* p = number ? nullptr : va_arg(a, void*);
    va_end(a);
    if (auto f = fn<int (*)(void*, int, ...)>("curl_easy_setopt")) return number ? f(h, o, n) : f(h, o, p);
    if (number) ((Handle*)h)->numbers[o] = n;
    else ((Handle*)h)->pointers[o] = p;
    return 0;
}
int curl_easy_perform(void* v) {
    if (auto f = fn<int (*)(void*)>("curl_easy_perform")) return f(v);
    auto* h = (Handle*)v;
    std::string s = h->numbers[SSLVERSION] == 6 ? "tls>=1.2" : "any tls";
    s += " allowed:" + limit(h, PROTOCOLS_STR, PROTOCOLS);
    s += " redirects:" + (h->numbers[FOLLOWLOCATION] ? limit(h, REDIR_PROTOCOLS_STR, REDIR_PROTOCOLS) + "/" + std::to_string(h->numbers[MAXREDIRS]) : "none");
    if (h->numbers.count(TIMEOUT) || h->numbers.count(TIMEOUT_MS)) s += " limited in all";
    ((size_t (*)(char*, size_t, size_t, void*))h->pointers[WRITEFUNCTION])(s.data(), 1, s.size(), h->pointers[WRITEDATA]);
    return 0;
}
int curl_easy_getinfo(void* h, int info, ...) {
    va_list a;
    va_start(a, info);
    void* p = va_arg(a, void*);
    va_end(a);
    if (auto f = fn<int (*)(void*, int, ...)>("curl_easy_getinfo")) return f(h, info, p);
    if (info == RESPONSE_CODE) *(long*)p = 200;
    return 0;
}
void curl_easy_cleanup(void* h) { if (auto f = fn<void (*)(void*)>("curl_easy_cleanup")) f(h); else delete (Handle*)h; }
const char* curl_easy_strerror(int e) { auto f = fn<const char* (*)(int)>("curl_easy_strerror"); return f ? f(e) : "fake error"; }
void* curl_slist_append(void* l, const char* s) { auto f = fn<void* (*)(void*, const char*)>("curl_slist_append"); return f ? f(l, s) : l; }
void curl_slist_free_all(void* l) { if (auto f = fn<void (*)(void*)>("curl_slist_free_all")) f(l); }
}
