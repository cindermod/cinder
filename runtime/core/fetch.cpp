// fetch() for plugins: plain WinHTTP, independent of Phoenix's HTTP stack (and its Discord auth).
#include <windows.h>
#include <winhttp.h>
#include <mutex>
#include "core/fetch.h"
#include "core/log.h"
#include "core/thread_name.h"

namespace {

std::wstring widen(const std::string& s) {
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    std::wstring w(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), n);
    return w;
}
std::string narrow(const std::wstring& w) {
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), n, nullptr, nullptr);
    return s;
}

bool set_option(HINTERNET h, DWORD option, DWORD value) { return WinHttpSetOption(h, option, &value, sizeof(value)); }

FetchResult run(const std::string& method, const std::string& url,
                const std::vector<std::pair<std::string, std::string>>& headers, const std::string& body, bool follow, size_t most) {
    FetchResult r;
    r.most = most;
    std::wstring wurl = widen(url);
    URL_COMPONENTS uc{sizeof(uc)};
    wchar_t host[256], path[4096];
    uc.lpszHostName = host; uc.dwHostNameLength = 256;
    uc.lpszUrlPath = path; uc.dwUrlPathLength = 4096;
    wchar_t extra[4096]; uc.lpszExtraInfo = extra; uc.dwExtraInfoLength = 4096;
    if (!WinHttpCrackUrl(wurl.c_str(), 0, 0, &uc)) { r.error = "bad url"; return r; }
    if (uc.nScheme != INTERNET_SCHEME_HTTPS && uc.nScheme != INTERNET_SCHEME_HTTP) { r.error = "only http(s)"; return r; }
    std::wstring object = std::wstring(path, uc.dwUrlPathLength) + std::wstring(extra, uc.dwExtraInfoLength);

    HINTERNET s = WinHttpOpen(L"Cinder", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr, 0);
    if (!s) { r.error = "WinHttpOpen failed"; return r; }
    WinHttpSetTimeouts(s, 10000, 10000, 15000, 30000);
    // Windows 10's own default has older versions too, and an old Windows may not know TLS 1.3.
    if (!set_option(s, WINHTTP_OPTION_SECURE_PROTOCOLS, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2 | WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_3) &&
        !set_option(s, WINHTTP_OPTION_SECURE_PROTOCOLS, WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2)) {
        static std::once_flag said;
        std::call_once(said, [e = GetLastError()] { vp_log("fetch: WinHTTP refuses TLS 1.2 (%lu), so no request is sent", e); });
        WinHttpCloseHandle(s);
        r.error = "could not ask for TLS 1.2";
        return r;
    }
    // From https only to https. (WinHTTP's default as well; without it no redirect is followed.)
    bool redirects = follow && fetch_can_follow(method, url, headers, body);
    if (redirects && !set_option(s, WINHTTP_OPTION_REDIRECT_POLICY, WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP)) {
        static std::once_flag said;
        std::call_once(said, [e = GetLastError()] { vp_log("fetch: WinHTTP can't limit redirects to https (%lu), so none are followed", e); });
        redirects = false;
    }
    HINTERNET c = WinHttpConnect(s, std::wstring(host, uc.dwHostNameLength).c_str(), uc.nPort, 0);
    HINTERNET q = c ? WinHttpOpenRequest(c, widen(method).c_str(), object.c_str(), nullptr, WINHTTP_NO_REFERER,
                                         WINHTTP_DEFAULT_ACCEPT_TYPES, uc.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0)
                  : nullptr;
    if (q) {
        DWORD decomp = WINHTTP_DECOMPRESSION_FLAG_ALL;
        WinHttpSetOption(q, WINHTTP_OPTION_DECOMPRESSION, &decomp, sizeof(decomp));
        if (!redirects) {
            if (!set_option(q, WINHTTP_OPTION_DISABLE_FEATURE, WINHTTP_DISABLE_REDIRECTS)) {
                static std::once_flag said;
                std::call_once(said, [e = GetLastError()] {
                    vp_log("fetch: WinHTTP can't switch redirects off (%lu), so requests that need that are not sent", e);
                });
                WinHttpCloseHandle(q);
                WinHttpCloseHandle(c);
                WinHttpCloseHandle(s);
                r.error = "could not disable redirects";
                return r;
            }
        }
        std::wstring hs;
        for (auto& [k, v] : headers) hs += widen(k) + L": " + widen(v) + L"\r\n";
        BOOL ok = WinHttpSendRequest(q, hs.empty() ? WINHTTP_NO_ADDITIONAL_HEADERS : hs.c_str(), (DWORD)-1L,
                                     body.empty() ? WINHTTP_NO_REQUEST_DATA : (void*)body.data(), (DWORD)body.size(), (DWORD)body.size(), 0)
                  && WinHttpReceiveResponse(q, nullptr);
        if (ok) {
            DWORD status = 0, len = sizeof(status);
            WinHttpQueryHeaders(q, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status, &len, nullptr);
            r.status = (int)status;
            DWORD hl = 0;
            WinHttpQueryHeaders(q, WINHTTP_QUERY_RAW_HEADERS_CRLF, nullptr, nullptr, &hl, nullptr);
            if (hl) {
                std::wstring h(hl / sizeof(wchar_t), L'\0');
                if (WinHttpQueryHeaders(q, WINHTTP_QUERY_RAW_HEADERS_CRLF, nullptr, h.data(), &hl, nullptr))
                    r.headers = narrow(h.substr(0, hl / sizeof(wchar_t)));
            }
            for (;;) {
                DWORD avail = 0;
                if (!WinHttpQueryDataAvailable(q, &avail) || !avail) break;
                size_t at = r.body.size();
                r.body.resize(at + avail);
                DWORD got = 0;
                if (!WinHttpReadData(q, r.body.data() + at, avail, &got)) { r.body.resize(at); break; }
                r.body.resize(at + got);
                if (r.body.size() > r.most) { r.error = "response too large"; r.status = 0; break; }
            }
        } else {
            r.error = "request failed (" + std::to_string(GetLastError()) + ")";
        }
        WinHttpCloseHandle(q);
    } else {
        r.error = "connect failed";
    }
    if (c) WinHttpCloseHandle(c);
    WinHttpCloseHandle(s);
    return r;
}

struct Job {
    std::string method, url, body;
    std::vector<std::pair<std::string, std::string>> headers;
    std::function<void(FetchResult)> done;
    bool follow;
    size_t most;
};

DWORD WINAPI worker(void* p) {
    cinder_thread_name("cinder-fetch");
    Job* j = (Job*)p;
    j->done(run(j->method, j->url, j->headers, j->body, j->follow, j->most));
    delete j;
    return 0;
}

void start(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
           std::string body, std::function<void(FetchResult)> done, bool follow, size_t most = 64u << 20) {
    Job* j = new Job{std::move(method), std::move(url), std::move(body), std::move(headers), std::move(done), follow, most};
    if (HANDLE t = CreateThread(nullptr, 256 * 1024, worker, j, 0, nullptr)) CloseHandle(t);
    else { FetchResult r; r.error = "no thread"; j->done(r); delete j; }
}

}  // namespace

void cinder_fetch(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                  std::string body, std::function<void(FetchResult)> done) {
    start(std::move(method), std::move(url), std::move(headers), std::move(body), std::move(done), true);
}
void cinder_fetch_limited(std::string url, size_t most, std::function<void(FetchResult)> done) {
    start("GET", std::move(url), {}, "", std::move(done), true, most);
}
void cinder_fetch_no_redirect(std::string method, std::string url, std::vector<std::pair<std::string, std::string>> headers,
                              std::string body, std::function<void(FetchResult)> done) {
    start(std::move(method), std::move(url), std::move(headers), std::move(body), std::move(done), false);
}
