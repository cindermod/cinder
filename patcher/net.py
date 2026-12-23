"""Every request of Cinder's Python side goes through here: the updater and the hosted patch maps. (Nothing
else in launcher/ or patcher/ opens a URL: patcher/tests/test_net.py.) Addresses are https, also after a
redirect. Only this computer itself (LOCAL) may be asked over http, for tests.

On Windows and Mac the system itself decides whether a server's certificate is good (truststore). Python's own ssl
only reads the root certificates that are in the Windows store at that moment, and Windows puts most of
them there the first time one of its own checks needs them. On a new PC the root of Cinder's server, and
of GitHub's, is missing, so every request failed until some other program had been there. Windows' check
fetches it, and it also knows the roots a company adds for its proxy. On a Mac the same goes for another
reason: Cinder.app brings its own Python, whose list of roots is where it was built, not on the user's Mac.

The check is never switched off. Without truststore (a checkout whose Python lacks it), and on every other
system, it is Python's own, as before.
"""
import logging
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request

LOCAL = ("127.0.0.1", "localhost")
_said = set()       # what the log has already

UNTRUSTED = ("This PC could not make sure that the server is the real one: check its date and time, install the system "
             "updates and try again (on a company or school network, ask its administrator).")


def context():
    """A client context that checks the certificate and the server's name, over TLS 1.2 or newer."""
    ctx = _system_context() if sys.platform in ("win32", "darwin") else None
    if ctx is None:
        ctx = ssl.create_default_context()
    if ctx.minimum_version < ssl.TLSVersion.TLSv1_2:      # (MINIMUM_SUPPORTED, "whatever OpenSSL allows", is -2)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    # as urllib sets up a context of its own
    ctx.set_alpn_protocols(["http/1.1"])
    ctx.post_handshake_auth = True
    return ctx


def _system_context():
    """truststore's context, or None where it can't be loaded."""
    try:
        import truststore       # (a frozen Cinder always has it: installer/build.py, installer/mac/build.sh)
        return truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)     # (checks both unless told otherwise)
    except Exception as e:      # noqa: BLE001  (whatever it is: Python's own check takes over)
        why = f"{type(e).__name__}: {e}"
        if why not in _said:
            _said.add(why)
            logging.getLogger("cinder").warning(
                "https: the system can't check certificates for Cinder (%s). Python does it, and may refuse good "
                "servers", why)
        return None


def is_https(url):
    p = urllib.parse.urlsplit(url)
    return p.scheme == "https" and bool(p.hostname)


class HttpsOnly(urllib.request.HTTPRedirectHandler):
    """Refuses every address that isn't https, asked for or redirected to. http stays possible to this
    computer itself, and from there only to itself."""

    def default_open(self, req):        # (called before a request of any kind, also one after a redirect)
        if not (is_https(req.full_url) or self.local(req.full_url)):
            raise urllib.error.URLError(f"refusing {req.full_url} (not https)")

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not (is_https(newurl) or self.local(newurl) and self.local(req.full_url)):
            raise urllib.error.URLError(f"redirected to {newurl} (not https)")
        return super().redirect_request(req, fp, code, msg, headers, newurl)

    @staticmethod
    def local(url):
        p = urllib.parse.urlsplit(url)
        return p.scheme == "http" and p.hostname in LOCAL


def build_opener(redirects=None, ctx=None):
    """An opener with these checks. redirects: an HttpsOnly of the caller's."""
    return urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx or context()), redirects or HttpsOnly())


def urlopen(request, timeout):
    """urllib.request.urlopen with these checks."""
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
