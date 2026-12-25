"""Windows shortcuts (.lnk), read and changed with Windows' own IShellLink, in this process. Both raise OSError."""
import contextlib
import ctypes
import re
import uuid
from ctypes import byref, c_int, c_long, c_uint32, c_void_p, c_wchar_p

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


def change(path, target, workdir, description, icon):
    """The shortcut at path opens target, without arguments. What else it has stays (a key, Discord's id for the taskbar)."""
    file, comma, number = icon.rpartition(",")
    if not comma or not re.fullmatch(r"\s*-?\d+\s*", number):     # (no number, and a comma can be in the file's name)
        file, number = icon, "0"
    with _opened(path, 2) as call:          # STGM_READWRITE
        for name, *what in (("SetPath", target), ("SetArguments", ""), ("SetWorkingDirectory", workdir), ("SetDescription", description),
                            ("SetIconLocation", file, int(number)), ("Save", path, 1)):
            call(name, *what)
