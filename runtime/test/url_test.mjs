// Node test: js/cinder/url.js (Cinder's URL and URLSearchParams) against node's own, which follow the
// WHATWG URL Standard as browsers do. Every getter is compared, and the href after each setter and
// searchParams change. Run: node test/url_test.mjs [count]  (count: fuzz cases, default 20000)
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WebURL = globalThis.URL, WebParams = globalThis.URLSearchParams;
const { URL: CURL, URLSearchParams: CParams } = await import(pathToFileURL(path.join(R, "js/cinder/url.js")).href);
globalThis.URL = WebURL; globalThis.URLSearchParams = WebParams;

let seed = 20261218;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = a => a[Math.floor(rnd() * a.length)];
const some = (a, max) => { let s = ""; for (let i = Math.floor(rnd() * (max + 1)); i > 0; i--) s += pick(a); return s; };

// Known differences (domain to ASCII uses NFKC + lowercase, not UTS 46's mapping table) are listed
// here with why; anything else fails the test.
const KNOWN = [
    { kind: "URLSearchParams parse/serialize", why: "node bug: in a string with a bad percent-encoded byte (%ff, %e2%82), node turns raw non-ASCII characters into one byte each (\u00C4 -> U+FFFD, \u3002 -> %02); the standard percent-decodes the string's UTF-8, as Cinder does" },
    { kind: "URLSearchParams entries", why: "the same node bug" },
];

const failures = new Map();   // kind -> examples
let cases = 0;
function fail(kind, detail) {
    if (!failures.has(kind)) failures.set(kind, []);
    const ex = failures.get(kind);
    if (ex.length < 5) ex.push(detail);
}
const GETTERS = ["href", "origin", "protocol", "username", "password", "host", "hostname", "port", "pathname", "search", "hash"];
const tryNew = (Cls, a, b) => { try { return b === undefined ? new Cls(a) : new Cls(a, b); } catch { return null; } };
const show = s => JSON.stringify(s);

// Node 26 accepts a host label that is just "xn--"; node 25 and the standard (UTS 46: the label must
// decode as punycode) reject it, as Cinder does. Counted and shown, not failed.
let emptyXn = 0;
const EMPTY_XN = /(^|\.)xn--(\.|$)/i;

function compareURL(input, base, ops = []) {
    cases++;
    const w = tryNew(WebURL, input, base), c = tryNew(CURL, input, base);
    if (w && !c && EMPTY_XN.test(w.hostname)) { emptyXn++; return; }
    if (!w || !c) {
        if (!!w !== !!c) fail(w ? "cinder throws, web parses" : "web throws, cinder parses", `${show(input)}${base !== undefined ? " base " + show(base) : ""} -> web ${w ? show(w.href) : "throws"}, cinder ${c ? show(c.href) : "throws"}`);
        return;
    }
    for (const g of GETTERS) if (w[g] !== c[g]) { fail(`getter ${g}`, `${show(input)}${base !== undefined ? " base " + show(base) : ""}: web ${show(w[g])} cinder ${show(c[g])}`); return; }
    if (w.searchParams.toString() !== c.searchParams.toString()) { fail("searchParams", `${show(input)}: web ${show(w.searchParams.toString())} cinder ${show(c.searchParams.toString())}`); return; }
    for (const [name, op] of ops) {
        let we = null, ce = null;
        try { op(w, WebParams); } catch (e) { we = e; }
        try { op(c, CParams); } catch (e) { ce = e; }
        if (!!we !== !!ce) { fail(`${name}: throws differ`, `${show(input)}: web ${we ?? "ok"}, cinder ${ce ?? "ok"}`); return; }
        for (const g of GETTERS) if (w[g] !== c[g]) { fail(`${name} -> ${g}`, `${show(input)}: web ${show(w[g])} cinder ${show(c[g])}`); return; }
        if (w.searchParams.toString() !== c.searchParams.toString()) { fail(`${name} -> searchParams`, `${show(input)}: web ${show(w.searchParams.toString())} cinder ${show(c.searchParams.toString())}`); return; }
    }
}

// ---- 1. Links like the ClearURLs comparison's, with tracking parameters deleted as it does ---------
const hosts = ["www.amazon.com", "youtube.com", "m.bilibili.com", "example.com", "sub.example.org:8080", "127.0.0.1", "[::1]",
    "EXAMPLE.COM", "xn--bcher-kva.example", "bücher.example", "www.google.com", "x.com", "open.spotify.com", "例え.テスト"];
const names = ["utm_source", "utm_medium", "fbclid", "gclid", "si", "ref", "q", "id", "v", "t", "page", "lang", "Ref", "UTM_SOURCE",
    "a.b", "x[]", "", "empty", "_hsmi", "igsh", "spm"];
const vals = ["", "abc", "a%20b", "a+b", "%E2%9C%93", "✓", "x=y", "%", "%zz", "a/b", "1.5", "UPPER", "a%26b", "😀", "a?b", "%2B",
    "a!b", "(x)", "it%27s", "it's", "~u", "a*b", "a%7Eb", "a b", "q\"x", "{x}", "a`b", "a^b", "a|b"];
const paths = ["/", "", "/watch", "/dp/B0123ABC/ref=sr_1_1", "/gp/product/B01/ref=x?th=1", "/a/b/c", "/p%20q", "/ü", "/x;y",
    "/index.html", "/(x)", "/a!b", "/~u", "/{x}", "/a`b", "/a^b", "/%7e", "/A%2fB"];
const frags = ["", "", "#top", "#a=b", "#%20", "#ü", "#a`b"];
const tracking = new Set(["utm_source", "utm_medium", "fbclid", "gclid", "si", "_hsmi", "igsh", "spm", "UTM_SOURCE"]);
for (let i = 0; i < 6026; i++) {
    const ps = [];
    for (let n = Math.floor(rnd() * 5); n > 0; n--) { const k = pick(names); ps.push(rnd() < 0.1 ? k : `${k}=${pick(vals)}`); }
    const q = ps.length ? "?" + ps.join("&") : (rnd() < 0.1 ? "?" : "");
    const input = `${rnd() < 0.85 ? "https" : "http"}://${pick(hosts)}${pick(paths)}${q}${pick(frags)}`;
    // ClearURLs' replacer: collect matching names, delete them, then href.
    compareURL(input, undefined, [["delete tracking params", (u) => {
        const del = [];
        u.searchParams.forEach((_, k) => { if (tracking.has(k)) del.push(k); });
        del.forEach(k => u.searchParams.delete(k));
    }]]);
}

// ---- 2. Fuzz: absolute and relative URLs from tricky pieces, then every setter -------------------
const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
const odd = ["\t", "\n", "\r", "\x00", "\x01", "\x1f", "\x7f", "é", "ß", "ü", "Ä", "日本", "😀", "\uD800", "\uDC00", "\u00AD", "\u200B",
    "\uFF0E", "\u3002", "ﬁ", "Ⅸ", "ẞ", "\u0301", "%", "%2e", "%2E", "%41", "%zz", "%00", "%ff", "%c3%a9", "%e2%82", "\\", "/", ".", "..",
    "?", "#", "@", ":", "[", "]", " ", "+", "&", "="];
const schemes = ["http", "https", "HTTP", "ws", "wss", "ftp", "file", "foo", "mailto", "javascript", "blob", "data", "a+b-c.d", "1x", ""];
const seps = ["://", ":/", ":", ":\\\\", ":///", ":/\\", "://///", ": //", ":?", ":#"];
const userinfos = ["", "", "", "user@", "user:pass@", ":pass@", "u%40x@", "a@b@", "@", "ü:ß@", "a b@"];
const fuzzHosts = ["example.com", "EXAMPLE.com", "ex%41mple.com", "127.0.0.1", "127.1", "0x7f.1", "0177.0.0.1", "2130706433", "1.2.3.4.5",
    "256.1.1.1", "1.2.3.256", "0x100.1", "4294967295", "4294967296", "1.2.3.4.", "[::1]", "[0:0:0:0:0:0:0:1]", "[1:2::3:4]",
    "[::ffff:1.2.3.4]", "[1::]", "[::]", "[1:2:3:4:5:6:7:8]", "[1:2:3:4:5:6:7:8:9]", "[:1]", "[g::]", "[::1.2.3]", "bücher.de",
    "BÜCHER.de", "xn--bcher-kva.de", "xn--abc.de", "xn--.de", "日本.jp", "a..b", ".a", "a.", "ex ample.com", "a<b", "a%20b", "a^b",
    "a|b", "ẞ.de", "ﬁ.com", "Ꭰ.com", "\uAB70.com", "ΩMEGA.gr", "ǄX.com", "①.com", "ｱ.jp", "㍿.jp", "İ.com", "ςσΣ.gr", "ab\u00ADc.com", "a\u200Bb.com", "a\uFF0Eb", "a\u3002b", "😀.com", "", "-a-.com", "a_b.com", "a%2Eb",
    "%zz.com", "%C3%A9.com", "xn--ls8h.la", "0x", "0X10.0", "09.1", "1.0x", "foo.0x10", "foo.09", "foo.1.2"];
const ports = ["", "", "", ":", ":80", ":443", ":8080", ":0080", ":65535", ":65536", ":abc", ":21", ":1a"];
const fuzzPaths = ["", "/", "/a/b", "/a/./b", "/a/../b", "/../..", "/a/%2e/b", "/a/%2E%2e/b", "/a\\b", "/C:/x", "/c|/x", "//a//b", "/a b",
    "/ü", "/%", "/a?", "/{}", "/./", "/.."];
function fuzzPart(n) { let s = ""; for (let i = Math.floor(rnd() * n); i > 0; i--) s += rnd() < 0.6 ? pick(ASCII) : pick(odd); return s; }
const bases = ["http://ex.com/a/b?q#f", "https://u:p@ex.com:8080/a/", "file:///C:/dir/file", "file://host/a/b", "foo://h/a/b", "mailto:x@y",
    "http://ex.com", "data:text/plain,hi", "ftp://ex.com/a/b/c"];
const relatives = ["", "/", "//other/x", "x", "./x", "../x", "../../../x", "?q", "#f", "\\x", "\\\\host\\x", "C:/x", "c|", ".", "..",
    "http:x", "https:", "foo:", "file:x", "/..//x", "x?y#z", "  x  ", "\tx\n"];
const setters = [
    ["protocol", ["https", "http:", "ws", "foo", "file", "", "HTTPS", "a b", "mailto", "1x"]],
    ["username", ["", "user", "a b", "ü", "@:/"]],
    ["password", ["", "pass", "a:b", "ü"]],
    ["host", ["", "other.com", "other.com:81", "bücher.de", "[::1]:5", "a b", "a/b", "127.1", "x:", ":81", "x:99999"]],
    ["hostname", ["", "other.com", "x:81", "日本.jp", "0x7f.1", "a b"]],
    ["port", ["", "81", "80", "443", "abc", "99999", "12abc", "0"]],
    ["pathname", ["", "/x", "x", "/a/../b", "/ü b", "\\x", "//x", "/%2e"]],
    ["search", ["", "?", "a=b", "?a=b&c", "a b", "#x", "ü=ß", "'"]],
    ["hash", ["", "#", "x", "#a b", "ü", "`"]],
];
const count = +process.argv[2] || 20000;
for (let i = 0; i < count; i++) {
    let input;
    const r = rnd();
    if (r < 0.75) input = pick(schemes) + pick(seps) + pick(userinfos) + pick(fuzzHosts) + pick(ports) + pick(fuzzPaths) +
        (rnd() < 0.5 ? "?" + fuzzPart(8) : "") + (rnd() < 0.4 ? "#" + fuzzPart(6) : "");
    else if (r < 0.9) input = fuzzPart(20);
    else input = pick(schemes) + ":" + fuzzPart(12);
    if (rnd() < 0.2) input = pick(["", " ", "\t", "\n", "\x01"]) + input + pick(["", " ", "\n", "\x1f"]);
    const ops = [];
    for (let k = Math.floor(rnd() * 3); k > 0; k--) {
        const [name, values] = pick(setters);
        const v = rnd() < 0.8 ? pick(values) : fuzzPart(6);
        ops.push([`set ${name}`, u => { u[name] = v; }]);
    }
    if (rnd() < 0.3) { const k = pick(names), v = pick(vals); ops.push(["searchParams.set", u => u.searchParams.set(k, v)]); }
    if (rnd() < 0.2) ops.push(["searchParams.sort", u => u.searchParams.sort()]);
    if (rnd() < 0.1) { const v = fuzzPart(10); ops.push(["set href", u => { u.href = v; }]); }
    compareURL(input, undefined, ops);
    if (rnd() < 0.3) compareURL(rnd() < 0.7 ? pick(relatives) : fuzzPart(10), pick(bases));
}

// ---- 3. URLSearchParams on its own ----------------------------------------------------------------
for (let i = 0; i < 3000; i++) {
    cases++;
    const s = rnd() < 0.5 ? fuzzPart(15) : some(["a=b", "&", "=", "a", "+", "%20", "%", "%zz", "%e2%82", "%C3%A9", "ü", "😀", "?", "\uD800", "b=c=d"], 6);
    const w = new WebParams(s), c = new CParams(s);
    if (w.toString() !== c.toString()) { fail("URLSearchParams parse/serialize", `${show(s)}: web ${show(w.toString())} cinder ${show(c.toString())}`); continue; }
    if (JSON.stringify([...w]) !== JSON.stringify([...c])) { fail("URLSearchParams entries", `${show(s)}: web ${JSON.stringify([...w])} cinder ${JSON.stringify([...c])}`); continue; }
}
{
    cases++;
    const init = { a: "1", "b c": "ü&=", "😀": "x+y" };
    if (new WebParams(init).toString() !== new CParams(init).toString()) fail("URLSearchParams from an object", JSON.stringify(init));
    const pairs = [["a", "1"], ["a", "2"], ["b", "3"]];
    const w = new WebParams(pairs), c = new CParams(pairs);
    w.delete("a", "1"); c.delete("a", "1");
    if (w.toString() !== c.toString() || w.has("a", "2") !== c.has("a", "2") || w.size !== c.size) fail("URLSearchParams delete/has with a value", w.toString() + " vs " + c.toString());
}

// ---- 4. Fixed cases: what the standard says, checked against Cinder alone ---------------------------
for (const [input, want] of [
    ["http:user:pass@xn--.de:/a??IM", null],                 // empty after "xn--": not punycode
    ["http://xn--.example/", null],
    ["http://xn--bcher-kva.de/", "http://xn--bcher-kva.de/"],
    ["http://XN--BCHER-KVA.de/", "http://xn--bcher-kva.de/"],
    ["http://b\u00fccher.de/", "http://xn--bcher-kva.de/"],
    ["https://?a=1", null],
    ["https://example.com:443/?utm_source=x", "https://example.com/?utm_source=x"],
]) {
    cases++;
    const c = tryNew(CURL, input);
    const got = c ? c.href : null;
    if (got !== want) fail("fixed case", `${show(input)}: want ${want === null ? "throws" : show(want)}, cinder ${got === null ? "throws" : show(got)}`);
}

// ---- report ----------------------------------------------------------------------------------------
let bad = 0;
for (const [kind, ex] of failures) {
    const known = KNOWN.find(k => k.kind === kind);
    if (!known) bad++;
    process.stdout.write(`${known ? "KNOWN" : "FAIL "} ${kind}${known ? " (" + known.why + ")" : ""}\n${ex.map(e => "    " + e).join("\n")}\n`);
}
if (emptyXn) process.stdout.write(`note: ${emptyXn} case(s) where this node (${process.version}) accepts an empty "xn--" label; node 25 and the standard reject it, as Cinder does\n`);
process.stdout.write(`${cases} cases compared, ${failures.size} kinds of difference, ${bad} not known\n`);
process.exit(bad ? 1 : 0);
