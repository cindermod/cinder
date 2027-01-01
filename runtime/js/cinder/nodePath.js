// import ... from "path" in a plugin of the user's (core/stand_ins.h kNodeHere): Node's functions that only work on a text. Nothing in here
// looks at a disk. posix and win32 are both here, as in Node; the names themselves are those of the system that Cinder runs on.
import { hostPlatform } from "cinder/host";

const C = globalThis.__cinder;

function make(win) {
    const slash = win ? /[\\/]+/ : /\/+/, isSlash = c => c === "/" || win && c === "\\", sep = win ? "\\" : "/";
    const text = (p, what = "path") => { if (typeof p !== "string") throw new TypeError(`The "${what}" argument must be of type string`); return p; };
    // { device: "C:" or "\\\\server\\share", root: whether a slash follows, rest }
    function split(p) {
        if (!win) return { device: "", root: isSlash(p[0]), rest: p.replace(/^\/+/, "") };
        const unc = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(p);
        if (unc) return { device: `\\\\${unc[1]}\\${unc[2]}`, unc: true, root: true, rest: p.slice(unc[0].length).replace(/^[\\/]+/, "") };
        const device = /^[A-Za-z]:/.exec(p)?.[0] ?? "";
        return { device, root: isSlash(p[device.length]), rest: p.slice(device.length).replace(/^[\\/]+/, "") };
    }
    function tidy(rest, root) {
        const out = [];
        for (const part of rest.split(slash)) {
            if (part === "" || part === ".") continue;
            if (part !== "..") out.push(part);
            else if (out.length && out.at(-1) !== "..") out.pop();
            else if (!root) out.push("..");
        }
        return out.join(sep);
    }
    function normalize(p) {
        if (!text(p)) return ".";
        const { device, root, rest } = split(p), to = tidy(rest, root);
        const end = isSlash(p.at(-1)) && (to || !root) ? sep : "";
        return device + (root ? sep : "") + (to || (root ? "" : ".")) + end;
    }
    const isAbsolute = p => split(text(p)).root;
    const join = (...all) => {
        const some = all.filter(p => text(p));
        // (two slashes at the front are a server's name on Windows, and joining must not make one)
        const whole = some.join(sep);
        return some.length ? normalize(win && !/^[\\/]{2}[^\\/]/.test(some[0]) ? whole.replace(/^[\\/]{2,}/, sep) : whole) : ".";
    };
    function resolve(...all) {
        let device = "", root = false, rest = "";
        for (const p of all.reverse()) {
            if (!text(p)) continue;
            const it = split(p);
            if (it.device && device && it.device.toLowerCase() !== device.toLowerCase()) continue;
            device ||= it.device;
            if (!root) { rest = it.rest + sep + rest; root = it.root; }
            if (root && (device || !win)) break;
        }
        if (!root) throw C.refusal({ name: "path.resolve", text: "This plugin asks for the folder that it runs in. Cinder doesn't have one." });
        return device + sep + tidy(rest, true);
    }
    function basename(p, end) {
        let name = text(p).slice(win ? /^[A-Za-z]:/.exec(p)?.[0].length ?? 0 : 0).replace(win ? /[\\/]+$/ : /\/+$/, "").split(slash).at(-1);
        if (end !== undefined && name !== text(end, "suffix") && name.endsWith(end)) name = name.slice(0, name.length - end.length);
        return name;
    }
    // Where the last name in it begins, and how long the part is that no name is in: "C:\\", "/" (one slash of several)
    const rootOf = p => { const { device, unc, root } = split(p); return Math.min(p.length, unc ? p.length - p.slice(device.length).length + (p.length > device.length ? 1 : 0) : device.length + (root ? 1 : 0)); };
    function lastOf(p, from) {
        let end = p.length;
        while (end > from && isSlash(p[end - 1])) end--;
        while (end > from && !isSlash(p[end - 1])) end--;
        return end;
    }
    function dirname(p) {
        const root = rootOf(text(p)), at = lastOf(p, root);
        if (at > root) return p.slice(0, at - 1) + (!win && at === 2 && root ? "/" : "");
        return p.slice(0, root) || ".";
    }
    function extname(p) {
        const name = basename(p), at = name.lastIndexOf(".");
        return at <= 0 || name === ".." ? "" : name.slice(at);
    }
    function parse(p) {
        const from = rootOf(text(p)), root = p.slice(0, from), at = lastOf(p, from), base = basename(p), ext = extname(p);
        return { root, dir: at > from ? p.slice(0, at - 1) : root, base, ext, name: ext ? base.slice(0, -ext.length) : base };
    }
    const format = ({ root = "", dir, base, name = "", ext = "" }) => {
        const file = base || name + (ext && ext[0] !== "." ? "." : "") + ext, at = dir || root;
        return !at ? file : at === root ? at + file : at + sep + file;
    };
    function relative(from, to) {
        const same = s => win ? s.toLowerCase() : s, parts = p => resolve(p).split(slash).filter(Boolean);
        if (same(text(from)) === same(text(to, "to"))) return "";
        const a = parts(from), b = parts(to);
        if (win && same(a[0] ?? "") !== same(b[0] ?? "")) return resolve(to);
        let k = 0;
        while (k < a.length && k < b.length && same(a[k]) === same(b[k])) k++;
        return [...a.slice(k).map(() => ".."), ...b.slice(k)].join(sep);
    }
    return { sep, delimiter: win ? ";" : ":", normalize, isAbsolute, join, resolve, basename, dirname, extname, parse, format, relative };
}
export const posix = make(false), win32 = make(true);
posix.posix = win32.posix = posix;
posix.win32 = win32.win32 = win32;
const here = hostPlatform() === "windows" ? win32 : posix;
export const { sep, delimiter, normalize, isAbsolute, join, resolve, basename, dirname, extname, parse, format, relative } = here;
export default here;
