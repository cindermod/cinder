#pragma once
// Cinder's own Discord REST requests through Phoenix's client (core/rest.cpp).
#include <functional>
#include <string>

// status 0 with an error text when the request did not produce a 2xx response.
using RestDone = std::function<void(int status, std::string body, std::string error)>;

void rest_install();
// method: Phoenix's tag (1 GET, 2 POST, 3 PUT, 4 DELETE, 8 PATCH). path: relative to the API root,
// e.g. "/users/@me". body: JSON text, or the bytes of a multipart form, or "". content_type: ""
// for JSON, else what rest_content_type_ok allows. `done` runs on Cinder's REST thread.
void cinder_rest(int method, const std::string& path, const std::string& body, RestDone done,
                 const std::string& content_type = "");
// Whether a path may be appended to Phoenix's API base (one leading '/', no "..", URL characters):
// RestAPI's paths, and the path part of a URL a "url:" HTTP handler gives (core/http.cpp).
bool path_ok(const std::string& p);

// Request bodies Cinder sends besides JSON: a multipart form (Discord takes stickers only that way,
// and message sends with files that way too). The boundary is RFC 2046's bchars without the space,
// so the header value is always valid.
constexpr size_t kRestMaxBody = 25u << 20;
inline bool rest_content_type_ok(const std::string& ct) {
    if (ct.empty() || ct == "application/json") return true;
    static const char kPrefix[] = "multipart/form-data; boundary=";
    const size_t n = sizeof kPrefix - 1;
    if (ct.size() <= n || ct.size() > n + 70 || ct.compare(0, n, kPrefix) != 0) return false;
    for (size_t i = n; i < ct.size(); i++) {
        unsigned char c = (unsigned char)ct[i];
        bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
        for (const char* e = "'()+_,-./:=?"; !ok && *e; e++) ok = c == (unsigned char)*e;
        if (!ok) return false;
    }
    return true;
}
