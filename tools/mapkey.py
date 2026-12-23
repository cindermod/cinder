"""The stored patch map signing key, for a signer that is not the job that makes maps (docs/map-schedule.md).

    python tools/mappipeline.py key-setup [--key-store PATH]       once, by hand, on that machine
    python tools/mappipeline.py sign --all DIR --key-store [PATH]  without asking for the key
    python tools/mappipeline.py key-check                          is it the right key? Stores nothing

The key is 32 random bytes in base64. key-setup asks for it without echo, checks that it gives PUBLIC_KEY in
patcher/map_pubkey.py, and stores it protected for the user who signs. Nothing prints it.

- Windows: a DPAPI blob (CryptProtectData, CurrentUser scope) in
  %LOCALAPPDATA%\\Cinder\\map-signing\\key.dpapi: only that Windows user, on that machine, can open it.
- Linux and macOS: the seed in base64 in a 0600 file in a 0700 folder,
  ~/.config/cinder/map-signing/key, owned by the signer's own user. load() refuses a file anyone else
  can read or that another user owns. Under systemd, LoadCredential=cinder-map-key:<that file>
  hands it to the signer as $CREDENTIALS_DIRECTORY/cinder-map-key, which load() reads first.
"""
import base64
import ctypes
import getpass
import os
import sys
import warnings

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "patcher"))
import ed25519  # noqa: E402

CREDENTIAL = "cinder-map-key"              # the systemd credential name
DESCRIPTION = "Cinder patch map signing key"
KEY_ITEM = "Cinder patch map signing key v2"   # what the maintainer's entry with the key is called


class KeyStoreError(Exception):
    """The stored key can't be used: the reason is the message (never the key)."""


def default_path():
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~\\AppData\\Local")
        return os.path.join(base, "Cinder", "map-signing", "key.dpapi")
    return os.path.join(os.path.expanduser("~"), ".config", "cinder", "map-signing", "key")


def note_path():
    """A key stored elsewhere (--key-store) leaves a note here that this user has one: mapjob.py looks for it."""
    return default_path() + ".elsewhere"


def parse_seed(encoded):
    """The 32 bytes that base64 text stands for. Anything else, a password too, is refused."""
    try:
        seed = base64.b64decode(encoded, validate=True)
    except ValueError:
        seed = b""
    if len(seed) != 32 or base64.b64encode(seed).decode("ascii") != encoded:
        raise KeyStoreError("that isn't a map signing key (32 bytes in base64: 44 characters, the last one is =)")
    return seed


def ask(pubkey=None):
    """Asks for the key without showing it. KeyStoreError (never with the key in it) when it isn't the one that
    belongs to patcher/map_pubkey.py, or when this terminal would show it."""
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        try:
            text = getpass.getpass(f"The key in '{KEY_ITEM}' (nothing is shown): ")
        except (getpass.GetPassWarning, EOFError):
            raise KeyStoreError("this terminal can't hide what you type: use a normal one") from None
    seed = parse_seed(text.strip())
    if public_key(seed) != _expected(pubkey):
        raise KeyStoreError("that key isn't the one in patcher/map_pubkey.py. Is it another entry, for example the old one?")
    return seed


def public_key(seed):
    return base64.b64encode(ed25519.public_key(seed)).decode()


def _expected(pubkey):
    if pubkey is None:
        from map_pubkey import PUBLIC_KEY as pubkey
    return pubkey


# --- Windows DPAPI (ctypes, no extra packages)

class _Blob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]


def _blob(data):
    buf = ctypes.create_string_buffer(data, len(data))
    return _Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_ubyte))), buf


def _take(blob):
    try:
        return ctypes.string_at(blob.pbData, blob.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(blob.pbData)


UI_FORBIDDEN = 0x1


def dpapi_protect(data):
    src, _keep = _blob(data)
    out = _Blob()
    if not ctypes.windll.crypt32.CryptProtectData(ctypes.byref(src), DESCRIPTION, None, None, None,
                                                  UI_FORBIDDEN, ctypes.byref(out)):
        raise KeyStoreError(f"CryptProtectData failed (error {ctypes.GetLastError()})")
    return _take(out)


def dpapi_unprotect(data):
    src, _keep = _blob(data)
    out = _Blob()
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(src), None, None, None, None,
                                                    UI_FORBIDDEN, ctypes.byref(out)):
        raise KeyStoreError("the stored key can't be opened by this Windows user on this machine "
                            f"(CryptUnprotectData error {ctypes.GetLastError()}): run key-setup as the user who signs")
    return _take(out)


# --- store and load

def _posix():
    return os.name != "nt"


def _check_folder(folder):
    """An existing folder may hold the key only if it is the job user's own and nobody else can
    write to it (POSIX). It is checked, never changed: the key may sit in a folder of the user's that
    holds other things (a bare file name puts it in the current folder)."""
    if not _posix():
        return
    st = os.stat(folder)
    if st.st_uid != os.getuid():
        raise KeyStoreError(f"{folder} belongs to another user: choose a folder of your own (nothing was stored)")
    if st.st_mode & 0o022:
        raise KeyStoreError(f"{folder} can be written by others (mode {oct(st.st_mode & 0o777)}): "
                            "choose a private folder (nothing was stored)")


def write_private(path, data):
    """Write data to path as a 0600 file. A missing folder is made as a new dedicated one (0700, the
    folders above it as usual); an existing one, including the current folder for a bare file name,
    is only checked (_check_folder)."""
    folder = os.path.dirname(path) or os.curdir
    if os.path.isdir(folder):
        _check_folder(folder)
    else:
        os.makedirs(folder, mode=0o700)
        if _posix():
            os.chmod(folder, 0o700)                 # the new folder only, whatever the umask
    tmp = f"{path}.{os.getpid()}.part"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


def store(seed, path=None, pubkey=None, dpapi=None):
    """Store the seed protected at path (default_path()) after checking it gives the expected key.
    dpapi: None (on Windows), True or False. Returns the path. At another place than default_path() it
    leaves a note (note_path) that says where, never the key."""
    if public_key(seed) != _expected(pubkey):
        raise KeyStoreError("that key isn't the one in patcher/map_pubkey.py: nothing was stored")
    path = path or default_path()
    use_dpapi = (os.name == "nt") if dpapi is None else dpapi
    data = dpapi_protect(seed) if use_dpapi else base64.b64encode(seed) + b"\n"
    if os.path.realpath(path) != os.path.realpath(default_path()):
        write_private(note_path(), f"This user has Cinder's map signing key, at {os.path.abspath(path)}\n".encode())
    write_private(path, data)
    return path


def check_private(path):
    """Refuse a key file, or another one only this user may write, that other users could read or replace (POSIX only)."""
    if os.name == "nt":
        return
    st = os.stat(path)
    if st.st_uid != os.getuid():
        raise KeyStoreError(f"{path} belongs to another user")
    if st.st_mode & 0o077:
        raise KeyStoreError(f"{path} can be read by others (mode {oct(st.st_mode & 0o777)}): chmod 600 it")
    folder = os.stat(os.path.dirname(os.path.abspath(path)))
    if folder.st_mode & 0o022:
        raise KeyStoreError(f"{os.path.dirname(path)} can be written by others: chmod 700 it")


def load(path=None, pubkey=None, dpapi=None, env=None):
    """The stored seed, checked against the expected public key. Looked for in
    $CREDENTIALS_DIRECTORY/cinder-map-key (systemd) when no path is given, else at path
    (default_path()). Raises KeyStoreError (never with the key in it)."""
    env = os.environ if env is None else env
    cred = os.path.join(env["CREDENTIALS_DIRECTORY"], CREDENTIAL) if env.get("CREDENTIALS_DIRECTORY") else None
    if path is None and cred and os.path.isfile(cred):
        path, use_dpapi = cred, False                  # systemd gives a private copy; no mode check needed
    else:
        path = path or default_path()
        use_dpapi = (os.name == "nt") if dpapi is None else dpapi
        if not os.path.isfile(path):
            raise KeyStoreError(f"no stored signing key at {path}: run `mappipeline.py key-setup` once")
        check_private(path)
    with open(path, "rb") as f:
        data = f.read()
    if use_dpapi:
        seed = dpapi_unprotect(data)
    else:
        try:
            seed = base64.b64decode(data.strip(), validate=True)
        except ValueError:
            raise KeyStoreError(f"{path} isn't a stored signing key")
    if len(seed) != 32 or public_key(seed) != _expected(pubkey):
        raise KeyStoreError(f"the key stored at {path} isn't the one in patcher/map_pubkey.py "
                            "(rotated? run key-setup again)")
    return seed
