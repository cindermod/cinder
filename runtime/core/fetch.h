#pragma once
#include <functional>
#include <string>
#include <vector>

struct FetchResult {
    int status = 0;               // 0: network error (see error)
    std::string error;
    std::string headers;          // raw "Name: value\r\n..." lines
    std::string body;
};

// HTTP(S) request on a worker thread; done() runs on that thread.
void cinder_fetch(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                  std::string body, std::function<void(FetchResult)> done);

// The same without following redirects (fetch's redirect: "manual"): a 3xx comes back as it is,
// with its status and Location header. Windows and Linux; macOS has none (core/js.cpp refuses it).
void cinder_fetch_no_redirect(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                              std::string body, std::function<void(FetchResult)> done);
