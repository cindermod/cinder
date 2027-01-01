// Says what a plugin needs that Cinder doesn't have, without running any of it. core/translate.h runs this in the engine
// that translates the user's own plugins, tools/check-plugin.mjs runs it in Node; both give it what facts.mjs found.
//
//   const { scan, judge } = reader(facts);
//   scan(code)     what one file (JavaScript, after the translator) imports, defines and uses, as an object for JSON.
//                  Throws when the code can't be taken apart.
//   judge(plugin)  the report. plugin: { files: { path: what scan() said, or null for one that couldn't be read }, entry,
//                  native, own (the plugin's folder, "" for a single file), host (hostInfo(), core/js.cpp) }
//
// The report, which core/plugin_report.h reads:
//   verdict  "stops"    something is missing without which its code doesn't run
//            "nothing"  it runs, and none of its ways to do something is left
//            "some"     part of what it uses isn't there: it may do little or nothing
//            "clear"    nothing missing was found. Not a promise: whether it does what it says, nobody tried
//            "unread"   a file of it couldn't be read
//   lines    what is missing: { kind, names, more, stops }, one for each kind, the ones that stop it first. KINDS has the
//            kinds. names: at most NAMES, of the plugin's own text, only signs of a name and at most LONGEST; more: how many
//            others there are. For "patches" there are no names, more is their number.
//   found    what of it can work: features (js/cinder.js), and "settings"
//   words    what the features in it do, in Cinder's words
//
// A part of Vencord's that Cinder doesn't have keeps no plugin from loading (core/stand_ins.h). It refuses when it is used: so
// it stops a plugin whose files or start() surely use it, and otherwise what uses it is what doesn't happen.
//
// It looks at names, not at what the code does with them, so it can be wrong in both directions. The words "works" and
// "safe" appear nowhere, and must not be made from it.
import { fields as fieldsOf, groups, key, quoted, split, word } from "./tokens.mjs";

export const KINDS = [
    "none",      // no definePlugin was found
    "module",    // a module of Vencord's
    "export",    // something that a module of Cinder's doesn't have
    "plugin",    // the code of another plugin
    "library",   // a library that isn't among its files
    "node",      // Node's modules: node_module() in core/user_plugins.h has the words
    "file",      // a file of its own that isn't there
    "constant",  // what Vencord's build puts in (IS_WEB)
    "page",      // a part of the web page (document) or of the web client
    "patches",   // changes to the web client's code
    "event",     // events that don't come here
    "action",    // actions of the web client that nothing here handles
    "menu",      // menus that Cinder doesn't add to
    "finder",    // things looked for in the web client's code
    "code",      // code that it fetches or puts together while it runs: nobody can say here what that needs
    "member",    // a part of something that Cinder has ("UserStore.getX")
    "element",   // elements that only a web page draws
    "field",     // fields of definePlugin that Cinder doesn't use
    "feature",   // what Cinder can't do on this system or with this version of Discord; words has them
    "style",     // style sheets
];
export const NAMES = 6, LONGEST = 48;

const KEYWORDS = new Set(("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof let new null " +
    "of return static super switch this throw true try typeof undefined var void while with yield await async get set as from arguments").split(" "));
const CONTROL = new Set(["if", "for", "while", "switch", "with", "catch"]);
// Words that go on with what stands before them. Any other one after a whole expression begins a new statement.
const GOES_ON = new Set(["in", "instanceof", "of", "as", "from", "else", "catch", "finally", "extends"]);
const controls = (list, i) => CONTROL.has(list[i]) && !dot(list[i - 1]) || list[i] === "await" && list[i - 1] === "for";   // (and not promise.catch(...))
const isGroup = t => typeof t === "object";
const dot = t => t === "." || t === "?.";
const words = text => new Set(text.split(" "));
// Whether an expression can end with list[i], and whether a new statement begins at i although no semicolon is there.
const VALUES = new Set(["this", "true", "false", "null", "undefined"]);
const ended = (list, i) => isGroup(list[i]) ? !controls(list, i - 1) : quoted(list[i]) || /^(?:[\w$\u0080-\uffff]|\/.)/.test(list[i] ?? "") && (!KEYWORDS.has(list[i]) || VALUES.has(list[i]) || dot(list[i - 1]));
const begins = (list, i) => word(list[i]) && !GOES_ON.has(list[i]) && ended(list, i - 1);
// Whether the code from i on is a function: then it runs when it is called. And whether that only gives a promise or an
// iterator: what goes wrong in there doesn't end the one who calls it.
function isFunction(list, i) {
    const at = list[i] === "async" ? i + 1 : i;
    return list[at] === "function" || list[at + 1] === "=>" || isGroup(list[at]) && list[at].open === "(" && (list[at + 1] === "=>" || list[at + 1]?.open === "{");
}
const isLater = (list, i) => !!list.later || list[i] === "async" || list[i] === "function" && list[i + 1] === "*";

// The names that a pattern ({ a, b: c = d, ...e }) or a list of parameters declares.
function declares(list, out) {
    for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (isGroup(t)) { if (t.open !== "(") declares(t, out); continue; }
        if (t === "=") { while (i + 1 < list.length && list[i + 1] !== ",") i++; continue; }
        if (word(t) && list[i + 1] !== ":") out.add(t);
    }
}
function allDeclared(all) {
    const out = new Set();
    for (const list of all) for (let i = 0; i < list.length; i++) {
        const t = list[i], next = list[i + 1];
        if (t === "const" || t === "let" || t === "var" || t === "function" || t === "class") {
            const at = next === "*" ? list[i + 2] : next;
            if (isGroup(at) && at.open !== "(") declares(at, out);
            else if (word(at)) out.add(at);
            if (t === "const" || t === "let" || t === "var")
                for (let j = i + 1; j < list.length && list[j] !== ";"; j++) if (list[j] === "," && word(list[j + 1])) out.add(list[j + 1]);
        } else if (next === "=>" && word(t)) out.add(t);
        else if (isGroup(t) && t.open === "(" && (next === "=>" || next?.open === "{" && !CONTROL.has(list[i - 1]) || list[i - 1] === "catch")) declares(t, out);
    }
    return out;
}

// The statements of a file. Semicolons can be missing, and nobody writes one after the body of a function or class.
function statements(top) {
    const out = [];
    let from = 0, head = true, body = false;   // head: nothing but words before "function" came yet. body: one is to come
    for (let i = 1; i <= top.length; i++) {
        const prev = top[i - 1];
        if (head && !["export", "default", "async"].includes(prev)) { head = false; body = prev === "function" || prev === "class"; }
        const closed = body && prev.open === "{";
        if (i < top.length && prev !== ";" && !closed && !begins(top, i)) continue;
        if (i > from) out.push(top.slice(from, prev === ";" ? i - 1 : i));
        from = i;
        head = true;
        body = false;
    }
    return out.filter(s => s.length);
}

// As core/user_plugins.h finds a file: collapse(), neighbour(), resolve(), library().
export const ENDS = [".tsx", ".ts", ".jsx", ".js"];
export const collapse = path => {
    const parts = [];
    for (const seg of path.split("/")) if (seg === "..") parts.pop(); else if (seg !== "." && !(seg === "" && parts.length)) parts.push(seg);
    return parts.join("/");
};
export const isRelative = n => n === "." || n === ".." || n.startsWith("./") || n.startsWith("../");
export function resolve(path, has) {
    const end = ENDS.find(e => path.length > e.length && path.endsWith(e)) ?? "";
    if (end && has(path)) return path;
    if (end === ".js" || end === ".jsx")
        for (const ts of [".ts", ".tsx"]) { const p = path.slice(0, -end.length) + ts; if ((end === ".js" || ts === ".tsx") && has(p)) return p; }
    for (const add of ["", "/index"]) for (const e of ENDS) if (has(path + add + e)) return path + add + e;
    return "";
}
// The file a name in "from" leads to when it is one of the plugin's own, or "".
export function ownFile(from, spec, own, has) {
    if (isRelative(spec)) {
        const last = spec.slice(spec.lastIndexOf("/") + 1);
        return resolve(collapse(from.slice(0, from.lastIndexOf("/") + 1) + spec + (["", ".", ".."].includes(last) ? "/index" : "")), has);
    }
    // ("@plugins/pet/ui" in pet's own folder is its own file: own_name())
    const [, folder, , rest] = /^@\w*plugins\/([^/]+)(\/(.*))?$/.exec(spec) ?? [], plain = s => s.split(".")[0].toLowerCase();
    const path = own && collapse(own + "/" + (folder && plain(folder) && plain(folder) === plain(own.slice(own.lastIndexOf("/") + 1)) ? rest || "index" : spec));
    return path && path.startsWith(own + "/") ? resolve(path, has) : "";
}

// Without the names every object has: a plugin can call its field "constructor".
const bare = object => Object.assign(Object.create(null), object);

export function reader(given) {
    const facts = { ...given, features: bare(given.features), fields: bare(given.fields), menus: bare(given.menus), does: bare(given.does), answers: new Set(given.answers) };
    const pages = words(facts.globals.join(" ")), constants = words(facts.constants.join(" ")), elements = words(facts.elements);
    const events = new Set([...facts.gateway.split(" "), ...facts.made]), differs = words(facts.differs), quiet = words(facts.quiet);
    const dead = new Set(facts.dead), node = new Set(facts.node), folders = new Set(facts.folders);
    // What of `document` and of the window can be called and does nothing (js/cinder/page.js).
    const idle = { document: new Set(facts.page.document), window: new Set(facts.page.window) };
    const members = Object.fromEntries(Object.entries(facts.modules).map(([id, all]) => [id, new Map(Object.entries(all).map(([n, inside]) => [n, inside && new Set(inside.split(" "))]))]));

    // ---- one file ---------------------------------------------------------------------------------------------------
    function scan(code) {
        const all = groups(code);
        if (!all.length) throw new Error("it can't be taken apart");
        // (window as any).x is (window).x by now: the same as window.x.
        for (const list of all) for (let i = 0; i < list.length; i++) {
            const t = list[i], prev = list[i - 1];
            if (t.open === "(" && t.length === 1 && word(t[0]) && dot(list[i + 1]) && !isGroup(prev) && !quoted(prev) && (!word(prev) || KEYWORDS.has(prev))) list[i] = t[0];
        }
        const declared = allDeclared(all), top = new Set();
        const out = { imports: [], dynamic: [], again: [], exports: Object.create(null), units: [], plugins: [] };
        const finders = new Map();   // local name -> the finder of "@webpack" it is

        const rows = statements(all[0]), units = [];
        for (const row of rows) {
            let i = 0;
            if (row[0] === "import" && row[1]?.open !== "(" && !dot(row[1])) {
                const spec = row.findLast((t, k) => quoted(t) && (row[k - 1] === "from" || k === 1));
                if (!spec) continue;
                const names = Object.create(null);
                for (i = 1; i < row.length && row[i] !== "from" && !quoted(row[i]); i++) {
                    if (row[i]?.open === "{") for (const r of split(row[i], ",")) { if (r.length) names[key(r.at(-1))] = key(r[0]); }
                    else if (row[i] === "*") { names[row[i + 2]] = "*"; i += 2; }
                    else if (word(row[i]) && row[i] !== "as") names[row[i]] = "default";
                }
                out.imports.push([key(spec), names]);
                for (const [local, name] of Object.entries(names)) { top.add(local); if (key(spec) === "@webpack") finders.set(local, name); }
                continue;
            }
            const unit = { n: [], row, from: 0 };
            if (row[0] === "export") {
                const from = row.indexOf("from"), spec = from > 0 && quoted(row[from + 1]) ? key(row[from + 1]) : null;
                if (row[1] === "*") { if (spec !== null) out.again.push([spec, row[2] === "as" ? { [key(row[3])]: "*" } : null]); continue; }
                if (row[1]?.open === "{") {
                    const names = Object.fromEntries(split(row[1], ",").filter(r => r.length).map(r => [key(r.at(-1)), key(r[0])]));
                    if (spec !== null) out.again.push([spec, names]); else Object.assign(out.exports, names);
                    continue;
                }
                i = 1;
                if (row[1] === "default") {
                    i = 2;
                    unit.n.push("*default");
                    out.exports.default = word(row[2]) && row.length === 3 ? row[2] : "*default";
                }
            }
            const shown = row[0] === "export" && row[1] !== "default";
            const add = (names, part, from) => {
                for (const n of names) { top.add(n); if (shown) out.exports[n] = n; }
                units.push({ n: [...names], row: part, from });
            };
            if (["const", "let", "var"].includes(row[i])) {
                for (const part of split(row.slice(i + 1), ",")) {
                    if (!part.length) continue;
                    const names = new Set();
                    if (isGroup(part[0])) declares(part[0], names); else if (word(part[0])) names.add(part[0]);
                    add(names, part, part.indexOf("=") + 1 || part.length);
                }
                continue;
            }
            const at = row[i] === "async" ? i + 1 : i;
            if (row[at] === "function" || row[at] === "class") {
                const name = row[at + 1] === "*" ? row[at + 2] : row[at + 1];
                if (word(name) && !KEYWORDS.has(name)) { unit.n.push(name); top.add(name); if (shown) out.exports[name] = name; }
            }
            unit.from = i;
            units.push(unit);
        }

        // What a piece of code uses, and what of that surely happens when it runs (straight), as short texts:
        //   "x" "x.y"  a name of this file, and what it takes from it. In straight, "()" after it: it is called.
        //   "this.y", "page:x", "constant:x", "open:", "code:" (it runs text as code), "native:", "own:x" (VencordNative.x), "tag:x"
        //   "send:" (an answer with content), "reply:" (in a command that is one), "switch:" (a setting goes on or off)
        //   "find:findByProps:a|b", "sub:EVENT", "act:ACTION", "menu:id"
        // In the answer: d is straight, a is the rest, w says that it is an async function or a generator, and has what of d it
        // waits for.
        function uses(list, from) {
            const straight = new Set(), other = new Set(), guarded = new Set(), waits = new Set();
            let own = isFunction(list, from);   // the body of the function itself is no other function's
            const later = own && isLater(list, from);
            const put = (text, sure, prev) => {
                (sure ? straight : other).add(text);
                if (sure && later && (prev === "await" || prev === "return")) waits.add(text);
            };
            // Whether what l[i], `document`, is used for does nothing and ends nothing.
            const onPage = (l, i) => {
                const member = dot(l[i + 1]) ? l[i + 2] : "", more = dot(l[i + 3]) ? l[i + 4] : "", call = l[i + 3];
                return member === "createElement" ? quoted(call?.[0]) && key(call[0]).toLowerCase() === "style"
                    : idle.document.has(member) && (member !== "head" || !more || ["append", "appendChild", "removeChild"].includes(more));
            };
            const texts = (group, k) => (isGroup(group) ? split(group, ",") : [])[k]?.filter(quoted).map(key) ?? [];
            function walk(l, i, sure) {
                let now = sure, gone = false, asked = false;   // gone: it may have returned before this. asked: after a "?"
                for (; i < l.length; i++) {
                    const t = l[i], prev = l[i - 1], next = l[i + 1];
                    if (isGroup(t)) {
                        let inside = now, block = false;   // block: a part that may not run at all
                        if (t.open === "{") {
                            const control = prev?.open === "(" && controls(l, i - 2);
                            const body = prev === "=>" || prev?.open === "(" && !control;
                            const klass = word(prev) && (prev === "class" || l[i - 2] === "class" || l.lastIndexOf("class", i) >= 0 && l.lastIndexOf("extends", i) > l.lastIndexOf("class", i) && !l.slice(l.lastIndexOf("class", i), i).some(x => x?.open === "{"));
                            if (body && own) own = false;
                            else {
                                block = control || prev === "else" || prev === "try" || prev === "catch";
                                if (body || klass || block) inside = false;
                            }
                            if (t.some((x, k) => (x === "content" || x === "embeds") && (k === 0 || t[k - 1] === ","))) {
                                if (prev === "return" || l.open === "(" && prev === undefined) put("send:", now);
                                else if (["=", "?", "|", "&"].includes(prev) || prev === ":" && asked) put("reply:", now);
                            }
                        }
                        // (() => ...)() runs at once
                        const was = own, atOnce = t.open === "(" && next?.open === "(" && isFunction(t, 0) && !isLater(t, 0);
                        if (atOnce) own = true;
                        walk(t, 0, inside);
                        if (atOnce) own = was;
                        if (block) {   // (no semicolon has to come after it)
                            if (t.includes("return") || t.includes("throw")) gone = true;
                            now = sure && !gone;
                        } else if (t.open === "(" && controls(l, i - 1) && next?.open !== "{") {   // if (a) b();
                            if (next === "return" || next === "throw") gone = true;
                            now = false;
                        }
                        continue;
                    }
                    if (t === ";" || t === ",") { now = sure && !gone; asked = false; continue; }
                    if (t === "&" || t === "|" || t === "?") { now = false; asked ||= t === "?"; continue; }
                    if (t === "=>" && next?.open !== "{") {
                        if (own) own = false;
                        else {   // up to the end of the expression it returns
                            let end = i + 1;
                            while (end < l.length && l[end] !== "," && l[end] !== ";") end++;
                            const part = Object.assign(l.slice(0, end), { open: l.open });
                            walk(part, i + 1, false);
                            i = end - 1;
                            continue;
                        }
                    }
                    if (t === "else" && next?.open !== "{" && next !== "if") { now = false; continue; }
                    if (!word(t) || dot(prev)) continue;
                    if (begins(l, i)) now = sure && !gone;   // (without a semicolon)
                    if (t === "typeof") { if (word(next)) { guarded.add(next); if (!dot(l[i + 2])) i++; } continue; }
                    if (t === "this" && dot(next) && word(l[i + 2])) { put("this." + l[i + 2] + (now && l[i + 3]?.open === "(" ? "()" : ""), now, prev); continue; }
                    if (KEYWORDS.has(t)) continue;
                    if (l.open === "{" && (prev === undefined || prev === "," || ["async", "*", "get", "set", "static"].includes(prev))) {
                        if (next === ":") continue;                                           // the name of a field
                        if (next?.open === "(" && l[i + 2]?.open === "{") continue;   // or of a method
                    }
                    const member = dot(next) && word(l[i + 2]) ? l[i + 2] : "", call = l[i + (member ? 3 : 1)];
                    if (t === "VencordNative" && !declared.has(t)) { put(member === "pluginHelpers" ? "native:" : "own:" + member, false); continue; }
                    if (t === "__cinder" && member === "h" && call?.open === "(") {
                        const tag = key(call[0]);
                        if (quoted(call[0]) && elements.has(tag)) put("tag:" + tag, false);
                        continue;
                    }
                    if (["window", "globalThis", "self", "unsafeWindow"].includes(t) && !declared.has(t)) {
                        if (idle.window.has(member) || member === "document" && onPage(l, i + 2)) { put("page:" + member, false); continue; }
                        if (pages.has(member) || constants.has(member)) put((pages.has(member) ? "page:" : "constant:") + member, now && (call?.open === "(" || call === "."));
                        else if (member === "open") put("open:", false);
                        continue;
                    }
                    if (t === "Intl" && member && member !== "Collator" && !declared.has(t)) { put("page:Intl." + member, now); continue; }
                    if (!declared.has(t) && !top.has(t)) {
                        if (pages.has(t)) put("page:" + t, now && !idle.window.has(t) && !(t === "document" && onPage(l, i)));
                        else if (constants.has(t)) put("constant:" + t, now);
                        else if (t === "open" && next?.open === "(") put("open:", false);
                        else if (t === "eval" || t === "Function" && prev === "new") put("code:", false);
                        continue;
                    }
                    if (call?.open === "(") {
                        if (/dispatcher$/i.test(t)) {
                            if (member === "subscribe") put("sub:" + (texts(call, 0)[0] ?? "?"), false);
                            const type = member === "dispatch" && call[0]?.open === "{" ? fieldsOf(call[0]).get("type") : undefined;
                            if (type?.length === 1 && quoted(type[0])) put("act:" + key(type[0]), false);
                            else if (type) put("act:?", false);
                        }
                        if (t === "createElement" || member === "createElement") { const tag = key(call[0]); if (quoted(call[0]) && elements.has(tag)) put("tag:" + tag, false); }
                        const find = finders.get(t) === "*" ? member : finders.get(t);
                        if (find) {
                            const second = split(call, ",")[1]?.[0];
                            const what = /^mapMangled/.test(find) ? (second?.open === "{" ? [...fieldsOf(second).keys()].filter(k => typeof k === "string") : []) : call.filter(quoted).map(key);
                            put("find:" + find + ":" + what.slice(0, 8).map(x => x.slice(0, 80)).join("|"), false);
                            continue;
                        }
                        if (t === "addContextMenuPatch") for (const id of call[0]?.open === "[" ? call[0].filter(quoted).map(key) : texts(call, 0)) put("menu:" + id, false);
                    } else if (finders.has(t)) continue;
                    if (!top.has(t)) continue;
                    if (member === "store" && dot(l[i + 3]) && l[i + 5] === "=" && ["!", "true", "false"].includes(l[i + 6])) put("switch:", now);
                    // (x.y?.() asks first whether it is there)
                    put(t + (member && !dot(call) || member && call !== "?." ? "." + member : "") + (now && call?.open === "(" ? "()" : ""), now, prev);
                }
            }
            walk(list, from, true);
            for (const x of guarded) for (const kind of ["page:", "constant:"]) if (straight.delete(kind + x)) other.add(kind + x);
            const d = [...straight], a = [...other].filter(x => !straight.has(x));
            return { ...(d.length && { d }), ...(a.length && { a }), ...(later && { w: [...waits] }) };
        }
        const value = (rest, name) => {   // of a field: what stands after its name (tokens.mjs fields())
            if (!rest.length) return { d: [name + "()"], of: name };   // { start } is short for { start: start }
            if (rest.length === 1 && word(rest[0]) && !KEYWORDS.has(rest[0])) return { d: [rest[0] + "()"], of: rest[0] };
            return uses(rest, 0);
        };
        const keys = object => [...fieldsOf(object)].filter(([k]) => typeof k === "string").slice(0, 200);
        const pluginObject = (call, unit) => {
            const plugin = { n: unit.n, fields: Object.create(null) };
            for (const [name, rest] of keys(call[0])) {
                if (name === "..." || typeof name !== "string") { plugin.open = 1; continue; }   // (more fields come from somewhere)
                const first = rest[0], field = value(rest, name);
                if (rest.length === 1 && (first?.open === "{" || first?.open === "[") && !first.length || ["undefined", "null", "false"].includes(first)) field.empty = 1;
                if (name === "start" && rest.at(-1)?.open === "{" && !rest.at(-1).length) field.empty = 1;
                if (name === "patches" && first?.open === "[") field.count = first.filter(x => x?.open === "{").length || 1;
                if (name === "commands" && first?.open === "[") field.each = split(first, ",").filter(r => r.length).slice(0, 200).map(r => {
                    const run = r.length === 1 && r[0].open === "{" ? fieldsOf(r[0]).get("execute") : undefined;
                    return run ? value(run, "execute") : value(r[0] === "..." ? r.slice(1) : r, name);
                });
                if (["flux", "contextMenus"].includes(name) && first?.open === "{") field.keys = Object.fromEntries(keys(first).map(([k, r]) => [k, value(r, k)]));
                plugin.fields[name] = field;
            }
            out.plugins.push(plugin);
        };
        for (const unit of units) {
            const { row, from } = unit, at = row.findIndex((t, i) => t === "definePlugin" && row[i + 1]?.open === "(" && row[i + 1][0]?.open === "{");
            const u = { n: unit.n };
            if (at >= 0) { pluginObject(row[at + 1], unit); u.p = out.plugins.length - 1; }
            else {
                const f = isFunction(row, from);
                if (f) u.f = 1;
                if (row.some((t, i) => (t === "definePluginSettings" || t === "withPrivateSettings") && isGroup(row[i + 1]))) u.s = 1;
                if (row[from]?.open === "{" && row.length === from + 1) u.keys = Object.fromEntries(keys(row[from]).map(([k, r]) => [k, value(r, k)]));
                Object.assign(u, uses(row, from));
            }
            out.units.push(u);
        }
        // import("./x"), wherever it stands, and a definePlugin inside of something else.
        for (const list of all) for (let i = 0; i < list.length; i++) {
            if (list[i] === "import" && list[i + 1]?.open === "(" && quoted(list[i + 1][0]) && !out.dynamic.includes(key(list[i + 1][0]))) out.dynamic.push(key(list[i + 1][0]));
            if (!out.plugins.length && list !== all[0] && list[i] === "definePlugin" && list[i + 1]?.open === "(" && list[i + 1][0]?.open === "{") pluginObject(list[i + 1], { n: [] });
        }
        return out;
    }

    // ---- the plugin -------------------------------------------------------------------------------------------------
    function judge({ files, entry, native = "", own = "", host = null }) {
        const has = path => Object.hasOwn(files, path);
        // hostInfo() as js/cinder.js reads it (stateIn).
        const lacks = f => {
            if (Object.hasOwn(host?.off?.features ?? {}, f)) return true;
            if (host?.features) return !["yes", "starting"].includes(host.features[f]);
            if (host?.hookFeatures && Object.hasOwn(host.hookFeatures, f) && host.hookFeatures[f] !== true) return true;
            return ["no", "missing"].includes(host?.states?.[f]);
        };
        const lines = new Map(), found = new Set();
        const miss = (kind, name, stops = false) => {
            let line = lines.get(kind);
            if (!line) lines.set(kind, line = { names: new Set(), stops: false });
            if (name) line.names.add(name);
            if (stops) line.stops = true;
        };
        // Where a name of an import leads: { file } of its own, { api } of Cinder's, or { miss: kind }.
        const targets = new Map();
        function target(from, spec) {
            const id = from + "\n" + spec;
            if (targets.has(id)) return targets.get(id);
            let to;
            const plain = spec.replace(/\.js$/, "");
            if (!isRelative(spec) && Object.hasOwn(members, plain)) to = { api: plain };
            else if (ownFile(from, spec, own, has)) to = { file: ownFile(from, spec, own, has) };
            else if (Object.hasOwn(facts.here, spec.replace(/^node:/, ""))) to = { api: facts.here[spec.replace(/^node:/, "")], node: spec.replace(/^node:/, "") };
            to ??= { miss: /\.(css|scss|sass|less|styl)(\?.*)?$/i.test(spec) || /[?&]managed\b/.test(spec) ? "style"
                : isRelative(spec) || spec.startsWith("file:") ? "file"
                : spec === "~plugins" || /^@\w*plugins\//.test(spec) && folders.has(spec.slice(1).split("/")[0]) ? "plugin"
                : spec[0] === "@" && folders.has(spec.slice(1).split("/")[0]) ? "module"
                : node.has(spec.replace(/^node:/, "").split("/")[0]) ? "node" : "library" };
            targets.set(id, to);
            return to;
        }
        const shownSpec = (kind, spec) => kind === "file" ? spec.replace(/^file:\/\//, "").replace(/\?.*$/, "") : kind === "node" ? spec.replace(/^node:/, "") : kind === "plugin" ? spec.split("/").slice(1).join("/") || "" : spec.replace(/\?.*$/, "");

        // Every file that is loaded with the entry, and what is missing for that.
        const loaded = new Set(), todo = [entry].filter(has);
        let unread = !has(entry);
        const soft = new Set(["module", "export", "plugin", "node", "style"]);   // (these load all the same)
        // What only native.ts needs keeps only that from running: then every function of it is refused.
        let inNative = false, nativeStops = false;
        const fatal = (kind, name) => { if (inNative) nativeStops = true; miss(kind, name, !inNative); };
        const absent = (from, spec, names, stops) => {
            const to = target(from, spec);
            if (to.file) { if (stops && !loaded.has(to.file)) todo.push(to.file); return; }
            if (to.miss) return (stops && !soft.has(to.miss) ? fatal : miss)(to.miss, shownSpec(to.miss, spec));
            for (const name of names) if (name !== "*" && !members[to.api].has(name) && !facts.empty.includes(to.api + "/" + name)) miss(to.node ? "node" : "export", to.node ?? (name === "default" ? to.api : name));
        };
        const ofNative = new Set();
        while (todo.length || !inNative && has(native)) {
            if (!todo.length) { inNative = true; todo.push(native); }
            const path = todo.pop();
            if (loaded.has(path)) continue;
            if (inNative) ofNative.add(path);
            loaded.add(path);
            const f = files[path];
            if (!f) { unread = true; continue; }
            for (const [spec, names] of f.imports) absent(path, spec, Object.values(names), true);
            for (const [spec, names] of f.again) absent(path, spec, Object.values(names ?? {}), true);
            for (const spec of f.dynamic) absent(path, spec, [], false);
        }

        // The unit, or the export of Cinder's, that a name in a file means.
        const unitsOf = new Map();
        const unitIn = (path, name) => {
            let map = unitsOf.get(path);
            if (!map) {
                unitsOf.set(path, map = new Map());
                files[path]?.units.forEach((u, i) => u.n.forEach(n => map.set(n, { path, unit: u, id: path + "\n" + i })));
            }
            return map.get(name);
        };
        function exported(path, name, depth = 0) {
            const f = files[path];
            if (!f || depth > 20) return undefined;
            if (Object.hasOwn(f.exports, name)) return meaning(path, f.exports[name], depth + 1);
            for (const [spec, names] of f.again) {
                if (names && !Object.hasOwn(names, name)) continue;
                const to = target(path, spec), what = names ? names[name] : name;
                const got = to.file ? (what === "*" ? { all: to.file } : exported(to.file, what, depth + 1)) : to.api && members[to.api].has(what) ? { api: to.api, name: what } : undefined;
                if (got) return got;
            }
            return undefined;
        }
        function meaning(path, name, depth = 0) {
            const unit = unitIn(path, name);
            if (unit) return unit;
            for (const [spec, names] of files[path]?.imports ?? []) {
                if (!Object.hasOwn(names, name)) continue;
                const to = target(path, spec), what = names[name];
                if (to.file) return what === "*" ? { all: to.file } : exported(to.file, what, depth + 1);
                return to.api ? { api: to.api, name: what } : undefined;
            }
            return undefined;
        }
        // What a name means that has a stand-in: "export:ColorPicker", "module:@api/Gone". "" for any other.
        function goneIn(path, name, member) {
            for (const [spec, names] of files[path]?.imports ?? []) {
                if (!Object.hasOwn(names, name)) continue;
                const to = target(path, spec), what = names[name] === "*" ? member : names[name];
                if (to.miss === "plugin" && what === "default" && member === "name") return "";   // (isPluginEnabled(Other.name): a stand-in has that)
                if (to.api) return what && !members[to.api].has(what) && !facts.empty.includes(`${to.api}/${what}`) ? to.node ? `node:${to.node}` : `export:${what === "default" ? to.api : what}` : "";
                return ["module", "plugin", "node"].includes(to.miss) ? `${to.miss}:${shownSpec(to.miss, spec)}` : "";
            }
            return "";
        }

        // What an export of Cinder's, a store or a finder's answer has inside; undefined when that isn't known.
        const inside = (id, name) => members[id]?.get(name) || undefined;
        const common = "@webpack/common", stores = "cinder/stores";
        const lookup = name => [stores, common].find(id => members[id]?.has(name));
        function finder(text) {   // true: Cinder has it; "" it doesn't matter; false: nothing
            const [, how, args = ""] = text.split(":"), names = args.split("|").filter(Boolean);
            if (/^(filters|findCssClasses|waitFor|extractAndLoad|onceReady|search|cache|wreq|\*)/.test(how) || !/^(find|mapMangled|proxyLazy|webpackDependant)/.test(how)) return "";
            if (/^findStore/.test(how)) return !!lookup(names[0]);
            if (/^findByProps/.test(how)) return names.length > 0 && [stores, common].some(id => [...members[id] ?? []].some(([, has]) => has && names.every(n => has.has(n))));
            if (/^mapMangled/.test(how)) return names.length > 0 && names.every(lookup);
            return false;
        }

        // Whether a missing name can be what the code is about. An icon or another component is only drawn.
        const isDeed = (name, member) => !!member || !/^[A-Z]/.test(name);
        // Everything that code reaches from a list of uses. See: called with each use and where it stands.
        function reach(path, plugin, from, see) {
            const seen = new Set(), next = [[path, plugin, from]];
            const go = (where, p, u) => { if (u.d || u.a) next.push([where, p, u]); };
            while (next.length) {
                const [where, p, u] = next.pop();
                for (const list of [u.d, u.a]) for (const text of list ?? []) {
                    const plainText = text.endsWith("()") ? text.slice(0, -2) : text;
                    const id = where + "\n" + plainText;
                    if (seen.has(id)) continue;
                    seen.add(id);
                    if (plainText.includes(":")) { see(plainText); continue; }
                    const [name, member] = plainText.split(".");
                    if (name === "this") {
                        const field = p && Object.hasOwn(p.fields, member) ? p.fields[member] : undefined;
                        if (field && member !== "settings") go(where, p, field);
                        continue;
                    }
                    let to = meaning(where, name);
                    if (to?.all) to = member ? exported(to.all, member) : undefined;
                    if (!to) {
                        if (isDeed(name, member) && (member !== "name" || goneIn(where, name, member)) && files[where].imports.some(([, names]) => Object.hasOwn(names, name))) see("gone:");
                        continue;
                    }
                    if (to.api) { see("api", to.api, to.name === "*" ? member ?? "*" : to.name, to.name === "*" ? undefined : member); continue; }
                    if (to.unit.p !== undefined) {   // another part of the plugin, by its name
                        const it = files[to.path].plugins[to.unit.p];
                        if (member && Object.hasOwn(it.fields, member) && member !== "settings") go(to.path, it, it.fields[member]);
                        continue;
                    }
                    if (to.unit.s) continue;   // (settings: what their own buttons do is no use of the plugin's)
                    if (member && to.unit.a?.includes("native:")) { see("native:" + member); continue; }
                    const store = to.unit.a?.length === 1 && /^find:findStore\w*:(\w+)$/.exec(to.unit.a[0])?.[1];
                    if (store && lookup(store)) { if (member) see("api", lookup(store), store, member); continue; }
                    go(to.path, null, to.unit);
                }
            }
        }
        // What surely happens when this code runs: the parts of a web page in it, which end it. late: they only end an async
        // function, and the one who called it goes on.
        // running: reading something of a part that isn't there ends it too (js/cinder/standin.js); at the top of a file it doesn't.
        function straight(path, plugin, from, running) {
            const seen = new Set(), next = [[path, plugin, from]], ends = new Set();
            let late = !!from.w;
            while (next.length) {
                const [where, p, u] = next.pop();
                // (an async function that is only called ends nothing; { start } is that function itself)
                const go = (path, plugin, to, text) => {
                    if (to.w && u === from && from.of) late = true;
                    else if (to.w && !u.w?.includes(text)) return;
                    seen.add(where + "\n" + text);
                    next.push([path, plugin, to]);
                };
                for (const text of u.d ?? []) {
                    if (/^(page|constant):/.test(text)) { ends.add(text); continue; }
                    const called = text.endsWith("()"), [name, member] = (called ? text.slice(0, -2) : text).split(".");
                    if (called || running && member) {
                        const gone = goneIn(where, name, member);
                        const what = gone && (member ?? files[where].imports.find(([, names]) => Object.hasOwn(names, name))[1][name]);
                        if (gone && !facts.silent.includes(what) && (running || !/Lazy$/.test(what))) { ends.add(gone); continue; }
                        // ("@webpack"'s finders give the same for what they don't find)
                        const looked = /^find:find(?:By|Store|Component|ExportedComponent)/.test(unitIn(where, name)?.unit.a?.[0] ?? "") && unitIn(where, name).unit.a[0];
                        if (looked && finder(looked) === false) { ends.add("finder:" + looked.slice(looked.indexOf(":", 5) + 1).split("|")[0]); continue; }
                    }
                    if (!called || seen.has(where + "\n" + text)) continue;
                    if (name === "this") { if (p && Object.hasOwn(p.fields, member)) go(where, p, p.fields[member], text); continue; }
                    let to = meaning(where, name);
                    if (to?.all) to = member ? exported(to.all, member) : undefined;
                    if (to?.api) {
                        if (facts.empty.includes(`${to.api}/${to.name}`)) { ends.add(`member:${to.name}`); continue; }
                        const it = to.name === "*" ? undefined : member && inside(to.api, to.name);
                        if (it && !it.has(member)) ends.add(`member:${to.name}.${member}`);
                    } else if (to?.unit?.f && !member) go(to.path, null, to.unit, text);
                }
            }
            return { ends, late };
        }
        const stop = all => { for (const text of all) { const at = text.indexOf(":"); fatal(text.slice(0, at), text.slice(at + 1)); } };
        for (const path of loaded) {
            inNative = ofNative.has(path);
            for (const u of files[path]?.units ?? []) if (!u.f && u.p === undefined) stop(straight(path, null, u, false).ends);
        }

        inNative = false;
        // Whether a function of native.ts needs something that isn't there.
        const nativeLacks = name => {
            if (nativeStops) return true;
            const to = name && exported(native, name);
            let gone = false;
            if (to?.unit) reach(to.path, null, to.unit, (text, id, what, member) => {
                if (text === "api") gone ||= what !== "*" && !members[id].has(what) || !!member && !!inside(id, what) && !inside(id, what).has(member);
                else gone ||= text === "gone:" || /^(page|constant):/.test(text);
            });
            return gone;
        };

        // The ways in: what makes the plugin do something. strong: it changes something by itself.
        const ways = [];
        let plugins = 0, loose = false, patches = 0;
        const way = (path, plugin, use, features, strong = false, kind = "") => ways.push({ path, plugin, use, features: [].concat(features).filter(Boolean), strong, kind });
        const comes = name => events.has(name) && !differs.has(name);
        // (quiet: a plugin only tidies up then, and nobody misses that)
        const noEvent = name => { if (!quiet.has(name)) miss("event", name); };
        for (const path of loaded) for (const p of files[path]?.plugins ?? []) {
            plugins++;
            if (p.open) loose = true;
            for (const [name, field] of Object.entries(p.fields)) {
                if (field.empty) continue;
                // { flux: handlers }: the fields of that object
                const of = field.of && !field.keys ? meaning(path, field.of) : undefined, all = field.keys ?? of?.unit?.keys, where = field.keys ? path : of?.path ?? path;
                if (name === "patches") patches += field.count ?? 1;
                else if (name === "managedStyle") miss("style", "");
                else if (name === "settings" || name === "options") found.add("settings");
                else if (name === "start") way(path, p, field, [], false, "start");
                else if (name === "flux" && all) for (const [event, use] of Object.entries(all)) comes(event) ? way(where, p, use, facts.fields.flux) : noEvent(event);
                else if (name === "contextMenus" && all) for (const [id, use] of Object.entries(all)) facts.menus[id] ? way(where, p, use, facts.menus[id]) : miss("menu", id);
                else if (name === "contextMenus") way(path, p, field, []);
                else if (name === "commands" && field.each) for (const use of field.each) way(path, p, use, facts.fields.commands);
                else if (facts.fields[name]) way(path, p, field, facts.fields[name], !facts.asks.includes(name));
                else if (facts.hooks.includes(name)) way(path, p, field, [], true);
                else if (dead.has(name)) miss("field", name);
            }
        }
        if (patches) miss("patches", "");
        // Code outside of definePlugin does something too: the statements that declare nothing.
        for (const path of loaded) if (!ofNative.has(path)) for (const u of files[path]?.units ?? []) if (!u.n.length && !u.f && u.p === undefined && (u.d || u.a)) way(path, null, u, [], false, "top");
        const subscribed = new Set();
        for (const path of loaded) for (const u of [...files[path]?.units ?? [], ...(files[path]?.plugins ?? []).flatMap(p => Object.values(p.fields))])
            for (const text of [...u.d ?? [], ...u.a ?? []]) if (text.startsWith("sub:")) subscribed.add(text.slice(4));

        let left = 0, strong = 0;
        for (const w of ways) {
            const gone = w.features.length > 0 && w.features.every(lacks);
            for (const f of w.features) if (lacks(f)) miss("feature", f);
            if (gone) continue;
            const { ends, late } = straight(w.path, w.plugin, w.use, w.kind !== "top");
            if (w.kind === "start" && ends.size && !late) { stop(ends); continue; }
            if (w.kind !== "top") left++;
            for (const f of w.features) if (!lacks(f) && f !== "gateway.events") found.add(f);
            let does = w.strong, web = false, answers = false, switches = false, lacking = false;
            const lack = (kind, name) => { lacking = true; miss(kind, name); };
            const effect = feature => { if (feature && lacks(feature)) lack("feature", feature); else { does = true; if (feature === "commands") found.add(feature); } };
            reach(w.path, w.plugin, w.use, (text, id, name, member) => {
                if (text === "api") {
                    const at = `${id}/${name}`, it = member && inside(id, name);
                    if (it && !it.has(member)) return lack("member", `${name}.${member}`);
                    if (name !== "*" && !members[id].has(name)) {
                        if (facts.empty.includes(at)) lack("member", name); else if (isDeed(name, member)) lacking = true;
                        return;
                    }
                    const feature = facts.does[at] ?? (member && facts.does[`${at}.${member}`]);
                    if (facts.answers.has(at) || member && facts.answers.has(`${at}.${member}`)) answers = true;
                    else if (feature !== undefined) effect(feature);
                    else if (id.startsWith("cinder/") && !["cinder/electron", stores, "cinder/host"].includes(id)) does = true;   // (made for Cinder)
                    return;
                }
                const [kind, rest = ""] = [text.split(":", 1)[0], text.slice(text.indexOf(":") + 1)];
                if (kind === "open") effect("links");
                else if (kind === "native") { if (native && nativeLacks(rest)) lacking = true; else if (native) does = true; }
                else if (kind === "send") does = true;
                else if (kind === "reply") { if (w.features.includes("commands")) answers = true; }
                else if (kind === "switch") switches = true;
                else if (kind === "code") { does = true; miss("code", ""); }
                else if (kind === "gone") lacking = true;
                else if (kind === "own") lack("page", "VencordNative" + (rest && "." + rest));
                else if (kind === "page" || kind === "constant") miss(kind, rest);
                else if (kind === "tag") { web = true; miss("element", rest); }
                else if (kind === "sub") { if (rest !== "?" && !comes(rest)) noEvent(rest); }
                else if (kind === "menu") { const f = facts.menus[rest]; if (!f) miss("menu", rest); else if (lacks(f)) miss("feature", f); else found.add(f); }
                else if (kind === "act") {
                    if (events.has(rest) || facts.actions.includes(rest)) effect("gateway.inject");
                    else if (rest !== "?" && !subscribed.has(rest)) lack("action", rest);
                } else if (kind === "find" && finder(text) === false) lack("finder", rest.slice(rest.indexOf(":") + 1).split("|")[0]);
            });
            // A message from a bot or a toast says how it went. That is something that people notice, unless what it is about
            // is missing (something looked for, an action, a part of Cinder's), or it only says that a setting of the plugin's is
            // on or off: what that changes counts where the setting is used.
            if (answers && !lacking && !switches) does = true;
            if (!does || ends.size || web && w.strong) continue;
            strong++;
            if (w.kind === "top") left++;
        }
        if (!plugins && !unread) miss("none", "", false);

        // ---- the answer
        const report = [], used = new Set(found);
        for (const kind of KINDS) {
            const line = lines.get(kind);
            if (!line) continue;
            const plain = [...line.names].filter(n => n.length <= LONGEST && /^[@~]?[\w$][\w$.\/ -]*$|^\.{1,2}\/[\w$.\/ -]+$/.test(n) && !/\s/.test(n));
            const names = plain.slice(0, NAMES);
            if (kind === "feature") names.forEach(f => used.add(f));
            report.push({ kind, names, more: kind === "patches" ? patches : line.names.size - names.length, stops: line.stops });
        }
        report.sort((a, b) => b.stops - a.stops);   // (the order of KINDS stays otherwise)
        const missing = report.some(l => l.kind !== "style");
        const verdict = report.some(l => l.stops) ? "stops" : unread || !plugins ? "unread"
            : loose ? (missing ? "some" : "clear")
            : !left ? "nothing"
            : !missing ? "clear" : strong ? "some" : "nothing";
        const words = Object.fromEntries([...used].filter(f => facts.features[f]).map(f => [f, facts.features[f]]));
        return { format: 1, verdict, lines: report, found: [...found], words };
    }
    return { scan, judge };
}
