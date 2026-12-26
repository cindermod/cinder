#!/bin/sh
# test/fetch_test.cpp: the Linux fetch worker (libcurl) against a local server. Run from runtime/:
#   sh test/fetch_test.sh
set -e
cd "$(dirname "$0")/.."
out=${TMPDIR:-/tmp}/cinder-fetch-test.$$
. test/sanitize.inc
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -pthread $SAN_FLAGS -ffunction-sections -Wl,--gc-sections \
    -I. -Ithird_party/json -Iplatform/linux/include \
    test/fetch_test.cpp platform/linux/os.cpp -o "$out" -ldl
# In libcurl's place: refuses options (test/fake_libcurl.cpp)
mkdir "$out.lib"
${CXX:-c++} -std=c++20 -O1 -g -Wall -Wextra -shared -fPIC test/fake_libcurl.cpp -o "$out.lib/libcurl.so.4" -ldl
# A server on a free port: /redirect answers 302 to /final, /final answers "final". /slow takes and gives
# everything, a bit at a time for 4 seconds; /stuck stops in the middle of its answer.
# PUT answers the length and type the request gave.
port_file=$out.port
python3 -I -c '
import http.server, os, sys, time
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, body):
        if self.path == "/redirect":
            self.send_response(302); self.send_header("Location", "/final"); self.send_header("Content-Length", "0"); self.end_headers()
        else:
            self.send_response(200); self.send_header("Content-Length", "5"); self.end_headers()
            if body: self.wfile.write(b"final")
    def do_GET(self):
        if self.path == "/slow":
            self.send_response(200); self.send_header("Content-Length", "40"); self.end_headers()
            for i in range(20): self.wfile.write(b"ab"); self.wfile.flush(); time.sleep(0.2)
        elif self.path == "/stuck":
            self.send_response(200); self.send_header("Content-Length", "40"); self.end_headers()
            self.wfile.write(b"ab"); self.wfile.flush(); time.sleep(60)
        else: self.reply(True)
    def do_POST(self):
        self.connection.setsockopt(1, 8, 65536)   # SO_RCVBUF: what is not read yet stays with the sender
        size = left = int(self.headers["Content-Length"]); step = size // 20
        while left > 0:
            left -= len(self.rfile.read(min(step, left))); time.sleep(0.2)
            if self.path == "/stuck" and left < size // 2: time.sleep(60)
        self.send_response(200); self.send_header("Content-Length", str(len(str(size)))); self.end_headers()
        self.wfile.write(str(size).encode())
    def do_HEAD(self): self.reply(False)
    def do_PUT(self):
        said = "%s %s" % (self.headers["Content-Length"], self.headers["Content-Type"])
        self.send_response(200); self.send_header("Content-Length", str(len(said))); self.end_headers(); self.wfile.write(said.encode())
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
with open(sys.argv[1] + ".new", "w") as f: f.write(str(s.server_address[1]))
os.rename(sys.argv[1] + ".new", sys.argv[1])   # never seen half written
s.serve_forever()
' "$port_file" &
server=$!
trap 'kill $server 2>/dev/null; rm -f "$out" "$port_file" "$out.lib/libcurl.so.4"; rmdir "$out.lib"' EXIT
# Until the server listens or is gone; a minute is for a busy computer.
tries=0
while [ ! -f "$port_file" ]; do
    kill -0 $server 2>/dev/null || { echo "the test server ended before it listened"; exit 1; }
    [ $((tries += 1)) -le 600 ] || { echo "the test server doesn't listen after a minute"; exit 1; }
    sleep 0.1
done
port=$(cat "$port_file")
"$out" "$port"
for refuses in nothing names "redirect limits" limits tls body hops; do
    (unset FAKE_CURL_REAL; FAKE_CURL_REFUSES=$refuses LD_LIBRARY_PATH="$out.lib" "$out" "$port")
done
# On multiarch systems the cache can list another architecture first. Ask the native
# loader which copy it can use before putting the stand-in on LD_LIBRARY_PATH.
real=$(PATH="$PATH:/usr/sbin:/sbin" ldconfig -p | awk '$1 == "libcurl.so.4" { print $NF }' | python3 -I -c '
import ctypes, sys
for line in sys.stdin:
    path = line.strip()
    try:
        ctypes.CDLL(path)
    except OSError:
        continue
    print(path)
    break
')
[ -n "$real" ] || { echo "no libcurl.so.4 found"; exit 1; }
for refuses in nothing names "redirect limits"; do
    FAKE_CURL_REAL=$real FAKE_CURL_REFUSES=$refuses LD_LIBRARY_PATH="$out.lib" "$out" "$port"
done
