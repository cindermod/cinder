// URL and URLSearchParams (QuickJS has neither), following the WHATWG URL Standard
// (https://url.spec.whatwg.org): the basic URL parser's state machine with state overrides (the
// setters), the host parser (IPv4, IPv6, opaque hosts, domain to ASCII with punycode), the
// percent-encode sets and application/x-www-form-urlencoded. Common links take a fast path that
// gives the same result. Checked against node's URL by test/url_test.mjs.
// Domain to ASCII stands in NFKC + lowercase (Cherokee kept uppercase, as case folding does) for
// UTS 46's mapping table and skips its bidi and joiner checks, so a few rare hosts can come out
// differently than in a browser.

// ---- code points, UTF-8 and percent-encoding ----------------------------------------------------
const HEX = "0123456789ABCDEF";
// A string as the USVString the standard works on: lone surrogates become U+FFFD.
const usv = s => typeof s.toWellFormed === "function" ? s.toWellFormed()
    : s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

function utf8Bytes(cp, out) {
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xC0 | cp >> 6, 0x80 | cp & 63);
    else if (cp < 0x10000) out.push(0xE0 | cp >> 12, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
    else out.push(0xF0 | cp >> 18, 0x80 | cp >> 12 & 63, 0x80 | cp >> 6 & 63, 0x80 | cp & 63);
    return out;
}
const pct = b => "%" + HEX[b >> 4] + HEX[b & 15];

// The percent-encode sets, as tests on a code point.
const C0 = c => c < 0x20 || c > 0x7E;
const FRAGMENT = c => C0(c) || c === 0x20 || c === 0x22 || c === 0x3C || c === 0x3E || c === 0x60;
const QUERY = c => C0(c) || c === 0x20 || c === 0x22 || c === 0x23 || c === 0x3C || c === 0x3E;
const SPECIAL_QUERY = c => QUERY(c) || c === 0x27;
const PATH = c => QUERY(c) || c === 0x3F || c === 0x5E || c === 0x60 || c === 0x7B || c === 0x7D;
const USERINFO = c => PATH(c) || c === 0x2F || c === 0x3A || c === 0x3B || c === 0x3D || c === 0x40 ||
    (c >= 0x5B && c <= 0x5D) || c === 0x7C;

function encodeCp(ch, set) {
    const c = ch.codePointAt(0);
    if (c < 0x7F && c >= 0x20 && !set(c)) return ch;
    if (!set(c)) return ch;
    let s = "";
    for (const b of utf8Bytes(c, [])) s += pct(b);
    return s;
}
// For each set, a test for "something in here needs encoding" (anything outside printable ASCII, or
// one of the set's ASCII characters).
const NEEDS = new Map([
    [FRAGMENT, /[^\x21-\x7e]|["<>`]/], [QUERY, /[^\x21-\x7e]|["#<>]/], [SPECIAL_QUERY, /[^\x21-\x7e]|["#<>']/],
    [PATH, /[^\x21-\x7e]|["#<>?`{}^]/],
]);
function encodeStr(str, set) {
    const needs = NEEDS.get(set);
    if (needs && !needs.test(str)) return str;
    let s = "";
    for (const ch of str) s += encodeCp(ch, set);
    return s;
}

// Percent-decoding a string's UTF-8 bytes, then UTF-8 decoding them (U+FFFD for bad sequences).
const isHex = b => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66);
const hexVal = b => b <= 0x39 ? b - 0x30 : (b | 0x20) - 0x57;
function percentDecodeBytes(str) {
    const bytes = [];
    for (const ch of str) utf8Bytes(ch.codePointAt(0), bytes);
    if (!str.includes("%")) return bytes;
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b === 0x25 && i + 2 < bytes.length && isHex(bytes[i + 1]) && isHex(bytes[i + 2])) {
            out.push(hexVal(bytes[i + 1]) * 16 + hexVal(bytes[i + 2]));
            i += 2;
        } else out.push(b);
    }
    return out;
}
// The Encoding Standard's UTF-8 decoder (without BOM handling).
function utf8Decode(bytes) {
    let s = "", cp = 0, need = 0, seen = 0, lo = 0x80, hi = 0xBF;
    for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (need === 0) {
            if (b <= 0x7F) { s += String.fromCharCode(b); continue; }
            if (b >= 0xC2 && b <= 0xDF) { need = 1; cp = b & 0x1F; }
            else if (b >= 0xE0 && b <= 0xEF) { if (b === 0xE0) lo = 0xA0; if (b === 0xED) hi = 0x9F; need = 2; cp = b & 0xF; }
            else if (b >= 0xF0 && b <= 0xF4) { if (b === 0xF0) lo = 0x90; if (b === 0xF4) hi = 0x8F; need = 3; cp = b & 7; }
            else s += "\uFFFD";
            continue;
        }
        if (b < lo || b > hi) {
            cp = need = seen = 0; lo = 0x80; hi = 0xBF;
            s += "\uFFFD";
            i--;   // the byte is looked at again
            continue;
        }
        lo = 0x80; hi = 0xBF;
        cp = cp << 6 | b & 0x3F;
        if (++seen === need) { s += String.fromCodePoint(cp); cp = need = seen = 0; }
    }
    if (need) s += "\uFFFD";
    return s;
}

// ---- hosts ----------------------------------------------------------------------------------------
const FORBIDDEN_HOST = c => c === 0 || c === 9 || c === 0xA || c === 0xD || c === 0x20 || c === 0x23 || c === 0x2F ||
    c === 0x3A || c === 0x3C || c === 0x3E || c === 0x3F || c === 0x40 || c === 0x5B || c === 0x5C || c === 0x5D ||
    c === 0x5E || c === 0x7C;
const FORBIDDEN_DOMAIN_RE = /[\x00-\x20#%\/:<>?@[\\\]^|\x7f]/;

// RFC 3492 punycode.
const BASE = 36, TMIN = 1, TMAX = 26, SKEW = 38, DAMP = 700;
function adapt(delta, n, first) {
    delta = first ? Math.floor(delta / DAMP) : delta >> 1;
    delta += Math.floor(delta / n);
    let k = 0;
    for (; delta > ((BASE - TMIN) * TMAX) >> 1; k += BASE) delta = Math.floor(delta / (BASE - TMIN));
    return k + Math.floor((BASE - TMIN + 1) * delta / (delta + SKEW));
}
const digit = d => String.fromCharCode(d + 22 + 75 * (d < 26));
function punyEncode(label) {
    const cps = Array.from(label, ch => ch.codePointAt(0));
    let out = "";
    for (const c of cps) if (c < 0x80) out += String.fromCharCode(c);
    const b = out.length;
    let h = b, n = 128, delta = 0, bias = 72;
    if (b) out += "-";
    while (h < cps.length) {
        let m = Infinity;
        for (const c of cps) if (c >= n && c < m) m = c;
        delta += (m - n) * (h + 1);
        n = m;
        for (const c of cps) {
            if (c < n) delta++;
            if (c !== n) continue;
            let q = delta;
            for (let k = BASE; ; k += BASE) {
                const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
                if (q < t) break;
                out += digit(t + (q - t) % (BASE - t));
                q = Math.floor((q - t) / (BASE - t));
            }
            out += digit(q);
            bias = adapt(delta, h + 1, h === b);
            delta = 0;
            h++;
        }
        delta++; n++;
    }
    return out;
}
function punyDecode(input) {   // null if not valid punycode
    const out = [];
    let i = 0, n = 128, bias = 72;
    const basic = input.lastIndexOf("-");
    for (let j = 0; j < Math.max(basic, 0); j++) {
        if (input.charCodeAt(j) >= 0x80) return null;
        out.push(input.charCodeAt(j));
    }
    for (let idx = basic > 0 ? basic + 1 : 0; idx < input.length;) {
        const old = i;
        for (let w = 1, k = BASE; ; k += BASE) {
            if (idx >= input.length) return null;
            const c = input.charCodeAt(idx++);
            const d = c - 48 < 10 ? c - 22 : c - 65 < 26 ? c - 65 : c - 97 < 26 ? c - 97 : BASE;
            if (d < 0 || d >= BASE) return null;
            i += d * w;
            const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
            if (d < t) break;
            w *= BASE - t;
            if (i > 0x7FFFFFFF || w > 0x7FFFFFFF) return null;
        }
        bias = adapt(i - old, out.length + 1, old === 0);
        n += Math.floor(i / (out.length + 1));
        i %= out.length + 1;
        if (n > 0x10FFFF || (n >= 0xD800 && n <= 0xDFFF)) return null;
        out.splice(i++, 0, n);
    }
    return String.fromCodePoint(...out);
}

// UTS 46 ToASCII (non-transitional, CheckHyphens off, no STD3 rules), with NFKC + lowercase standing
// in for the mapping table. Returns null on failure.
const IGNORED = c => c === 0xAD || c === 0x34F || (c >= 0x180B && c <= 0x180D) || c === 0x200B || c === 0x2060 ||
    (c >= 0xFE00 && c <= 0xFE0F) || c === 0xFEFF;
const DEVIATION = c => c === 0xDF || c === 0x3C2 || c === 0x200C || c === 0x200D;
function uts46ToASCII(domain) {
    let mapped = "";
    for (const ch of domain) {
        const c = ch.codePointAt(0);
        if (c < 0x80) { mapped += c >= 0x41 && c <= 0x5A ? String.fromCharCode(c | 0x20) : ch; continue; }
        if (IGNORED(c)) continue;
        if (DEVIATION(c)) { mapped += ch; continue; }
        // UTS 46 maps by case folding, which takes Cherokee to its uppercase letters.
        if ((c >= 0x13A0 && c <= 0x13F5)) { mapped += ch; continue; }
        if (c >= 0xAB70 && c <= 0xABBF) { mapped += String.fromCodePoint(c - 0xAB70 + 0x13A0); continue; }
        if (c >= 0x13F8 && c <= 0x13FD) { mapped += String.fromCodePoint(c - 8); continue; }
        mapped += ch.normalize("NFKC").toLowerCase();
    }
    mapped = mapped.normalize("NFC").replace(/[\u3002\uFF0E\uFF61]/g, ".");
    if (mapped.includes("\uFFFD")) return null;   // disallowed (a bad percent-encoded byte or a lone surrogate)
    const labels = mapped.split(".");
    for (let i = 0; i < labels.length; i++) {
        const label = labels[i];
        if (/^xn--/i.test(label)) {
            // An "xn--" label must be punycode that decodes and encodes back to itself.
            const rest = label.slice(4).toLowerCase(), dec = rest === "" ? null : punyDecode(rest);
            if (dec === null || punyEncode(dec) !== rest) return null;
            labels[i] = "xn--" + rest;
        }
        else if (/[^\x00-\x7f]/.test(label)) {
            if (/^\p{M}/u.test(label)) return null;
            labels[i] = "xn--" + punyEncode(label);
        }
    }
    return labels.join(".");
}

function domainToASCII(domain) {
    let result;
    // ASCII with no "xn--" label: just lowercased ("xn--" inside a label goes the long way, same result).
    if (!/[\u0080-\uFFFF]|xn--/i.test(domain)) result = domain.toLowerCase();
    else result = uts46ToASCII(domain);
    if (result === null || result === "" || FORBIDDEN_DOMAIN_RE.test(result)) return null;
    return result;
}

// IPv4: the number parser and the parser; a host that "ends in a number" must be an IPv4 address.
function ipv4Number(s) {   // NaN on failure
    if (s === "") return NaN;
    let r = 10;
    if (s.length >= 2 && s[0] === "0" && (s[1] === "x" || s[1] === "X")) { s = s.slice(2); r = 16; }
    else if (s.length >= 2 && s[0] === "0") { s = s.slice(1); r = 8; }
    if (s === "") return 0;
    if (!(r === 10 ? /^[0-9]+$/ : r === 16 ? /^[0-9a-fA-F]+$/ : /^[0-7]+$/).test(s)) return NaN;
    return parseInt(s, r);
}
function endsInNumber(host) {
    let e = host.length - 1;
    if (host[e] === ".") e--;
    const end = host.charCodeAt(e) | 0x20;   // a number ends in a digit or a hex digit (or "x" in "0x")
    if (!((end >= 0x30 && end <= 0x39) || (end >= 0x61 && end <= 0x66) || end === 0x78)) return false;
    const parts = host.split(".");
    if (parts[parts.length - 1] === "") { if (parts.length === 1) return false; parts.pop(); }
    const last = parts[parts.length - 1];
    if (last !== "" && /^[0-9]+$/.test(last)) return true;
    return !Number.isNaN(ipv4Number(last));
}
function parseIPv4(host) {   // the serialized address, or null
    const parts = host.split(".");
    if (parts[parts.length - 1] === "" && parts.length > 1) parts.pop();
    if (parts.length > 4) return null;
    const nums = [];
    for (const p of parts) { const n = ipv4Number(p); if (Number.isNaN(n)) return null; nums.push(n); }
    for (let i = 0; i < nums.length - 1; i++) if (nums[i] > 255) return null;
    if (nums[nums.length - 1] >= 256 ** (5 - nums.length)) return null;
    let ip = nums[nums.length - 1];
    for (let i = 0; i < nums.length - 1; i++) ip += nums[i] * 256 ** (3 - i);
    return [ip >>> 24, ip >>> 16 & 255, ip >>> 8 & 255, ip & 255].join(".");
}

function parseIPv6(input) {   // the serialized address (without brackets), or null
    const addr = [0, 0, 0, 0, 0, 0, 0, 0];
    let piece = 0, compress = null, p = 0;
    const c = () => input.charCodeAt(p);
    const hexd = ch => (ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66);
    if (c() === 0x3A) {
        if (input.charCodeAt(1) !== 0x3A) return null;
        p += 2; compress = ++piece;
    }
    while (p < input.length) {
        if (piece === 8) return null;
        if (c() === 0x3A) {
            if (compress !== null) return null;
            p++; compress = ++piece;
            continue;
        }
        let value = 0, length = 0;
        while (length < 4 && p < input.length && hexd(c())) { value = value * 16 + hexVal(c()); p++; length++; }
        if (c() === 0x2E) {
            if (length === 0) return null;
            p -= length;
            if (piece > 6) return null;
            let seen = 0;
            while (p < input.length) {
                let v4 = null;
                if (seen > 0) { if (c() === 0x2E && seen < 4) p++; else return null; }
                if (!(c() >= 0x30 && c() <= 0x39)) return null;
                while (c() >= 0x30 && c() <= 0x39) {
                    const n = c() - 0x30;
                    if (v4 === null) v4 = n; else if (v4 === 0) return null; else v4 = v4 * 10 + n;
                    if (v4 > 255) return null;
                    p++;
                }
                addr[piece] = addr[piece] * 0x100 + v4;
                seen++;
                if (seen === 2 || seen === 4) piece++;
            }
            if (seen !== 4) return null;
            break;
        } else if (c() === 0x3A) {
            p++;
            if (p >= input.length) return null;
        } else if (p < input.length) return null;
        addr[piece++] = value;
    }
    if (compress !== null) {
        let swaps = piece - compress;
        piece = 7;
        while (piece !== 0 && swaps > 0) {
            const t = addr[compress + swaps - 1];
            addr[compress + swaps - 1] = addr[piece];
            addr[piece] = t;
            piece--; swaps--;
        }
    } else if (piece !== 8) return null;
    // Serialize: the first longest run of two or more zero pieces becomes "::".
    let best = -1, bestLen = 1;
    for (let i = 0; i < 8;) {
        if (addr[i] !== 0) { i++; continue; }
        let j = i;
        while (j < 8 && addr[j] === 0) j++;
        if (j - i > bestLen) { best = i; bestLen = j - i; }
        i = j;
    }
    let out = "";
    for (let i = 0; i < 8; i++) {
        if (i === best) { out += i === 0 ? "::" : ":"; i += bestLen - 1; continue; }
        out += addr[i].toString(16);
        if (i !== 7) out += ":";
    }
    return out;
}

// The host parser: a serialized host, or null on failure.
function parseHost(input, isOpaque) {
    if (input.startsWith("[")) {
        if (!input.endsWith("]")) return null;
        const v6 = parseIPv6(input.slice(1, -1));
        return v6 === null ? null : "[" + v6 + "]";
    }
    if (isOpaque) {
        for (let i = 0; i < input.length; i++) if (FORBIDDEN_HOST(input.charCodeAt(i))) return null;
        return encodeStr(input, C0);
    }
    const plain = !/[%\u0080-\uFFFF]/.test(input);
    const ascii = domainToASCII(plain ? input : utf8Decode(percentDecodeBytes(input)));
    if (ascii === null) return null;
    return endsInNumber(ascii) ? parseIPv4(ascii) : ascii;
}

// ---- the basic URL parser ------------------------------------------------------------------------
const SPECIAL = Object.assign(Object.create(null), { "ftp": 21, "file": null, "http": 80, "https": 443, "ws": 80, "wss": 443 });
const isSpecial = scheme => SPECIAL[scheme] !== undefined;
const alpha = ch => { if (ch === undefined || ch.length !== 1) return false; const c = ch.charCodeAt(0) | 0x20; return c >= 0x61 && c <= 0x7A; };
const schemeChar = ch => { if (ch === undefined || ch.length !== 1) return false; const c = ch.charCodeAt(0);
    return (c >= 0x30 && c <= 0x39) || ((c | 0x20) >= 0x61 && (c | 0x20) <= 0x7A) || c === 0x2B || c === 0x2D || c === 0x2E; };
const isDriveLetter = s => s.length === 2 && alpha(s[0]) && (s[1] === ":" || s[1] === "|");
const isNormDriveLetter = s => s.length === 2 && alpha(s[0]) && s[1] === ":";
const startsWithDrive = (cps, i) => cps.length - i >= 2 && alpha(cps[i]) && (cps[i + 1] === ":" || cps[i + 1] === "|") &&
    (cps.length - i === 2 || "/\\?#".includes(cps[i + 2]));
const isSingleDot = s => s === "." || s.toLowerCase() === "%2e";
const isDoubleDot = s => { const l = s.toLowerCase(); return l === ".." || l === ".%2e" || l === "%2e." || l === "%2e%2e"; };

function shortenPath(url) {
    if (url.scheme === "file" && url.path.length === 1 && isNormDriveLetter(url.path[0])) return;
    url.path.pop();
}

const S = {
    SCHEME_START: 1, SCHEME: 2, NO_SCHEME: 3, SPECIAL_RELATIVE_OR_AUTHORITY: 4, PATH_OR_AUTHORITY: 5, RELATIVE: 6,
    RELATIVE_SLASH: 7, SPECIAL_AUTHORITY_SLASHES: 8, SPECIAL_AUTHORITY_IGNORE_SLASHES: 9, AUTHORITY: 10, HOST: 11,
    HOSTNAME: 12, PORT: 13, FILE: 14, FILE_SLASH: 15, FILE_HOST: 16, PATH_START: 17, PATH: 18, OPAQUE_PATH: 19,
    QUERY: 20, FRAGMENT: 21,
};
const FAIL = Symbol("failure");

const newRecord = () => ({ scheme: "", username: "", password: "", host: null, port: null, path: [], query: null, fragment: null });
const opaque = url => typeof url.path === "string";

// Fast path for the common shape (a lowercase special scheme, "//", a host with no user info, an
// optional port, then path, query and fragment with no backslash, tab or newline): the same record the
// state machine below makes, worked out per part. null: not that shape, use the state machine.
const FAST = /^(https?|wss?|ftp):\/\/([^\/\\?#@:\[\]\t\n\r]+|\[[0-9A-Fa-f:.]+\])(?::([0-9]*))?(\/[^\\?#\t\n\r]*)?(?:\?([^#\t\n\r]*))?(?:#([^\t\n\r]*))?$/;
function fastParse(input) {
    if (input.charCodeAt(input.length - 1) <= 0x20) return null;   // trailing space or control: trimmed
    const m = FAST.exec(input);
    if (!m) return null;
    const url = newRecord();
    url.scheme = m[1];
    url.host = parseHost(m[2], false);
    if (url.host === null) return null;   // the state machine fails it the same way
    if (m[3]) {
        const port = parseInt(m[3], 10);
        if (port > 65535) return null;
        url.port = SPECIAL[url.scheme] === port ? null : port;
    }
    const segs = m[4] ? m[4].slice(1).split("/") : [""];
    for (let i = 0; i < segs.length; i++) {
        const seg = segs[i], last = i === segs.length - 1;
        if (isDoubleDot(seg)) { url.path.pop(); if (last) url.path.push(""); }
        else if (isSingleDot(seg)) { if (last) url.path.push(""); }
        else url.path.push(encodeStr(seg, PATH));
    }
    if (m[5] !== undefined) url.query = encodeStr(m[5], SPECIAL_QUERY);
    if (m[6] !== undefined) url.fragment = encodeStr(m[6], FRAGMENT);
    return url;
}

// Returns the URL record, FAIL, or (with a state override) undefined when done.
function basicParse(input, base, url, override) {
    if (!url) {
        const fast = fastParse(input);
        if (fast) return fast;
        url = newRecord();
        input = input.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
    }
    input = input.replace(/[\t\n\r]/g, "");
    let state = override || S.SCHEME_START;
    let buffer = "", atSeen = false, brackets = false, passwordSeen = false;
    const cps = Array.from(input);
    // The end of input is processed like a code point (c undefined); a state may step back to see it again.
    for (let p = 0; p <= cps.length; p++) {
        const c = cps[p];
        const special = isSpecial(url.scheme);
        switch (state) {
        case S.SCHEME_START:
            if (alpha(c)) { buffer += c.toLowerCase(); state = S.SCHEME; }
            else if (!override) { state = S.NO_SCHEME; p--; }
            else return FAIL;
            break;
        case S.SCHEME:
            if (schemeChar(c)) buffer += c.toLowerCase();
            else if (c === ":") {
                if (override) {
                    if (isSpecial(url.scheme) !== isSpecial(buffer)) return;
                    if ((url.username || url.password || url.port !== null) && buffer === "file") return;
                    if (url.scheme === "file" && url.host === "") return;
                }
                url.scheme = buffer;
                if (override) { if (url.port === SPECIAL[url.scheme]) url.port = null; return; }
                buffer = "";
                if (url.scheme === "file") state = S.FILE;
                else if (isSpecial(url.scheme) && base && base.scheme === url.scheme) state = S.SPECIAL_RELATIVE_OR_AUTHORITY;
                else if (isSpecial(url.scheme)) state = S.SPECIAL_AUTHORITY_SLASHES;
                else if (cps[p + 1] === "/") { state = S.PATH_OR_AUTHORITY; p++; }
                else { url.path = ""; state = S.OPAQUE_PATH; }
            } else if (!override) { buffer = ""; state = S.NO_SCHEME; p = -1; }
            else return FAIL;
            break;
        case S.NO_SCHEME:
            if (!base || (opaque(base) && c !== "#")) return FAIL;
            if (opaque(base) && c === "#") {
                url.scheme = base.scheme; url.path = base.path; url.query = base.query; url.fragment = ""; state = S.FRAGMENT;
            } else if (base.scheme !== "file") { state = S.RELATIVE; p--; }
            else { state = S.FILE; p--; }
            break;
        case S.SPECIAL_RELATIVE_OR_AUTHORITY:
            if (c === "/" && cps[p + 1] === "/") { state = S.SPECIAL_AUTHORITY_IGNORE_SLASHES; p++; }
            else { state = S.RELATIVE; p--; }
            break;
        case S.PATH_OR_AUTHORITY:
            if (c === "/") state = S.AUTHORITY;
            else { state = S.PATH; p--; }
            break;
        case S.RELATIVE:
            url.scheme = base.scheme;
            if (c === "/" || (isSpecial(url.scheme) && c === "\\")) state = S.RELATIVE_SLASH;
            else {
                url.username = base.username; url.password = base.password; url.host = base.host; url.port = base.port;
                url.path = base.path.slice(); url.query = base.query;
                if (c === "?") { url.query = ""; state = S.QUERY; }
                else if (c === "#") { url.fragment = ""; state = S.FRAGMENT; }
                else if (c !== undefined) { url.query = null; shortenPath(url); state = S.PATH; p--; }
            }
            break;
        case S.RELATIVE_SLASH:
            if (special && (c === "/" || c === "\\")) state = S.SPECIAL_AUTHORITY_IGNORE_SLASHES;
            else if (c === "/") state = S.AUTHORITY;
            else {
                url.username = base.username; url.password = base.password; url.host = base.host; url.port = base.port;
                state = S.PATH; p--;
            }
            break;
        case S.SPECIAL_AUTHORITY_SLASHES:
            if (c === "/" && cps[p + 1] === "/") { state = S.SPECIAL_AUTHORITY_IGNORE_SLASHES; p++; }
            else { state = S.SPECIAL_AUTHORITY_IGNORE_SLASHES; p--; }
            break;
        case S.SPECIAL_AUTHORITY_IGNORE_SLASHES:
            if (c !== "/" && c !== "\\") { state = S.AUTHORITY; p--; }
            break;
        case S.AUTHORITY:
            if (c === "@") {
                if (atSeen) buffer = "%40" + buffer;
                atSeen = true;
                for (const ch of buffer) {
                    if (ch === ":" && !passwordSeen) { passwordSeen = true; continue; }
                    const e = encodeCp(ch, USERINFO);
                    if (passwordSeen) url.password += e; else url.username += e;
                }
                buffer = "";
            } else if (c === undefined || c === "/" || c === "?" || c === "#" || (special && c === "\\")) {
                if (atSeen && buffer === "") return FAIL;
                p -= Array.from(buffer).length + 1;
                buffer = "";
                state = S.HOST;
            } else buffer += c;
            break;
        case S.HOST:
        case S.HOSTNAME:
            if (override && url.scheme === "file") { p--; state = S.FILE_HOST; }
            else if (c === ":" && !brackets) {
                if (buffer === "") return FAIL;
                if (override === S.HOSTNAME) return;
                const host = parseHost(buffer, !special);
                if (host === null) return FAIL;
                url.host = host; buffer = ""; state = S.PORT;
            } else if (c === undefined || c === "/" || c === "?" || c === "#" || (special && c === "\\")) {
                p--;
                if (special && buffer === "") return FAIL;
                if (override && buffer === "" && (url.username || url.password || url.port !== null)) return;
                const host = parseHost(buffer, !special);
                if (host === null) return FAIL;
                url.host = host; buffer = ""; state = S.PATH_START;
                if (override) return;
            } else {
                if (c === "[") brackets = true;
                if (c === "]") brackets = false;
                buffer += c;
            }
            break;
        case S.PORT:
            if (c !== undefined && c >= "0" && c <= "9") buffer += c;
            else if (c === undefined || c === "/" || c === "?" || c === "#" || (special && c === "\\") || override) {
                if (buffer !== "") {
                    const port = parseInt(buffer, 10);
                    if (port > 65535) return FAIL;
                    url.port = SPECIAL[url.scheme] === port ? null : port;
                    buffer = "";
                    if (override) return;
                }
                if (override) return FAIL;
                state = S.PATH_START; p--;
            } else return FAIL;
            break;
        case S.FILE:
            url.scheme = "file";
            url.host = "";
            if (c === "/" || c === "\\") state = S.FILE_SLASH;
            else if (base && base.scheme === "file") {
                url.host = base.host; url.path = base.path.slice(); url.query = base.query;
                if (c === "?") { url.query = ""; state = S.QUERY; }
                else if (c === "#") { url.fragment = ""; state = S.FRAGMENT; }
                else if (c !== undefined) {
                    url.query = null;
                    if (!startsWithDrive(cps, p)) shortenPath(url);
                    else url.path = [];
                    state = S.PATH; p--;
                }
            } else { state = S.PATH; p--; }
            break;
        case S.FILE_SLASH:
            if (c === "/" || c === "\\") state = S.FILE_HOST;
            else {
                if (base && base.scheme === "file") {
                    url.host = base.host;
                    if (!startsWithDrive(cps, p) && base.path.length && isNormDriveLetter(base.path[0])) url.path.push(base.path[0]);
                }
                state = S.PATH; p--;
            }
            break;
        case S.FILE_HOST:
            if (c === undefined || c === "/" || c === "\\" || c === "?" || c === "#") {
                p--;
                if (!override && isDriveLetter(buffer)) state = S.PATH;
                else if (buffer === "") {
                    url.host = "";
                    if (override) return;
                    state = S.PATH_START;
                } else {
                    let host = parseHost(buffer, !isSpecial(url.scheme));
                    if (host === null) return FAIL;
                    if (host === "localhost") host = "";
                    url.host = host;
                    if (override) return;
                    buffer = ""; state = S.PATH_START;
                }
            } else buffer += c;
            break;
        case S.PATH_START:
            if (special) { state = S.PATH; if (c !== "/" && c !== "\\") p--; }
            else if (!override && c === "?") { url.query = ""; state = S.QUERY; }
            else if (!override && c === "#") { url.fragment = ""; state = S.FRAGMENT; }
            else if (c !== undefined) { state = S.PATH; if (c !== "/") p--; }
            else if (override && url.host === null) url.path.push("");
            break;
        case S.PATH:
            if (c === undefined || c === "/" || (special && c === "\\") || (!override && (c === "?" || c === "#"))) {
                const slash = c === "/" || (special && c === "\\");
                if (isDoubleDot(buffer)) { shortenPath(url); if (!slash) url.path.push(""); }
                else if (isSingleDot(buffer) && !slash) url.path.push("");
                else if (!isSingleDot(buffer)) {
                    if (url.scheme === "file" && url.path.length === 0 && isDriveLetter(buffer)) buffer = buffer[0] + ":";
                    url.path.push(buffer);
                }
                buffer = "";
                if (c === "?") { url.query = ""; state = S.QUERY; }
                if (c === "#") { url.fragment = ""; state = S.FRAGMENT; }
            } else buffer += encodeCp(c, PATH);
            break;
        case S.OPAQUE_PATH:
            if (c === "?") { url.query = ""; state = S.QUERY; }
            else if (c === "#") { url.fragment = ""; state = S.FRAGMENT; }
            else if (c === " ") {
                const next = cps[p + 1];
                url.path += next === "?" || next === "#" ? "%20" : " ";
            } else if (c !== undefined) url.path += encodeCp(c, C0);
            break;
        case S.QUERY:
            if ((!override && c === "#") || c === undefined) {
                url.query += encodeStr(buffer, special ? SPECIAL_QUERY : QUERY);
                buffer = "";
                if (c === "#") { url.fragment = ""; state = S.FRAGMENT; }
            } else buffer += c;
            break;
        case S.FRAGMENT:
            if (c !== undefined) url.fragment += encodeCp(c, FRAGMENT);
            break;
        }
    }
    return override ? undefined : url;
}

function serializeURL(url, noFragment) {
    let out = url.scheme + ":";
    if (url.host !== null) {
        out += "//";
        if (url.username || url.password) out += url.username + (url.password ? ":" + url.password : "") + "@";
        out += url.host;
        if (url.port !== null) out += ":" + url.port;
    } else if (!opaque(url) && url.path.length > 1 && url.path[0] === "") out += "/.";
    out += opaque(url) ? url.path : url.path.map(s => "/" + s).join("");
    if (url.query !== null) out += "?" + url.query;
    if (!noFragment && url.fragment !== null) out += "#" + url.fragment;
    return out;
}

// A URL whose path is opaque loses trailing spaces when its query and fragment are both gone.
function stripTrailingSpaces(url) {
    if (!opaque(url) || url.fragment !== null || url.query !== null) return;
    url.path = url.path.replace(/ +$/, "");
}

// ---- application/x-www-form-urlencoded ------------------------------------------------------------
function formDecode(s) {
    if (!s.includes("%")) return s.includes("+") ? s.replace(/\+/g, " ") : s;
    return utf8Decode(percentDecodeBytes(s.replace(/\+/g, " ")));
}
function formParse(input) {
    const list = [];
    for (const seq of input.split("&")) {
        if (seq === "") continue;
        const i = seq.indexOf("=");
        const name = i < 0 ? seq : seq.slice(0, i), value = i < 0 ? "" : seq.slice(i + 1);
        list.push([formDecode(name), formDecode(value)]);
    }
    return list;
}
function formEncode(s) {
    if (/^[A-Za-z0-9*\-._]*$/.test(s)) return s;
    let out = "";
    for (const ch of s) {
        const c = ch.codePointAt(0);
        if (c === 0x20) out += "+";
        else if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) ||
            c === 0x2A || c === 0x2D || c === 0x2E || c === 0x5F) out += ch;
        else for (const b of utf8Bytes(c, [])) out += pct(b);
    }
    return out;
}

// ---- URLSearchParams --------------------------------------------------------------------------------
export class URLSearchParams {
    constructor(init = "") {
        this._list = [];
        this._url = null;
        if (init instanceof URLSearchParams) this._list = init._list.map(p => [...p]);
        else if (init !== null && typeof init === "object" && typeof init[Symbol.iterator] === "function") {
            for (const pair of init) {
                const p = [...pair];
                if (p.length !== 2) throw new TypeError("Each query pair must be an iterable [name, value] tuple");
                this._list.push([usv(String(p[0])), usv(String(p[1]))]);
            }
        } else if (init !== null && typeof init === "object") {
            for (const k of Object.keys(init)) this._list.push([usv(k), usv(String(init[k]))]);
        } else {
            let s = usv(String(init));
            if (s.startsWith("?")) s = s.slice(1);
            this._list = formParse(s);
        }
    }
    _update() {
        if (!this._url) return;
        const s = this.toString();
        this._url._r.query = s === "" ? null : s;
        if (s === "") stripTrailingSpaces(this._url._r);
    }
    get size() { return this._list.length; }
    append(k, v) { this._list.push([usv(String(k)), usv(String(v))]); this._update(); }
    delete(k, v) {
        k = usv(String(k));
        if (v === undefined) this._list = this._list.filter(([n]) => n !== k);
        else { v = usv(String(v)); this._list = this._list.filter(([n, x]) => n !== k || x !== v); }
        this._update();
    }
    get(k) { k = usv(String(k)); return this._list.find(([n]) => n === k)?.[1] ?? null; }
    getAll(k) { k = usv(String(k)); return this._list.filter(([n]) => n === k).map(([, v]) => v); }
    has(k, v) {
        k = usv(String(k));
        if (v === undefined) return this._list.some(([n]) => n === k);
        v = usv(String(v));
        return this._list.some(([n, x]) => n === k && x === v);
    }
    set(k, v) {
        k = usv(String(k)); v = usv(String(v));
        const i = this._list.findIndex(([n]) => n === k);
        if (i < 0) this._list.push([k, v]);
        else { this._list[i][1] = v; this._list = this._list.filter(([n], j) => n !== k || j === i); }
        this._update();
    }
    sort() {
        // Stable, by UTF-16 code units (JS's default string comparison).
        this._list = this._list.map((p, i) => [p, i]).sort((a, b) => a[0][0] < b[0][0] ? -1 : a[0][0] > b[0][0] ? 1 : a[1] - b[1]).map(([p]) => p);
        this._update();
    }
    forEach(fn, thisArg) { for (let i = 0; i < this._list.length; i++) fn.call(thisArg, this._list[i][1], this._list[i][0], this); }
    keys() { return this._list.map(([k]) => k)[Symbol.iterator](); }
    values() { return this._list.map(([, v]) => v)[Symbol.iterator](); }
    entries() { return this._list.map(p => [...p])[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    toString() { return this._list.map(([k, v]) => formEncode(k) + "=" + formEncode(v)).join("&"); }
}

// ---- URL ------------------------------------------------------------------------------------------
function parseOrThrow(url, base) {
    let b = null;
    if (base !== undefined) {
        b = basicParse(usv(String(base)), null);
        if (b === FAIL) throw new TypeError(`Invalid base URL: ${base}`);
    }
    const r = basicParse(usv(String(url)), b);
    if (r === FAIL) throw new TypeError(`Invalid URL: ${url}`);
    return r;
}

export class URL {
    constructor(url, base) {
        this._r = parseOrThrow(url, base);
        this._params = null;   // made when first used
    }
    _syncParams() {   // the query as it is (no leading "?" taken off)
        if (this._params) this._params._list = formParse(this._r.query ?? "");
    }
    static canParse(url, base) { try { parseOrThrow(url, base); return true; } catch { return false; } }
    static parse(url, base) { try { return new URL(url, base); } catch { return null; } }

    get href() { return serializeURL(this._r); }
    set href(v) {
        this._r = parseOrThrow(v);
        this._syncParams();
    }
    get origin() {
        const r = this._r;
        if (r.scheme === "blob") {
            const inner = basicParse(opaque(r) ? r.path : r.path.join("/"), null);
            return inner !== FAIL && (inner.scheme === "http" || inner.scheme === "https") ? new URL(serializeURL(inner)).origin : "null";
        }
        if (!isSpecial(r.scheme) || r.scheme === "file") return "null";
        return r.scheme + "://" + r.host + (r.port !== null ? ":" + r.port : "");
    }
    get protocol() { return this._r.scheme + ":"; }
    set protocol(v) { basicParse(usv(String(v)) + ":", null, this._r, S.SCHEME_START); }
    get username() { return this._r.username; }
    set username(v) { if (this._cannotHaveCredentials()) return; this._r.username = encodeStr(usv(String(v)), USERINFO); }
    get password() { return this._r.password; }
    set password(v) { if (this._cannotHaveCredentials()) return; this._r.password = encodeStr(usv(String(v)), USERINFO); }
    _cannotHaveCredentials() { return this._r.host === null || this._r.host === "" || this._r.scheme === "file"; }
    get host() { const r = this._r; return r.host === null ? "" : r.port === null ? r.host : r.host + ":" + r.port; }
    set host(v) { if (opaque(this._r)) return; this._setWith(v, S.HOST); }
    get hostname() { return this._r.host ?? ""; }
    set hostname(v) { if (opaque(this._r)) return; this._setWith(v, S.HOSTNAME); }
    get port() { return this._r.port === null ? "" : String(this._r.port); }
    set port(v) {
        if (this._cannotHaveCredentials()) return;
        v = usv(String(v));
        if (v === "") this._r.port = null;
        else this._setWith(v, S.PORT);
    }
    get pathname() { const r = this._r; return opaque(r) ? r.path : r.path.map(s => "/" + s).join(""); }
    set pathname(v) {
        if (opaque(this._r)) return;
        this._r.path = [];
        basicParse(usv(String(v)), null, this._r, S.PATH_START);
    }
    get search() { const q = this._r.query; return q === null || q === "" ? "" : "?" + q; }
    set search(v) {
        v = usv(String(v));
        if (v === "") { this._r.query = null; this._syncParams(); stripTrailingSpaces(this._r); return; }
        const input = v.startsWith("?") ? v.slice(1) : v;
        this._r.query = "";
        basicParse(input, null, this._r, S.QUERY);
        if (this._params) this._params._list = formParse(input);
    }
    get searchParams() {
        if (!this._params) {
            this._params = new URLSearchParams();
            this._params._url = this;
            this._syncParams();
        }
        return this._params;
    }
    get hash() { const f = this._r.fragment; return f === null || f === "" ? "" : "#" + f; }
    set hash(v) {
        v = usv(String(v));
        if (v === "") { this._r.fragment = null; stripTrailingSpaces(this._r); return; }
        this._r.fragment = "";
        basicParse(v.startsWith("#") ? v.slice(1) : v, null, this._r, S.FRAGMENT);
    }
    // As the standard: what the state-override parse changed before a failure stays changed.
    _setWith(v, state) { basicParse(usv(String(v)), null, this._r, state); }
    toString() { return this.href; }
    toJSON() { return this.href; }
}

globalThis.URL = URL;
globalThis.URLSearchParams = URLSearchParams;
