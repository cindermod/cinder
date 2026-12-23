// The newest release's installer, offered by an older one. Included by installer.cpp, inside its
// namespace (it uses that file's helpers and State).
//
//   1. look(): when the window opens, a thread reads the first lines of the newest release's list on
//      GitHub. Only its version is taken, only as a.b.c, and nobody has checked it yet: it decides what
//      the button says and nothing else. No answer within a few seconds, or no release: nothing is said.
//   2. get(): after the click, this installer's own Cinder.exe is unpacked into a new temp folder. It
//      checks the list's signature, downloads the new installer and checks it (launcher/newest.py).
//   3. hand_over(): the new installer is opened without letting anybody else write to it, checked once
//      more, and started from right there while it is still held.
//   4. finish(): this process waits, without a window, until the new installer has closed, and deletes
//      it. The other files it made are gone by then. Each is deleted by its name.
//
// Uninstalling never comes here: wWinMain calls look() only when it opens to install. An option that
// works without a window mustn't call it either.
namespace newest {

constexpr wchar_t kHost[] = L"github.com";
constexpr wchar_t kPath[] = L"/cindermod/cinder/releases/latest/download/manifest.txt";
constexpr wchar_t kInstaller[] = L"CinderInstaller-windows-x86_64.exe";   // as launcher/newest.py has it
constexpr ULONGLONG kLookFor = 4000;              // ms for the look, all of it
constexpr ULONGLONG kFetchFor = 15 * 60 * 1000;   // and for the check and the download

enum What : WPARAM { kFound, kReady, kFailed };   // kMsgNewest's wParam

struct Version {
    unsigned n[3]{};
    bool ok = false;
};

// Exactly a.b.c in plain digits, without a zero in front (as launcher/newest.py). build: a "+..." or
// "-..." may follow, as in the versions installers write ("0.3.1+1a2b3c4").
template <class S> Version version_of(const S& s, bool build = false) {
    Version v;
    size_t at = 0;
    for (int i = 0; i < 3; i++) {
        if (i && (at >= s.size() || s[at++] != '.')) return v;
        size_t from = at;
        while (at < s.size() && s[at] >= '0' && s[at] <= '9' && at - from < 6) v.n[i] = v.n[i] * 10 + unsigned(s[at++] - '0');
        if (at == from || (s[from] == '0' && at - from > 1)) return v;
    }
    v.ok = at == s.size() || (build && (s[at] == '+' || s[at] == '-'));
    return v;
}

bool above(const Version& a, const Version& b) {
    return a.ok && b.ok && std::lexicographical_compare(b.n, b.n + 3, a.n, a.n + 3);
}

std::wstring text_of(const Version& v) {
    return std::to_wstring(v.n[0]) + L"." + std::to_wstring(v.n[1]) + L"." + std::to_wstring(v.n[2]);
}

// The version in the beginning of a manifest.txt: "cinder\t1\nversion\t<a.b.c>\n".
Version version_in(const std::string& s) {
    static const std::string head = "cinder\t1\nversion\t";
    size_t end = s.find('\n', head.size());
    if (s.compare(0, head.size(), head) != 0 || end == std::string::npos) return {};
    return version_of(s.substr(head.size(), end - head.size()));
}

struct Offer {
    Version latest;
    HANDLE mutex = nullptr, child = nullptr;   // child: the new installer, once it runs
    std::atomic<bool> fetching{false}, cancel{false};
    bool close = false;                        // the window was closed meanwhile
    std::wstring folder, sha, want;            // folder: the temp folder; want: the version get() asked for
    std::vector<std::wstring> files;           // every file in folder, by its path
} O;

// Whether a release can be offered here: above this installer, and not below what the chosen channel has.
// The same as the installed one is fine: an update leaves the old installer in Cinder\app, and that one
// can't repair the newer Cinder itself (too_old).
bool can_offer(const Version& latest, const std::wstring& own, const std::wstring& installed) {
    Version here = version_of(installed, true);
    return above(latest, version_of(own, true)) && (installed.empty() || (here.ok && !above(here, latest)));
}
bool offered() { return !S.uninstall_mode && can_offer(O.latest, S.version, S.installed); }
std::wstring shown() { return text_of(O.latest); }
std::wstring note() {
    return L"Cinder " + shown() + L" is out. \"Get Cinder " + shown() + L"\" downloads and opens its installer.";
}

// Why this installer must not install what it brought along, or empty: it never puts an older Cinder over
// a newer one. A version that can't be read doesn't count, so a broken install can still be repaired.
std::wstring too_old(const std::wstring& own, const std::wstring& installed) {
    Version here = version_of(installed, true), mine = version_of(own, true);
    if (!above(here, mine)) return {};
    return L"Cinder " + text_of(here) + L" is already installed. This installer has the older Cinder " + text_of(mine) +
           L", so it changed nothing. To go back to it, uninstall Cinder first. Your settings stay.";
}

// ---- one installer at a time ----------------------------------------------------------------
bool only_one() {
    O.mutex = CreateMutexW(nullptr, TRUE, L"Local\\CinderInstaller");
    return GetLastError() != ERROR_ALREADY_EXISTS;
}

// ---- the look -------------------------------------------------------------------------------
// The first bytes behind an https address, also after redirects. Empty for anything but a 200.
std::string first_bytes(const wchar_t* host, const wchar_t* path) {
    std::string got;
    HINTERNET s = WinHttpOpen(L"CinderInstaller", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, nullptr, nullptr, 0);
    if (!s) return got;
    WinHttpSetTimeouts(s, 3000, 3000, 3000, 3000);
    DWORD never = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP, status = 0, n = sizeof status;
    HINTERNET c = WinHttpConnect(s, host, INTERNET_DEFAULT_HTTPS_PORT, 0);
    HINTERNET r = c ? WinHttpOpenRequest(c, L"GET", path, nullptr, nullptr, nullptr, WINHTTP_FLAG_SECURE) : nullptr;
    if (r && WinHttpSetOption(r, WINHTTP_OPTION_REDIRECT_POLICY, &never, sizeof never) &&
        WinHttpSendRequest(r, nullptr, 0, nullptr, 0, 0, 0) && WinHttpReceiveResponse(r, nullptr) &&
        WinHttpQueryHeaders(r, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, nullptr, &status, &n, nullptr) && status == 200) {
        char buf[256];
        while (got.size() < sizeof buf && WinHttpReadData(r, buf, DWORD(sizeof buf - got.size()), &n) && n) got.append(buf, n);
    }
    for (HINTERNET h : {r, c, s}) if (h) WinHttpCloseHandle(h);
    return got;
}

DWORD WINAPI look_thread(LPVOID) {
    ULONGLONG start = GetTickCount64();
    Version v = version_in(first_bytes(kHost, kPath));
    // Later than that the user is already reading or clicking, and the button stays what it is.
    if (v.ok && GetTickCount64() - start < kLookFor) PostMessageW(S.wnd, kMsgNewest, kFound, (LPARAM) new Version(v));
    return 0;
}

void look() {
    if (HANDLE t = CreateThread(nullptr, 0, look_thread, nullptr, 0, nullptr)) CloseHandle(t);
}

// ---- the download ----------------------------------------------------------------------------
std::string read_small(const std::wstring& path) {
    HANDLE f = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (f == INVALID_HANDLE_VALUE) return {};
    char buf[2048];
    DWORD n = 0;
    if (!ReadFile(f, buf, sizeof buf, &n, nullptr)) n = 0;
    CloseHandle(f);
    return std::string(buf, n);
}

// A new folder in the user's temp folder, that this process made. Empty when that didn't work.
std::wstring new_folder() {
    wchar_t tmp[MAX_PATH + 1], guid[40];
    GUID g;
    DWORD n = GetTempPathW(MAX_PATH + 1, tmp);
    if (!n || n > MAX_PATH || FAILED(CoCreateGuid(&g)) || !StringFromGUID2(g, guid, 40)) return {};
    std::wstring dir = std::wstring(tmp, n) + L"cinder-" + guid;
    return CreateDirectoryW(dir.c_str(), nullptr) ? dir : std::wstring();
}

// Deletes the files on the list, then the folders they were in while those are empty. Nothing is
// looked for: what isn't on the list stays, and so does its folder. but: a file to keep for now.
void clean_up(const std::wstring& but = {}) {
    std::vector<std::wstring> dirs;
    int tries = 30;   // for all of them together
    for (auto& f : O.files) {
        if (f == but) continue;
        // A program that has just ended can still be held for a moment, by a virus scanner for one.
        while (!DeleteFileW(f.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND && GetLastError() != ERROR_PATH_NOT_FOUND && tries-- > 0)
            Sleep(100);
        for (size_t at = f.find_last_of(L'\\'); at != std::wstring::npos && at > O.folder.size(); at = f.find_last_of(L'\\', at - 1))
            dirs.push_back(f.substr(0, at));
    }
    std::sort(dirs.begin(), dirs.end(), [](auto& a, auto& b) { return a.size() != b.size() ? a.size() > b.size() : a > b; });
    dirs.erase(std::unique(dirs.begin(), dirs.end()), dirs.end());
    for (auto& d : dirs) RemoveDirectoryW(d.c_str());
    if (!O.folder.empty()) RemoveDirectoryW(O.folder.c_str());
    O.files.clear();
    if (but.empty()) O.folder.clear();
    else O.files.push_back(but);
}

// Why not, or empty: then the new installer is in O.folder and O.sha is what it has to be.
std::wstring fetch(const std::wstring& version, const std::wstring& own, const std::wstring& installed) {
    post_status(L"Getting Cinder " + version + L" ready...");
    O.folder = new_folder();
    if (O.folder.empty()) return L"the temp folder can't be written to";
    std::wstring err, app = O.folder + L"\\app", exe = O.folder + L"\\" + kInstaller;
    for (const std::wstring& f : {exe, exe + L".part", O.folder + L"\\result.txt", O.folder + L"\\progress.txt"}) O.files.push_back(f);
    if (!unpack(app, &err, &O.files)) return err;
    if (O.cancel) return L"cancelled";
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cinder = app + L"\\Cinder.exe";
    std::wstring cmd = L"\"" + cinder + L"\" --fetch-installer \"" + O.folder + L"\" " + version + L" \"" + own + L"\"" +
                       (installed.empty() ? L"" : L" \"" + installed + L"\"");
    if (!CreateProcessW(cinder.c_str(), cmd.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, app.c_str(), &si, &pi))
        return L"the check could not be started";
    CloseHandle(pi.hThread);
    int last = -1;
    DWORD waited;
    for (ULONGLONG start = GetTickCount64(); (waited = WaitForSingleObject(pi.hProcess, 200)) == WAIT_TIMEOUT;) {
        if (O.cancel || GetTickCount64() - start > kFetchFor) {
            TerminateProcess(pi.hProcess, 1);
            WaitForSingleObject(pi.hProcess, 5000);
            break;
        }
        std::string p = read_small(O.folder + L"\\progress.txt");
        int pct = p.empty() ? -1 : std::clamp(atoi(p.c_str()), 0, 100);
        if (pct > last) {
            post_percent(last = pct);
            post_status(L"Downloading Cinder " + version + L" (" + std::to_wstring(pct) + L"%)");
        }
    }
    DWORD code = 1;
    if (waited == WAIT_OBJECT_0) GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    if (O.cancel) return L"cancelled";
    if (waited != WAIT_OBJECT_0) return L"it took too long";
    std::string result = read_small(O.folder + L"\\result.txt");
    if (code != 0) return result.empty() ? L"the check did not finish" : widen(result);
    if (result.size() < 66 || result[64] != ' ') return L"the check did not finish";
    O.sha = widen(result.substr(0, 64));
    return {};
}

struct Ask { std::wstring version, own, installed; };

DWORD WINAPI fetch_thread(LPVOID p) {
    Ask a = *(Ask*)p;
    delete (Ask*)p;
    std::wstring why = fetch(a.version, a.own, a.installed);
    PostMessageW(S.wnd, kMsgNewest, why.empty() ? kReady : kFailed, (LPARAM) new std::wstring(why));
    return 0;
}

void get() {
    if (S.busy) return;
    S.installed = installed_version(S.channel);   // Cinder may have updated itself since this window opened
    if (!offered()) { InvalidateRect(S.wnd, nullptr, FALSE); return; }
    S.busy = true;
    S.pct = -1;
    S.status_error = S.status_ok = false;
    O.cancel = false;
    O.fetching = true;
    O.want = shown();
    SetTimer(S.wnd, kAnimTimer, kAnimEvery, nullptr);
    HANDLE t = CreateThread(nullptr, 0, fetch_thread, new Ask{O.want, S.version, S.installed}, 0, nullptr);
    if (t) CloseHandle(t);
    else PostMessageW(S.wnd, kMsgNewest, kFailed, (LPARAM) new std::wstring(L"Windows could not start it"));
    InvalidateRect(S.wnd, nullptr, FALSE);
}

// The window is being closed. True while a download has to end first.
bool stop() {
    if (!O.fetching) return false;
    O.cancel = O.close = true;
    return true;
}

// ---- the hand-over ---------------------------------------------------------------------------
std::wstring sha256_of(HANDLE f) {
    BCRYPT_HASH_HANDLE h = nullptr;
    if (BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &h, nullptr, 0, nullptr, 0, 0) != 0) return {};
    std::vector<uint8_t> buf(1 << 20);
    DWORD n = 0;
    bool ok = true;
    while ((ok = ReadFile(f, buf.data(), (DWORD)buf.size(), &n, nullptr)) && n)
        if (BCryptHashData(h, buf.data(), n, 0) != 0) { ok = false; break; }
    uint8_t d[32];
    ok = ok && BCryptFinishHash(h, d, sizeof d, 0) == 0;
    BCryptDestroyHash(h);
    std::wstring hex;
    for (uint8_t b : d) { hex += L"0123456789abcdef"[b >> 4]; hex += L"0123456789abcdef"[b & 15]; }
    return ok ? hex : std::wstring();
}

// Opens exe so that nobody can write to it, rename or delete it until the handle is closed, and says
// whether it is the file with that SHA-256. INVALID_HANDLE_VALUE when it isn't.
HANDLE hold(const std::wstring& exe, const std::wstring& sha) {
    HANDLE f;
    // A virus scanner may still have the new file open. The checksum comes after that, so waiting is safe.
    for (int i = 0; (f = CreateFileW(exe.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr)) ==
                        INVALID_HANDLE_VALUE && GetLastError() == ERROR_SHARING_VIOLATION && i < 10; i++)
        Sleep(200);
    if (f == INVALID_HANDLE_VALUE) return f;
    if (sha.size() == 64 && sha256_of(f) == sha) return f;
    CloseHandle(f);
    return INVALID_HANDLE_VALUE;
}

// Starts the new installer and gives it the place of the one installer that may run. Why not, or empty.
std::wstring hand_over() {
    std::wstring exe = O.folder + L"\\" + kInstaller;
    HANDLE f = hold(exe, O.sha);
    if (f == INVALID_HANDLE_VALUE) return L"the download was changed or can't be opened";
    if (O.mutex) CloseHandle(O.mutex);
    O.mutex = nullptr;
    STARTUPINFOW si{sizeof si};
    PROCESS_INFORMATION pi{};
    std::wstring cmd = L"\"" + exe + L"\" --channel " + kChannelId[S.channel];
    // Not in this one's current folder: that can be Cinder\app, which couldn't be replaced then.
    std::wstring dir = env(L"SystemRoot") + L"\\System32";
    bool ok = CreateProcessW(exe.c_str(), cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, dir.c_str(), &si, &pi);
    CloseHandle(f);
    if (!ok) {
        only_one();
        return L"Windows didn't start it";
    }
    AllowSetForegroundWindow(pi.dwProcessId);
    CloseHandle(pi.hThread);
    O.child = pi.hProcess;
    return {};
}

void message(WPARAM what, LPARAM lp) {
    if (what == kFound) {
        O.latest = *(Version*)lp;
        delete (Version*)lp;
        InvalidateRect(S.wnd, nullptr, FALSE);
        return;
    }
    std::wstring why = *(std::wstring*)lp;
    delete (std::wstring*)lp;
    O.fetching = false;
    S.busy = false;
    S.pct = -1;
    KillTimer(S.wnd, kAnimTimer);
    if (what == kReady && !O.close) {
        why = hand_over();
        if (why.empty()) {
            DestroyWindow(S.wnd);
            clean_up(O.folder + L"\\" + kInstaller);   // that one runs now; finish() does the rest
            return;
        }
    }
    clean_up();
    if (O.close) { DestroyWindow(S.wnd); return; }
    S.installed = installed_version(S.channel);
    bool can = too_old(S.version, S.installed).empty();
    if (can) O.latest = {};   // back to what this installer brought along, unless that is refused: then only trying again helps
    S.status = L"Cinder " + O.want + L" was not opened: " + why + (can ? L". You can install the version in this file." : L". Try again later.");
    S.status_error = true;
    InvalidateRect(S.wnd, nullptr, FALSE);
}

void finish() {
    if (O.child) {
        // The copy in Cinder\app must not run while the new installer replaces that folder, so it doesn't
        // wait. The new installer stays in the temp folder then.
        std::wstring root = cinder_root() + L"\\";
        if (_wcsnicmp(self_path().c_str(), root.c_str(), root.size()) != 0) {
            WaitForSingleObject(O.child, INFINITE);
            clean_up();
        }
        CloseHandle(O.child);
        O.child = nullptr;
    }
    if (O.mutex) CloseHandle(O.mutex);
}

}  // namespace newest
