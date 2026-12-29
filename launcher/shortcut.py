"""Windows shortcuts (.lnk), read and changed with Windows' own IShellLink, in this process. Both raise OSError."""
import contextlib
import ctypes
import errno
import json
import os
import re
import shutil
import stat
import tempfile
import uuid
from ctypes import byref, c_int, c_long, c_uint32, c_void_p, c_wchar_p
from typing import Optional

PROGRAMS, DESKTOP = "A77F5D77-2E2B-44C3-A6A2-ABA601054A51", "B4BFCC3A-DB2C-424C-B029-7FE99A87C641"     # FOLDERID_Programs, FOLDERID_Desktop

CHANGED_MODE = -2147417850      # RPC_E_CHANGED_MODE: this thread has COM already, in its other way. That does too
SIZE = 32768                    # characters: the longest path Windows has
# name: its place and what it takes (shobjidl_core.h: IShellLinkW; objidl.h: IPersistFile, for Load and Save)
CALLS = {"QueryInterface": (0, c_void_p, c_void_p), "Release": (2,), "GetPath": (3, c_wchar_p, c_int, c_void_p, c_uint32),
         "SetDescription": (7, c_wchar_p), "SetWorkingDirectory": (9, c_wchar_p), "GetArguments": (10, c_wchar_p, c_int),
         "SetArguments": (11, c_wchar_p), "GetIconLocation": (16, c_wchar_p, c_int, c_void_p), "SetIconLocation": (17, c_wchar_p, c_int),
         "SetPath": (20, c_wchar_p), "Load": (5, c_wchar_p, c_uint32), "Save": (6, c_wchar_p, c_int)}


def _id(text):
    return (ctypes.c_byte * 16).from_buffer_copy(uuid.UUID(text).bytes_le)


def _call(on, name, *what):
    """A HRESULT that is a failure is raised as an OSError."""
    at, *takes = CALLS[name]
    gives = c_uint32 if name == "Release" else ctypes.HRESULT  # pyright: ignore[reportAttributeAccessIssue]
    return ctypes.WINFUNCTYPE(gives, *takes)(at, name)(on, *what)  # pyright: ignore[reportAttributeAccessIssue]


@contextlib.contextmanager
def _opened(path, mode):
    """call(name, ...) on the shortcut in the file at path."""
    ole = ctypes.WinDLL("ole32")  # pyright: ignore[reportAttributeAccessIssue]
    ole.CoInitializeEx.argtypes, ole.CoInitializeEx.restype = [c_void_p, c_uint32], c_long
    ole.CoCreateInstance.argtypes = [c_void_p, c_void_p, c_uint32, c_void_p, c_void_p]
    ole.CoCreateInstance.restype = ctypes.HRESULT  # pyright: ignore[reportAttributeAccessIssue]
    began = ole.CoInitializeEx(None, 2)     # COINIT_APARTMENTTHREADED
    if began < 0 and began != CHANGED_MODE:
        raise ctypes.WinError(began)  # pyright: ignore[reportAttributeAccessIssue]
    link, file = c_void_p(), c_void_p()
    try:
        ole.CoCreateInstance(byref(_id("00021401-0000-0000-C000-000000000046")), None, 1,                       # CLSID_ShellLink
                             byref(_id("000214F9-0000-0000-C000-000000000046")), byref(link))                   # IShellLinkW
        _call(link, "QueryInterface", byref(_id("0000010B-0000-0000-C000-000000000046")), byref(file))         # IPersistFile
        _call(file, "Load", path, mode)
        yield lambda name, *a: _call(file if name == "Save" else link, name, *a)
    finally:
        for p in (file, link):
            if p:
                _call(p, "Release")
        if began >= 0:
            ole.CoUninitialize()


def read(path):
    """{"target", "args", "icon"}. icon: "file,number", as Windows Script Host and install.ps1 have it."""
    target, args, icon, number = *(ctypes.create_unicode_buffer(SIZE) for _ in range(3)), c_int()
    with _opened(path, 0) as call:
        call("GetPath", target, SIZE, None, 0)
        call("GetArguments", args, SIZE)
        call("GetIconLocation", icon, SIZE, byref(number))
    return {"target": target.value, "args": args.value, "icon": f"{icon.value},{number.value}"}


def _write(path, *calls):
    with _opened(path, 2) as call:          # STGM_READWRITE
        for name, *what in (*calls, ("Save", path, 1)):
            call(name, *what)


def change(path, target, workdir, description, icon):
    """The shortcut at path opens target, without arguments. What else it has stays (a key, Discord's id for the taskbar)."""
    file, comma, number = icon.rpartition(",")
    if not comma or not re.fullmatch(r"\s*-?\d+\s*", number):     # (no number, and a comma can be in the file's name)
        file, number = icon, "0"
    _write(path, ("SetPath", target), ("SetArguments", ""), ("SetWorkingDirectory", workdir), ("SetDescription", description),
           ("SetIconLocation", file, int(number)))


def move(path, target, workdir):
    """The shortcut at path opens target, and everything else in it stays."""
    _write(path, ("SetPath", target), ("SetWorkingDirectory", workdir))


@contextlib.contextmanager
def writable(path):
    """A read-only file (the installer makes Discord's icon in the Start menu that) can be written in here, and is read-only again after it."""
    locked = not os.stat(path).st_mode & stat.S_IWRITE
    if locked:
        os.chmod(path, stat.S_IREAD | stat.S_IWRITE)
    try:
        yield
    finally:
        if locked:
            with contextlib.suppress(OSError):
                os.chmod(path, stat.S_IREAD)


def put(new, path, still=lambda: True):
    """The finished shortcut new takes the place of the one at path, as a whole: neither a full disk nor a power cut leaves half of it.
    When path is on another drive (a desktop can be on D:), a copy beside it does. still(): nobody has changed the one at path."""
    with open(new, "r+b") as f:
        os.fsync(f.fileno())
    try:
        with writable(path):
            os.replace(new, path)
        return
    except OSError as e:
        if e.errno != errno.EXDEV and getattr(e, "winerror", None) != 17:   # ERROR_NOT_SAME_DEVICE
            raise
    beside = f"{path}.{uuid.uuid4().hex}.cinder-new"    # (as install.ps1's Copy-Whole; both uninstallers know this name)
    try:
        with open(beside, "xb") as f:
            f.write(_bytes(new))
            f.flush()
            os.fsync(f.fileno())
        if not still():
            raise OSError("it was changed meanwhile")
        with writable(path):
            os.replace(beside, path)
    finally:    # (out here: on a full drive closing the file fails as well)
        if os.path.lexists(beside):
            os.remove(beside)


def _bytes(path):
    with open(path, "rb") as f:
        return f.read()


def known_folder(which):
    """One of the user's own folders (it can be redirected), or "" when Windows doesn't say."""
    try:
        out = c_wchar_p()
        get = ctypes.windll.shell32.SHGetKnownFolderPath  # pyright: ignore[reportAttributeAccessIssue]
        get.argtypes = [c_void_p, c_uint32, c_void_p, c_void_p]
        if get(byref(_id(which)), 0, None, byref(out)) == 0 and out.value:
            path = out.value
            ctypes.windll.ole32.CoTaskMemFree(out)  # pyright: ignore[reportAttributeAccessIssue]
            return path
    except (OSError, AttributeError, ValueError):
        pass
    return ""


def places():
    """Where a shortcut that opens Cinder can be: Discord's own that the installer took over or made, and Cinder's, for each channel."""
    programs, roaming = known_folder(PROGRAMS), os.environ.get("APPDATA")
    folders = [programs, programs and os.path.join(programs, "Discord Inc"), known_folder(DESKTOP),
               roaming and os.path.join(roaming, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar")]
    names = ["Discord", *(f"Cinder{channel}{more}" for channel in ("", " PTB", " Canary") for more in ("", " (try again)"))]
    return [os.path.join(folder, f"{name}.lnk") for folder in folders if folder for name in names]


def _recorded(home):
    """Replace also keeps existing shortcuts under their own names. Use only its records, never a search for other icons."""
    try:
        with open(os.path.join(home, "install.json"), encoding="utf-8-sig") as file:
            record = json.load(file)
    except FileNotFoundError:
        return
    if not isinstance(record, dict) or record.get("mode") != "Replace" or not isinstance(record.get("takeover"), list):
        return

    saved = os.path.join(home, "takeover")
    # Match install.ps1's Find-DiscordLinks. Its Programs can differ from the redirected Start menu.
    roaming = os.environ.get("APPDATA")
    folders = [known_folder(DESKTOP)]
    if roaming:
        programs = os.path.join(roaming, "Microsoft", "Windows", "Start Menu", "Programs")
        folders.extend([programs, os.path.join(programs, "Discord Inc"), os.path.join(programs, "Startup"),
                        os.path.join(roaming, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar")])
    allowed = {os.path.normcase(f) for f in folders if f and os.path.isabs(f)}
    for entry in record["takeover"]:
        if not isinstance(entry, dict) or entry.get("kind") != "shortcut" or entry.get("created"):
            continue
        path, backup = entry.get("path"), entry.get("backup")
        if not isinstance(path, str) or not isinstance(backup, str):
            continue
        if not all("\0" not in p and p.lower().endswith(".lnk") and ":" not in os.path.basename(p) for p in (path, backup)):
            continue
        if os.path.normcase(os.path.dirname(path)) in allowed and os.path.normcase(os.path.dirname(backup)) == os.path.normcase(saved):
            yield path, backup


def _plain(path, kind):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return False
    return kind(info.st_mode) and not getattr(info, "st_file_attributes", 0) & 0x400   # FILE_ATTRIBUTE_REPARSE_POINT


def open_app_again(home, where=None, read=read, write=move):
    """An update renames app to app.prev. When somebody clicks a shortcut while there is no app, Windows finds Cinder.exe in
    app.prev and writes that into the shortcut, which then opens nothing once app.prev is deleted. Each listed or recorded shortcut
    that opens exactly HOME's app.prev\\Cinder.exe opens app\\Cinder.exe again; no other is changed. Returns [(path, why)] for
    those that still open app.prev, or that can't be read now (in use, say) and so could: app.prev is not deleted then."""
    exe, prev = (os.path.join(home, folder, "Cinder.exe") for folder in ("app", "app.prev"))
    left = []
    if where is None:
        known: dict[str, tuple[str, Optional[str]]] = {os.path.normcase(p): (p, None) for p in places()}
        try:
            for path, backup in _recorded(home):
                known.setdefault(os.path.normcase(path), (path, backup))
        except (OSError, ValueError) as e:
            # Try the usual icons even when the record is busy. Keep app.prev for the ones we could not check.
            left.append(("Recorded shortcuts", f"can't be read: {e}"))
        candidates = known.values()
    else:
        candidates = ((path, None) for path in where)
    for path, backup in candidates:
        try:
            if backup:
                if not _plain(os.path.dirname(path), stat.S_ISDIR) or not _plain(path, stat.S_ISREG):
                    continue
            elif os.path.islink(path) or not os.path.isfile(path):
                continue
            was = _bytes(path)
            if os.path.normcase(os.path.abspath(read(path)["target"])) != os.path.normcase(os.path.abspath(prev)):
                continue
            if backup and not (_plain(os.path.dirname(backup), stat.S_ISDIR) and _plain(backup, stat.S_ISREG)):
                left.append((path, "the shortcut backup is missing or not a plain file"))
                continue
        except OSError as e:
            # A link deleted during the read needs no repair. If its state is still unknown, keep the old copy.
            try:
                if not (_plain(path, stat.S_ISREG) if backup else os.path.isfile(path)):
                    continue
            except OSError:
                pass
            left.append((path, f"can't be read: {e}"))
            continue
        if not os.path.isfile(exe):
            left.append((path, f"{exe} is not there"))
            continue
        new = None
        try:
            fd, new = tempfile.mkstemp(dir=home, prefix="shortcut.", suffix=".tmp")     # (both uninstallers know this name)
            os.close(fd)
            shutil.copyfile(path, new)
            write(new, exe, os.path.dirname(exe))

            def still():
                return _bytes(path) == was
            if not still():     # (the user or Discord was there meanwhile)
                raise OSError("it was changed meanwhile")
            put(new, path, still)
        except OSError as e:
            left.append((path, str(e)))
        finally:
            if new and os.path.lexists(new):
                with contextlib.suppress(OSError):
                    os.remove(new)
    return left
