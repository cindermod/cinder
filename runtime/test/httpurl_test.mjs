// Node test: "url" HTTP handlers (plugin `httpUrl`, addHttpInterceptor("url", ...)): a request's
// new path and query before it is sent, as js/cinder.js's http() answers core/http.cpp for a
// "url:METHOD /route" key ("" = unchanged). core/http.cpp checks the URL again; this covers the JS side.
// Run: node runtime/test/httpurl_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const wants = new Map();
const want = (k, d) => wants.set(k, (wants.get(k) ?? 0) + d);
const enabled = new Set(["Rewrites", "Second"]);
const logs = [];
const C = bootCinder({
    now: () => 1000, pluginEnabled: name => enabled.has(name),
    gatewayWant: k => want(k, 1), gatewayUnwant: k => want(k, -1),
    log: (level, text) => logs.push(`${level} ${text}`),
}, { allowErrors: /^(Rewrites http url:GET \/bad|interceptor http url:GET \/(throws|chain))/ });

const M = await bundle({ ts: `
import definePlugin from "@utils/types";
export { addHttpInterceptor } from "@api/Http";
export const seen = [];
export const Rewrites = definePlugin({
    name: "Rewrites", description: "", authors: [],
    httpUrl: {
        "GET /channels/:id/messages/search"(url: string, req: any) {
            seen.push(["Rewrites", url, req]);
            const [path, q = ""] = url.split("?");
            const p = new URLSearchParams(q);
            if (!p.has("content")) return;
            p.set("content", p.get("content")!.replace(/\\s*slop:(\\d+)/, (_, n) => { p.set("slop", n); return ""; }));
            return path + "?" + p;
        },
        "GET /bad"(url: string) {
            return ({ "/bad?a": "https://evil.test/x", "/bad?b": "//evil.test/x", "/bad?c": 42, "/bad?d": "relative", "/bad?e": "/bad?q=a b",
                "/bad?f": "/x/../users/@me", "/bad?g": "/x/%2E%2e/users/@me", "/bad?h": "/bad#frag", "/bad?i": "/bad\\\\x", "/bad?j": "/" + "a".repeat(4100),
                "/bad?k": "/bad?Content=x", "/bad?l": "/bad?" + "k".repeat(65) + "=1", "/bad?m": "/bad?" + Array.from({ length: 33 }, (_, i) => "k" + i + "=1").join("&"),
                "/bad?n": "/bad?q=%zz", "/bad?o": "/bad?q=%0A", "/bad?p": "/bad?q=%FF", "/bad?q": "/bad?q=%ED%A0%80", "/bad?r": "/bad?q=" + "a".repeat(2049) } as any)[url];
        },
        "GET /same"(url: string) { return url; },
    },
});
export const Second = definePlugin({
    name: "Second", description: "", authors: [],
    httpUrl: { "GET /channels/:id/messages/search"(url: string, req: any) { seen.push(["Second", url, req]); return url + "&include_nsfw=true"; } },
});
` });
C.sync();

const url = (route, path) => C.http("url:" + route, path, "0", "");

// ---- plugin fields -----------------------------------------------------------------------------
const described = JSON.parse(C.describe());
const keys = described.find(p => p.name === "Rewrites")?.gateway ?? [];
check("describe(): httpUrl routes listed as url: keys (wanted natively while enabled)", keys.filter(k => k.startsWith("url:")).sort(),
    ["url:GET /bad", "url:GET /channels/:id/messages/search", "url:GET /same"]);

check("a new query: handlers chain, each sees the URL the one before left",
    url("GET /channels/:id/messages/search", "/channels/1/messages/search?content=hello%20slop%3A3"),
    "/channels/1/messages/search?content=hello&slop=3&include_nsfw=true");
check("handlers get (url, { method, path, route }); path is the current URL",
    M.seen.map(([who, u, r]) => [who, u, r.method, r.path, r.route]),
    [["Rewrites", "/channels/1/messages/search?content=hello%20slop%3A3", "GET", "/channels/1/messages/search?content=hello%20slop%3A3", "/channels/:id/messages/search"],
     ["Second", "/channels/1/messages/search?content=hello&slop=3", "GET", "/channels/1/messages/search?content=hello&slop=3", "/channels/:id/messages/search"]]);

enabled.delete("Second"); C.sync();
M.seen.length = 0;
check("nothing returned: unchanged (\"\")", url("GET /channels/:id/messages/search", "/channels/1/messages/search"), "");
check("the same URL returned: unchanged", url("GET /same", "/same?x=1"), "");
check("a disabled plugin's handler does not run", M.seen.map(s => s[0]), ["Rewrites"]);
check("a route nobody handles: unchanged", url("GET /other", "/other?x=1"), "");

// ---- refused values: the request keeps its URL, the plugin's mistake is logged -------------------
const refused = { a: "another host", b: "scheme-relative", c: "not a string", d: "not starting with /", e: "a space in the query", f: "..",
    g: "%2e%2e", h: "a fragment", i: "a backslash", j: "over 4 KiB", k: "an uppercase key", l: "a key over 64 bytes", m: "33 pairs",
    n: "a bad escape", o: "a control character", p: "invalid UTF-8", q: "an encoded surrogate", r: "a value over 2 KiB" };
for (const [q, why] of Object.entries(refused)) check(`refused: ${why}`, url("GET /bad", "/bad?" + q), "");
check("accepted: 32 pairs, a 2 KiB value, non-ASCII, + and %20 spaces, an empty value, a key without =",
    [
        "/x?" + Array.from({ length: 32 }, (_, i) => "k" + i + "=1").join("&"), "/x?q=" + "a".repeat(2048), "/x?q=h%C3%A9llo", "/x?q=a+b%20c", "/x?q=&flag",
    ].map(u => { const off = M.addHttpInterceptor("url", "GET /ok", () => u); const r = url("GET /ok", "/ok"); off(); return r === u; }), [true, true, true, true, true]);
check("refusals logged as errors under the plugin", logs.filter(l => l.startsWith("error Rewrites http url:GET /bad")).length, Object.keys(refused).length);

// ---- addHttpInterceptor("url", ...) ----------------------------------------------------------------
const before = wants.get("url:GET /x/:id") ?? 0;
const off = M.addHttpInterceptor("url", "GET /x/:id", u => u.replace("?a=1", "?a=2"));
check("interceptor: wanted while added", wants.get("url:GET /x/:id"), before + 1);
check("interceptor: rewrites", url("GET /x/:id", "/x/5?a=1"), "/x/5?a=2");
const offThrow = M.addHttpInterceptor("url", "GET /throws", () => { throw new Error("boom"); });
const offAfter = M.addHttpInterceptor("url", "GET /throws", u => u + "&b=1");
check("a throwing handler is skipped, the next still runs", url("GET /throws", "/throws?a=1"), "/throws?a=1&b=1");
check("the throw is logged", logs.some(l => l.startsWith("error interceptor http url:GET /throws") && l.includes("boom")), true);
off(); off(); offThrow(); offAfter();
check("interceptor removed: not wanted (an unhook run twice gives back only its own want)", [wants.get("url:GET /x/:id"), wants.get("url:GET /throws")], [before, 0]);
check("interceptor removed: unchanged", url("GET /x/:id", "/x/5?a=1"), "");

// ---- a refused URL skips only its own handler ------------------------------------------------------
const offA = M.addHttpInterceptor("url", "GET /chain", u => u + "&a=1");
const offB = M.addHttpInterceptor("url", "GET /chain", u => u + "&b=two words");
const offC = M.addHttpInterceptor("url", "GET /chain", u => u + "&c=3");
check("the handlers before and after a refused one still count", url("GET /chain", "/chain?x=0"), "/chain?x=0&a=1&c=3");
check("the refused one is reported under its owner", logs.some(l => l.startsWith("error interceptor http url:GET /chain")), true);
offA(); offB(); offC();

// ---- GET only ----------------------------------------------------------------------------------------
const offPost = M.addHttpInterceptor("url", "POST /channels/:id/messages", () => "/channels/2/messages");
check("not asked for other methods (a POST keeps its path)", url("POST /channels/:id/messages", "/channels/1/messages"), "");
offPost();

// ---- other kinds are as before ---------------------------------------------------------------------
const offReq = M.addHttpInterceptor("request", "POST /y", () => ({ b: 2 }));
check("\"request\" interceptors still replace bodies", C.http("req:POST /y", "/y", "0", JSON.stringify({ b: 1 })), JSON.stringify({ b: 2 }));
check("\"request\" interceptors are not asked for URLs", url("POST /y", "/y"), "");
offReq();

// ---- response handlers see both URLs ----------------------------------------------------------------
// core/http.cpp passes the URL that was sent as path and, when a url handler replaced it, Phoenix's
// own as the 5th argument (askedPath); otherwise askedPath is path.
const seen = [];
const offRes = M.addHttpInterceptor("response", "GET /z", (body, req) => { seen.push([req.path, req.askedPath]); });
C.http("res:GET /z", "/z?limit=100", "200", "[]", "/z?limit=50");
C.http("res:GET /z", "/z?limit=50", "200", "[]", "");
C.http("res:GET /z", "/z?limit=50", "200", "[]");
check("response: path is what was sent, askedPath what Phoenix asked for (or path)", seen,
    [["/z?limit=100", "/z?limit=50"], ["/z?limit=50", "/z?limit=50"], ["/z?limit=50", "/z?limit=50"]]);
offRes();

done();
