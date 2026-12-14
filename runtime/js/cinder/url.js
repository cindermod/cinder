// Minimal URL / URLSearchParams (QuickJS has neither). Absolute URLs only, no IDNA/punycode.
const enc = s => encodeURIComponent(s).replace(/%20/g, "+");
const dec = s => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };

export class URLSearchParams {
    constructor(init = "") {
        this._list = [];
        if (init instanceof URLSearchParams) this._list = init._list.map(p => [...p]);
        else if (Array.isArray(init)) for (const [k, v] of init) this._list.push([String(k), String(v)]);
        else if (typeof init === "object" && init) for (const k of Object.keys(init)) this._list.push([k, String(init[k])]);
        else {
            const s = String(init).replace(/^\?/, "");
            if (s) for (const part of s.split("&")) {
                if (!part) continue;
                const i = part.indexOf("=");
                this._list.push(i < 0 ? [dec(part), ""] : [dec(part.slice(0, i)), dec(part.slice(i + 1))]);
            }
        }
        this._url = null;
    }
    _changed() { if (this._url) this._url._search = this._list.length ? "?" + this.toString() : ""; }
    get size() { return this._list.length; }
    append(k, v) { this._list.push([String(k), String(v)]); this._changed(); }
    delete(k) { this._list = this._list.filter(([n]) => n !== k); this._changed(); }
    get(k) { return this._list.find(([n]) => n === k)?.[1] ?? null; }
    getAll(k) { return this._list.filter(([n]) => n === k).map(([, v]) => v); }
    has(k) { return this._list.some(([n]) => n === k); }
    set(k, v) {
        const i = this._list.findIndex(([n]) => n === k);
        if (i < 0) this._list.push([String(k), String(v)]);
        else { this._list[i][1] = String(v); this._list = this._list.filter(([n], j) => n !== k || j === i); }
        this._changed();
    }
    sort() { this._list.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0); this._changed(); }
    forEach(fn) { for (const [k, v] of this._list) fn(v, k, this); }
    keys() { return this._list.map(([k]) => k)[Symbol.iterator](); }
    values() { return this._list.map(([, v]) => v)[Symbol.iterator](); }
    entries() { return this._list.map(p => [...p])[Symbol.iterator](); }
    [Symbol.iterator]() { return this.entries(); }
    toString() { return this._list.map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&"); }
}

const RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(?:\/\/(?:([^:@\/]*)(?::([^@\/]*))?@)?(\[[^\]]+\]|[^:\/?#]*)(?::(\d+))?)?([^?#]*)(\?[^#]*)?(#.*)?$/;

export class URL {
    constructor(url, base) {
        let s = String(url).trim();
        if (base !== undefined && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
            const b = new URL(base);
            if (s.startsWith("//")) s = b.protocol + s;
            else if (s.startsWith("/")) s = b.origin + s;
            else if (s.startsWith("?")) s = b.origin + b.pathname + s;
            else if (s.startsWith("#")) s = b.origin + b.pathname + b.search + s;
            else s = b.origin + b.pathname.replace(/[^/]*$/, "") + s;
        }
        const m = RE.exec(s);
        if (!m) throw new TypeError(`Invalid URL: ${url}`);
        this.protocol = m[1].toLowerCase();
        this.username = m[2] ?? "";
        this.password = m[3] ?? "";
        this.hostname = (m[4] ?? "").toLowerCase();
        this.port = m[5] ?? "";
        const special = /^(https?|wss?|ftp):$/.test(this.protocol);
        this.pathname = this._normPath(m[6] || (special ? "/" : ""));
        this._search = m[7] && m[7] !== "?" ? m[7] : "";
        this.hash = m[8] && m[8] !== "#" ? m[8] : "";
        this._params = null;
    }
    _normPath(p) {
        const out = [];
        for (const seg of p.split("/")) {
            if (seg === "..") { if (out.length > 1) out.pop(); }
            else if (seg !== ".") out.push(seg);
        }
        return out.join("/") || p;
    }
    get host() { return this.port ? `${this.hostname}:${this.port}` : this.hostname; }
    set host(h) { const [n, p] = String(h).split(":"); this.hostname = n; this.port = p ?? ""; }
    get origin() { return `${this.protocol}//${this.host}`; }
    get search() { return this._search; }
    set search(v) { v = String(v); this._search = v && v !== "?" ? (v.startsWith("?") ? v : "?" + v) : ""; this._params = null; }
    get searchParams() {
        if (!this._params) { this._params = new URLSearchParams(this._search); this._params._url = this; }
        return this._params;
    }
    get href() {
        const auth = this.username ? `${this.username}${this.password ? ":" + this.password : ""}@` : "";
        const slashes = this.hostname || /^(https?|wss?|ftp|file):$/.test(this.protocol) ? "//" : "";
        return `${this.protocol}${slashes}${auth}${this.host}${this.pathname}${this.search}${this.hash}`;
    }
    set href(v) { Object.assign(this, new URL(v)); }
    toString() { return this.href; }
    toJSON() { return this.href; }
    static canParse(u, b) { try { new URL(u, b); return true; } catch { return false; } }
}

globalThis.URL = URL;
globalThis.URLSearchParams = URLSearchParams;
