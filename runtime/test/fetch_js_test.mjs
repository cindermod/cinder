// Node test: cinder.js's fetch with the native side faked: redirect "manual" reaches N.fetch (and
// only that value), a 3xx comes back with its Location, a native error (macOS refuses "manual")
// rejects, and open() hands app links to N.openUrl. Run: node runtime/test/fetch_js_test.mjs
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
check("native error: rejects with it", await p.then(() => "resolved", e => e.message), "fetch https://s.team/x: redirect: manual not supported on macOS");

for (const u of ["https://x.com/a", "spotify://track/1", "steam://openurl/https://x"]) open(u);
check("open: links and app links go to N.openUrl", opened, ["https://x.com/a", "spotify://track/1", "steam://openurl/https://x"]);

done();
