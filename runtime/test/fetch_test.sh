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
# A server on a free port: /redirect answers 302 to /final, /final answers "final".
port_file=$out.port
python3 -I -c '
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, body):
        if self.path == "/redirect":
            self.send_response(302); self.send_header("Location", "/final"); self.send_header("Content-Length", "0"); self.end_headers()
        else:
            self.send_response(200); self.send_header("Content-Length", "5"); self.end_headers()
            if body: self.wfile.write(b"final")
    def do_GET(self): self.reply(True)
    def do_HEAD(self): self.reply(False)
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(sys.argv[1], "w").write(str(s.server_address[1]))
s.serve_forever()
' "$port_file" &
server=$!
trap 'kill $server 2>/dev/null; rm -f "$out" "$port_file"' EXIT
for i in 1 2 3 4 5 6 7 8 9 10; do [ -s "$port_file" ] && break; sleep 0.2; done
"$out" "$(cat "$port_file")"
