"""Every https request of Cinder's Python side goes through here: the updater, the hosted patch maps,
Discord's packages. (Nothing else in launcher/ or patcher/ opens a URL: patcher/tests/test_net.py.)

On Windows the system itself decides whether a server's certificate is good (truststore). Python's own ssl
only reads the root certificates that are in the Windows store at that moment, and Windows puts most of
them there the first time one of its own checks needs them. On a new PC the root of Cinder's server, and
of GitHub's, is missing, so every request failed until some other program had been there. Windows' check
fetches it, and it also knows the roots a company adds for its proxy.

The check is never switched off. Without truststore (a checkout whose Python lacks it), and on every other
system, it is Python's own, as before.
"""
import ssl
import sys
import urllib.error
import urllib.request

UNTRUSTED = ("This PC could not make sure that the server is the real one: check its date and time, install the system "
             "updates and try again (on a company or school network, ask its administrator).")


def context():
    """A client context that checks the certificate and the server's name."""
    if sys.platform == "win32":
        try:
            import truststore
        except ImportError:     # (a frozen Cinder.exe always has it: installer/build.py)
            pass
        else:
            ctx = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)     # (checks both unless told otherwise)
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            return ctx
    return ssl.create_default_context()


def build_opener(*handlers, ctx=None):
    """urllib.request.build_opener with that check."""
    return urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx or context()), *handlers)


def urlopen(request, timeout):
    """urllib.request.urlopen with that check."""
    return build_opener().open(request, timeout=timeout)


def untrusted(error):
    """Whether an error means that the server's certificate was refused."""
    for _ in range(5):
        if isinstance(error, ssl.SSLCertVerificationError):
            return True
        reason = getattr(error, "reason", None)
        error = reason if isinstance(reason, BaseException) else error.__cause__
        if error is None:
            return False
    return False


def why(error):
    """What to tell the user about a failed request."""
    return UNTRUSTED if untrusted(error) else str(error)
