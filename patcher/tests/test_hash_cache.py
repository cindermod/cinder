"""linux.py's phoenix_sha256: the binary's hash is reused while the file is unchanged, and computed
again when it changes (a Discord update, or a file swapped in place).

Run with `python -m pytest patcher/tests` or `python patcher/tests/test_hash_cache.py`.
"""
import keep_in_folder  # noqa: F401  (first: the code under test works out its paths when imported)
import hashlib, os, sys, tempfile

PATCHER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, PATCHER)
import linux  # noqa: E402


def _counting():
    calls = []
    real = linux.sha256_file
    def counted(path):
        calls.append(path)
        return real(path)
    linux.sha256_file = counted
    return calls, real


def test_reused_while_unchanged_and_redone_after_a_change():
    with tempfile.TemporaryDirectory() as d:
        binary, root = os.path.join(d, "discord-phoenix"), os.path.join(d, "data")
        with open(binary, "wb") as f:
            f.write(b"one")
        calls, real = _counting()
        try:
            assert linux.phoenix_sha256(binary, root) == hashlib.sha256(b"one").hexdigest()
            assert linux.phoenix_sha256(binary, root) == hashlib.sha256(b"one").hexdigest()
            assert len(calls) == 1, calls
            # An update writes a new file: new inode, size or mtime.
            os.remove(binary)
            with open(binary, "wb") as f:
                f.write(b"two!")
            assert linux.phoenix_sha256(binary, root) == hashlib.sha256(b"two!").hexdigest()
            assert len(calls) == 2, calls
        finally:
            linux.sha256_file = real


def test_a_broken_cache_file_is_ignored():
    with tempfile.TemporaryDirectory() as d:
        binary = os.path.join(d, "discord-phoenix")
        with open(binary, "wb") as f:
            f.write(b"x")
        with open(os.path.join(d, linux.HASH_CACHE), "w") as f:
            f.write("[not json")
        assert linux.phoenix_sha256(binary, d) == hashlib.sha256(b"x").hexdigest()
        with open(os.path.join(d, linux.HASH_CACHE), "w") as f:
            f.write("[1, 2]")
        assert linux.phoenix_sha256(binary, d) == hashlib.sha256(b"x").hexdigest()


if __name__ == "__main__":
    test_reused_while_unchanged_and_redone_after_a_change()
    test_a_broken_cache_file_is_ignored()
    print("ok")
