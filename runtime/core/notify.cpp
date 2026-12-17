// Notifications for plugins (Vencord's showNotification). Each one adds a temporary tray icon,
// shows a balloon (Windows turns it into a toast), and removes the icon when the balloon closes.
#include <windows.h>
#include <shellapi.h>
#include <deque>
#include <mutex>
#include "core/notify.h"

namespace {

constexpr UINT kMsg = WM_APP + 41;
constexpr UINT kShow = WM_APP + 42;

struct Pending { std::wstring title, body; std::function<void()> on_click; };

std::mutex g_mu;
std::deque<Pending> g_queue;
HWND g_hwnd = nullptr;
HANDLE g_ready = nullptr;
UINT g_next_id = 1;
std::function<void()> g_click[64];   // by icon id % 64

HICON app_icon() {
    wchar_t path[MAX_PATH];
    GetModuleFileNameW(nullptr, path, MAX_PATH);
    HICON big = nullptr;
    ExtractIconExW(path, 0, &big, nullptr, 1);
    return big ? big : LoadIconW(nullptr, MAKEINTRESOURCEW(32512));
}

void remove_icon(UINT id) {
    NOTIFYICONDATAW nid{sizeof(nid)};
    nid.hWnd = g_hwnd; nid.uID = id;
    Shell_NotifyIconW(NIM_DELETE, &nid);
}

void show(Pending p) {
    UINT id = g_next_id++;
    g_click[id % 64] = std::move(p.on_click);
    NOTIFYICONDATAW nid{sizeof(nid)};
    nid.hWnd = g_hwnd; nid.uID = id;
    nid.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_INFO;
    nid.uCallbackMessage = kMsg;
    static HICON icon = app_icon();
    nid.hIcon = icon;
    nid.hBalloonIcon = icon;
    wcsncpy_s(nid.szTip, L"Cinder", _TRUNCATE);
    wcsncpy_s(nid.szInfoTitle, p.title.c_str(), _TRUNCATE);
    wcsncpy_s(nid.szInfo, p.body.empty() ? L" " : p.body.c_str(), _TRUNCATE);
    nid.dwInfoFlags = NIIF_USER | NIIF_LARGE_ICON;
    if (!Shell_NotifyIconW(NIM_ADD, &nid)) return;
    nid.uVersion = NOTIFYICON_VERSION_4;
    Shell_NotifyIconW(NIM_SETVERSION, &nid);
}

LRESULT CALLBACK wnd_proc(HWND h, UINT m, WPARAM w, LPARAM l) {
    if (m == kShow) {
        std::deque<Pending> q;
        { std::lock_guard<std::mutex> lk(g_mu); q.swap(g_queue); }
        for (Pending& p : q) show(std::move(p));
        return 0;
    }
    if (m == kMsg) {   // NOTIFYICON_VERSION_4: LOWORD(l) event, HIWORD(l) icon id
        UINT ev = LOWORD(l), id = HIWORD(l);
        if (ev == NIN_BALLOONUSERCLICK) {
            if (auto& fn = g_click[id % 64]) { auto f = std::move(fn); fn = nullptr; f(); }
            remove_icon(id);
        } else if (ev == NIN_BALLOONTIMEOUT || ev == NIN_BALLOONHIDE) {
            g_click[id % 64] = nullptr;
            remove_icon(id);
        }
        return 0;
    }
    return DefWindowProcW(h, m, w, l);
}

DWORD WINAPI notify_thread(void*) {
    WNDCLASSW wc{};
    wc.lpfnWndProc = wnd_proc;
    wc.hInstance = GetModuleHandleW(nullptr);
    wc.lpszClassName = L"CinderNotify";
    RegisterClassW(&wc);
    g_hwnd = CreateWindowExW(0, wc.lpszClassName, L"Cinder", 0, 0, 0, 0, 0, nullptr, nullptr, wc.hInstance, nullptr);
    SetEvent(g_ready);
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) DispatchMessageW(&msg);
    return 0;
}

}  // namespace

void cinder_notify(const std::string& title_utf8, const std::string& body_utf8, std::function<void()> on_click) {
    auto widen = [](const std::string& s) {
        std::wstring w(MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0), L'\0');
        MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), (int)w.size());
        return w;
    };
    std::wstring title = widen(title_utf8), body = widen(body_utf8);
    static std::once_flag once;
    std::call_once(once, [] {
        g_ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
        CreateThread(nullptr, 0, notify_thread, nullptr, 0, nullptr);
        WaitForSingleObject(g_ready, 5000);
    });
    if (!g_hwnd) return;
    { std::lock_guard<std::mutex> lk(g_mu); g_queue.push_back({title, body, std::move(on_click)}); }
    PostMessageW(g_hwnd, kShow, 0, 0);
}
