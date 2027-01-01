// core/platform.h on Windows.
#include "core/platform.h"
#include "core/data_dir.h"
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wincodec.h>
#include <cstdio>
#include <thread>

#include "core/log.h"
#include "core/no_throw.h"

namespace plat {
namespace {
std::wstring widen(const std::string& s) {
    std::wstring w(MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), (int)w.size());
    return w;
}
std::string narrow(const std::wstring& w) {
    std::string s(WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr), '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), s.data(), (int)s.size(), nullptr, nullptr);
    return s;
}
int64_t to_i64(const FILETIME& t) { return (int64_t)(((uint64_t)t.dwHighDateTime << 32) | t.dwLowDateTime); }

// Phoenix's main window: the largest visible top-level window of this process. (The foreground
// window at click time is usually the popup menu, which closes right away.)
HWND main_window() {
    struct Best { HWND h = nullptr; long long area = 0; } best;
    EnumWindows([](HWND h, LPARAM lp) -> BOOL {
        DWORD pid = 0;
        GetWindowThreadProcessId(h, &pid);
        if (pid != GetCurrentProcessId() || !IsWindowVisible(h) || GetWindow(h, GW_OWNER)) return TRUE;
        RECT r;
        GetWindowRect(h, &r);
        long long a = (long long)(r.right - r.left) * (r.bottom - r.top);
        Best* b = (Best*)lp;
        if (a > b->area) { b->area = a; b->h = h; }
        return TRUE;
    }, (LPARAM)&best);
    return best.h;
}
}  // namespace

uint64_t now_ms() { return GetTickCount64(); }

// %LOCALAPPDATA%\Cinder; CINDER_DATA_DIR overrides it, as on Linux (a test copy of Discord that
// keeps Cinder's settings, logs and health.json in its own folder).
fs::path data_dir() {
    // Checked once: the answer may not change while Cinder runs. One that cannot be used is not
    // replaced by the normal folder, which whoever set this wants left alone.
    static const std::wstring set = data_dir_setting();
    if (!set.empty()) {
        static const fs::path dir = usable_data_dir(set);
        return dir;
    }
    wchar_t* local = nullptr;
    fs::path dir;
    if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) dir = normal_data_dir(fs::path(local) / L"Cinder");
    if (local) CoTaskMemFree(local);
    return dir;
}

bool read_file(const fs::path& path, std::string& out) {
    FILE* f = _wfopen(path.c_str(), L"rb");
    if (!f) return false;
    out.clear();
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof buf, f)) > 0) out.append(buf, n);
    const bool ok = !ferror(f);   // else out is only the first part
    fclose(f);
    return ok;
}

bool write_file_atomic(const fs::path& path, const std::string& data, int64_t* mtime) {
    // A neighbouring .tmp can be a file in its own right. Only write a file we created.
    GUID id{};
    if (FAILED(CoCreateGuid(&id))) return false;
    std::wstring name = L".cinder-save-";
    constexpr wchar_t hex[] = L"0123456789abcdef";
    const auto* bytes = reinterpret_cast<const unsigned char*>(&id);
    for (size_t i = 0; i < sizeof id; ++i) {
        name += hex[bytes[i] >> 4];
        name += hex[bytes[i] & 15];
    }
    const auto tmp = path.parent_path() / (name + L".tmp");
    HANDLE h = CreateFileW(tmp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD w = 0;
    bool ok = WriteFile(h, data.data(), (DWORD)data.size(), &w, nullptr) && w == data.size() && FlushFileBuffers(h);
    CloseHandle(h);
    if (!ok || !MoveFileExW(tmp.c_str(), path.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
        DeleteFileW(tmp.c_str());
        return false;
    }
    if (mtime) file_mtime(path, *mtime);
    return true;
}

bool file_mtime(const fs::path& path, int64_t& mtime) {
    WIN32_FILE_ATTRIBUTE_DATA a;
    if (!GetFileAttributesExW(path.c_str(), GetFileExInfoStandard, &a)) return false;
    mtime = to_i64(a.ftLastWriteTime);
    return true;
}

bool clipboard_set(const std::string& text) {
    std::wstring w = widen(text);
    bool ok = false;
    if (OpenClipboard(nullptr)) {
        EmptyClipboard();
        if (HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE, (w.size() + 1) * sizeof(wchar_t))) {
            memcpy(GlobalLock(h), w.c_str(), (w.size() + 1) * sizeof(wchar_t));
            GlobalUnlock(h);
            ok = SetClipboardData(CF_UNICODETEXT, h) != nullptr;
            if (!ok) GlobalFree(h);
        }
        CloseClipboard();
    }
    return ok;
}

bool app_focused() {
    HWND w = GetForegroundWindow();
    DWORD pid = 0;
    if (w) GetWindowThreadProcessId(w, &pid);
    return pid == GetCurrentProcessId();
}

bool reduced_motion() {
    BOOL moves = TRUE;   // "Animation effects" in Windows' settings
    return SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &moves, 0) && !moves;
}

int pointer_inside() {
    POINT p;
    if (!GetCursorPos(&p)) return -1;
    HWND w = WindowFromPoint(p);
    DWORD pid = 0;
    if (w) GetWindowThreadProcessId(w, &pid);
    return pid == GetCurrentProcessId() ? 1 : 0;
}

bool decode_image(const std::string& bytes, uint32_t& w, uint32_t& h, std::string& rgba) {
    if (bytes.empty() || bytes.size() > (64u << 20)) return false;
    HRESULT co = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    IWICImagingFactory* f = nullptr;
    IWICStream* st = nullptr;
    IWICBitmapDecoder* dec = nullptr;
    IWICBitmapFrameDecode* frame = nullptr;
    IWICFormatConverter* conv = nullptr;
    bool ok = false;
    UINT fw = 0, fh = 0;
    if (SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f))) &&
        SUCCEEDED(f->CreateStream(&st)) &&
        SUCCEEDED(st->InitializeFromMemory((BYTE*)bytes.data(), (DWORD)bytes.size())) &&
        SUCCEEDED(f->CreateDecoderFromStream(st, nullptr, WICDecodeMetadataCacheOnDemand, &dec)) &&
        SUCCEEDED(dec->GetFrame(0, &frame)) &&
        SUCCEEDED(frame->GetSize(&fw, &fh)) && fw && fh && fw <= 4096 && fh <= 4096 &&
        SUCCEEDED(f->CreateFormatConverter(&conv)) &&
        SUCCEEDED(conv->Initialize(frame, GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeNone, nullptr, 0.0, WICBitmapPaletteTypeCustom))) {
        rgba.assign((size_t)fw * fh * 4, '\0');
        if (SUCCEEDED(conv->CopyPixels(nullptr, fw * 4, (UINT)rgba.size(), (BYTE*)rgba.data()))) {
            w = fw; h = fh; ok = true;
        }
    }
    for (IUnknown* u : {(IUnknown*)conv, (IUnknown*)frame, (IUnknown*)dec, (IUnknown*)st, (IUnknown*)f}) if (u) u->Release();
    if (SUCCEEDED(co)) CoUninitialize();
    return ok;
}

void pick_file(const std::string& title_utf8, std::function<void(std::string, std::string, std::string)> done) {
    std::wstring title = widen(title_utf8);
    std::thread([title, done = std::move(done)] {
        HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        bool co = SUCCEEDED(hr);
        std::string name, error, bytes;
        std::wstring path;
        HWND owner = main_window();
        IFileOpenDialog* dlg = nullptr;
        hr = CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dlg));
        if (SUCCEEDED(hr)) {
            DWORD opts = 0;
            dlg->GetOptions(&opts);
            dlg->SetOptions(opts | FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR);
            dlg->SetTitle(title.c_str());
            hr = dlg->Show(owner);
            if (SUCCEEDED(hr)) {
                IShellItem* item = nullptr;
                if (SUCCEEDED(hr = dlg->GetResult(&item))) {
                    PWSTR p = nullptr;
                    if (SUCCEEDED(hr = item->GetDisplayName(SIGDN_FILESYSPATH, &p))) { path = p; CoTaskMemFree(p); }
                    item->Release();
                }
            }
            dlg->Release();
        }
        if (hr == HRESULT_FROM_WIN32(ERROR_CANCELLED)) hr = S_OK;   // closed without a file
        if (FAILED(hr)) {
            char buf[16]; snprintf(buf, sizeof buf, "%08lx", (unsigned long)hr);
            error = std::string("the file dialog failed (0x") + buf + ")";
            vp_log("openFile: dialog failed, hr 0x%08lx (owner %p)", (unsigned long)hr, (void*)owner);
        }
        if (!path.empty()) {
            name = narrow(path.substr(path.find_last_of(L"\\/") + 1));
            HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr);
            LARGE_INTEGER size{};
            if (f == INVALID_HANDLE_VALUE || !GetFileSizeEx(f, &size)) error = "could not open the file";
            else if (size.QuadPart > (500ll << 20)) error = "the file is larger than 500 MB";
            else {
                bytes.resize((size_t)size.QuadPart);
                DWORD got = 0;
                if (!ReadFile(f, bytes.data(), (DWORD)bytes.size(), &got, nullptr) || got != bytes.size()) error = "could not read the file";
            }
            if (f != INVALID_HANDLE_VALUE) CloseHandle(f);
            if (!error.empty()) bytes.clear();
        }
        if (co) CoUninitialize();
        done(std::move(name), std::move(error), std::move(bytes));
    }).detach();
}

void save_file(const std::string& title_utf8, const std::string& name_utf8, std::string bytes, std::function<void(bool, std::string)> done) {
    std::thread([title = widen(title_utf8), name = widen(name_utf8), bytes = std::move(bytes), done = std::move(done)] {
        HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        const bool co = SUCCEEDED(hr);
        std::wstring path;
        IFileSaveDialog* dlg = nullptr;
        hr = CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dlg));
        if (SUCCEEDED(hr)) {
            DWORD opts = 0;
            dlg->GetOptions(&opts);
            dlg->SetOptions(opts | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR | FOS_OVERWRITEPROMPT);
            dlg->SetTitle(title.c_str());
            dlg->SetFileName(name.c_str());
            IShellItem* item = nullptr;
            if (SUCCEEDED(hr = dlg->Show(main_window())) && SUCCEEDED(hr = dlg->GetResult(&item))) {
                PWSTR p = nullptr;
                if (SUCCEEDED(hr = item->GetDisplayName(SIGDN_FILESYSPATH, &p))) { path = p; CoTaskMemFree(p); }
                item->Release();
            }
            dlg->Release();
        }
        std::string error;
        if (FAILED(hr) && hr != HRESULT_FROM_WIN32(ERROR_CANCELLED)) {
            char buf[16]; snprintf(buf, sizeof buf, "%08lx", (unsigned long)hr);
            error = std::string("the file dialog failed (0x") + buf + ")";
        }
        const bool saved = !path.empty() && write_file_atomic(path, bytes);
        if (!path.empty() && !saved) error = "could not write the file";
        if (co) CoUninitialize();
        done(saved, std::move(error));
    }).detach();
}

void start_thread(size_t stack, std::function<void()> fn) {
    auto* f = new std::function<void()>(std::move(fn));
    HANDLE t = CreateThread(nullptr, stack, [](LPVOID p) -> DWORD {
        auto* f = (std::function<void()>*)p;
        cinder_no_throw("thread", *f);
        delete f;
        return 0;
    }, f, 0, nullptr);
    if (t) CloseHandle(t); else delete f;
}

void watch_folder(const fs::path& folder, std::function<void(bool over)> changed) {
    start_thread(256 << 10, [folder, changed] {
        HANDLE h = FindFirstChangeNotificationW(folder.c_str(), TRUE,
            FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE);
        if (h == INVALID_HANDLE_VALUE) return changed(true);
        while (WaitForSingleObject(h, INFINITE) == WAIT_OBJECT_0) {
            if (GetFileAttributesW(folder.c_str()) == INVALID_FILE_ATTRIBUTES) break;
            changed(false);
            Sleep(100);   // (a program that writes a thousand files: ten times a second is enough)
            if (!FindNextChangeNotification(h)) break;
        }
        FindCloseChangeNotification(h);
        changed(true);
    });
}

bool open_url(const std::string& url) {
    return (INT_PTR)ShellExecuteW(nullptr, L"open", widen(url).c_str(), nullptr, nullptr, SW_SHOWNORMAL) > 32;
}
}  // namespace plat
