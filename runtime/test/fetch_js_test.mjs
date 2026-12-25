// Node test: cinder.js's fetch with the native side faked: redirect "manual" reaches N.fetch (and
// only that value), a 3xx comes back with its Location, a native error (macOS refuses "manual")
// rejects, a header with CR, LF or NUL is refused, and open() hands app links to N.openUrl.
// Run: node runtime/test/fetch_js_test.mjs
import { bootCinder, check, done } from "./harness.mjs";

const calls = [], opened = [];
bootCinder({
    now: () => 1000, 
    fetch: (...a) => { calls.push(a); return true; },
    openUrl: url => { opened.push(url); return true; },
});

const answer = (status, error, headers, body) => globalThis.__cinderFetchDone(calls.at(-1)[0], String(status), error, headers, body);

let p = fetch("https://a.example/");
check("default: follow", calls.at(-1).slice(1, 3).concat(calls.at(-1)[5]), ["GET", "https://a.example/", "follow"]);
answer(200, "", "HTTP/1.1 200 OK\r\n", "ok");
check("default: body", await (await p).text(), "ok");

p = fetch("https://spotify.link/abc", { method: "HEAD", redirect: "manual" });
check("manual: passed on", calls.at(-1).slice(1, 3).concat(calls.at(-1)[5]), ["HEAD", "https://spotify.link/abc", "manual"]);
answer(307, "", "HTTP/1.1 307 Temporary Redirect\r\nLocation: https://open.spotify.com/track/1\r\n", "");
const r = await p;
check("manual: the 3xx and its Location", [r.status, r.headers.get("location")], [307, "https://open.spotify.com/track/1"]);

fetch("https://a.example/", { redirect: "error" });
check("other values: follow", calls.at(-1)[5], "follow");

p = fetch("https://s.team/x", { method: "HEAD", redirect: "manual" });
answer(0, "redirect: manual not supported on macOS", "", "");
check("native error: rejects with it", await p.then(() => "resolved", e => e.message), "fetch https://s.team: redirect: manual not supported on macOS");
for (const [error, said] of [["timed out", "timed out"], ["libcurl not available", "libcurl not available"], ["response too large", "response too large"],
    ["request failed (Could not resolve host: s.team/SECRET)", "failed"], ["timed out: https://s.team/SECRET", "failed"]]) {
    const q = fetch("https://s.team/SECRET");
    answer(0, error, "", "");
    check(`native error "${error}": said as "${said}"`, await q.then(() => "resolved", e => e.message), `fetch https://s.team: ${said}`);
}

// CR, LF or NUL in a header name or value: rejected before N.fetch (core/js.cpp refuses it too)
const before = calls.length;
const bad = h => fetch("https://a.example/", { headers: h }).then(() => "resolved", e => e instanceof TypeError ? "TypeError" : String(e));
check("header value with CR LF: rejected", await bad({ Cookie: "a=1\r\nX-Injected: 1" }), "TypeError");
check("header value with LF: rejected", await bad({ Cookie: "a=1\nX-Injected: 1" }), "TypeError");
check("header value with NUL: rejected", await bad({ Cookie: "a\0b" }), "TypeError");
check("header name with CR LF: rejected", await bad({ "X-A\r\nX-B": "1" }), "TypeError");
check("header name with a space: rejected", await bad({ "X A": "1" }), "TypeError");
check("none of them reached N.fetch", calls.length, before);
p = fetch("https://a.example/", { headers: { Authorization: "DeepL-Auth-Key k", "X-Empty": "" } });
check("plain headers still pass", JSON.parse(calls.at(-1)[3]), { authorization: "DeepL-Auth-Key k", "x-empty": "" });
answer(200, "", "HTTP/1.1 200 OK\r\n", "ok");
await p;

for (const u of ["https://x.com/a", "spotify://track/1", "steam://openurl/https://x"]) open(u);
check("open: links and app links go to N.openUrl", opened, ["https://x.com/a", "spotify://track/1", "steam://openurl/https://x"]);

done();
