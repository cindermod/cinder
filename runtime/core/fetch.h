#pragma once
#include <functional>
#include <string>
#include <vector>

struct FetchResult {
    int status = 0;               // 0: network error (see error)
    std::string error;
    std::string headers;          // raw "Name: value\r\n..." lines
    std::string body;
    size_t most = 64u << 20;      // a longer body is an error ("response too large")
};

// A plugin can put credentials in any header or body. Return the redirect to
// the caller in those cases, even if the first hop stays on the same origin.
inline bool fetch_can_follow(const std::string& method, const std::string& url,
                             const std::vector<std::pair<std::string, std::string>>& headers,
                             const std::string& body) {
    return (method == "GET" || method == "HEAD") && headers.empty() && body.empty() &&
           url.find('@') == std::string::npos;
}

// HTTP(S) request on a worker thread; done() runs on that thread.
void cinder_fetch(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                  std::string body, std::function<void(FetchResult)> done);

// GET, whose answer ends with "response too large" as soon as it has more than `most` bytes.
void cinder_fetch_limited(std::string url, size_t most, std::function<void(FetchResult)> done);

// The same as cinder_fetch without following redirects (fetch's redirect: "manual"): a 3xx comes back as it is,
// with its status and Location header. Windows and Linux; macOS has none (core/js.cpp refuses it).
void cinder_fetch_no_redirect(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                              std::string body, std::function<void(FetchResult)> done);
