// Static hints for the common single-file plugin shape. No imports from the plugin are evaluated.
import { transformSync } from "esbuild";
import { FIELDS } from "../plugin_notes.mjs";

// Let the same parser as the build remove comments, types and JSX. Lower template literals so
// their expressions count as code but the text does not. Keep groups together when splitting on
// commas or semicolons. Skip a shape we can't recognise instead of guessing at control flow.
function groups(source, loader, parse) {
    const { code } = parse(source, {
        loader, target: "esnext", supported: { "template-literal": false },
        treeShaking: false, legalComments: "none", logLevel: "silent",
    });
    const all = [[]], stack = [all[0]];
    const tokens = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\w$]+|\.\.\.|=>|\?\.|[^\s]/gy;
    const regex = /\/(?:\\.|[^/\\[\n]|\[(?:\\.|[^\]\\])*\])+\/[a-z]*/y;
    for (let i = 0; i < code.length;) {
        if (/\s/.test(code[i])) { i++; continue; }
        // (esbuild keeps some comments, such as one above a property; no regexp starts with //)
        if (code.startsWith("//", i)) { while (i < code.length && code[i] !== "\n") i++; continue; }
        const list = stack.at(-1), prev = list.at(-1);
        // esbuild prints spaces around division. Only consume a regexp where an expression starts.
        const pattern = code[i] === "/" && code[i + 1] !== "*" && (!prev || (typeof prev === "string" && /^(?:return|throw|=>|[=,:;!?&|])$/.test(prev))) ? regex : tokens;
        pattern.lastIndex = i;
        const token = pattern.exec(code)?.[0];
        if (!token) return [];
        i = pattern.lastIndex;
        if (token.startsWith("/*")) continue;
        if ("({[".includes(token)) {
            const group = Object.assign([], { open: token });
            list.push(group);
            all.push(group);
            stack.push(group);
        } else if (")}]".includes(token)) {
            if (stack.length === 1) return [];
            stack.pop();
        } else list.push(token);
    }
    return stack.length === 1 ? all : [];
}

function split(group, separator) {
    const out = [[]];
    for (const token of group) {
        if (token === separator) out.push([]);
        else out.at(-1).push(token);
    }
    return out;
}
const quoted = t => typeof t === "string" && /^["']/.test(t);
const key = t => quoted(t) ? t.slice(1, -1) : t;
const fields = object => new Map(split(object, ",").map(row => {
    if (row[0] === "async" && row[1] !== ":") row.shift();
    return [key(row[0]), row.slice(row[1] === ":" ? 2 : 1)];
}));

// A built-in plugin's native.ts can be made available before the entry runs
// only when the entry says plainly which plugin it belongs to.
export function literalPluginName(source, loader) {
    const [top = []] = groups(source, loader, transformSync);
    let name = "";
    for (let i = 0; i < top.length; i++) {
        const args = top[i + 1];
        if (top[i] !== "definePlugin" || args?.open !== "(" || args[0]?.open !== "{") continue;
        const plugin = fields(args[0]), value = plugin.get("name");
        if (name || plugin.has("...") || value?.length !== 1 || !quoted(value[0]) || value[0].includes("\\")) return "";
        name = key(value[0]);
    }
    return name;
}

// Named and namespace imports, including aliases. A local helper called openFile needn't be
// Cinder's picker, and a perfectly ordinary @webpack/common import is not a webpack patch.
function bindings(top) {
    const names = new Map();
    for (let i = 0; i < top.length; i++) {
        if (top[i] !== "import") continue;
        let j = i + 1;
        if (top[j + 1] === ",") j += 2;
        if (top[j]?.open === "{" && top[j + 1] === "from") {
            for (const [name, , alias] of split(top[j], ",")) names.set(alias ?? name, key(top[j + 2]) + "/" + name);
        } else if (top[j] === "*" && top[j + 3] === "from") names.set(top[j + 2], key(top[j + 4]));
    }
    return names;
}

const calls = new Map([
    ["@api/Upload/openFile", "files.pick"], ["@utils/clipboard/copyToClipboard", "clipboard"],
    ["@api/Notifications/showNotification", "notify"], ["@api/Notices/showNotice", "notice"],
    ["@utils/modal/openModal", "modal"], ["@utils/misc/openUrl", "links"],
    ["@api/MessageEvents/addMessagePreSendListener", "message.send"],
    ["@api/MessageEvents/addMessagePreEditListener", "message.send"],
    ["@api/MessageEvents/addMessageClickListener", "message.click"],
    ["@api/Gateway/addGatewayInterceptor", "gateway.rewrite"],
    ["@api/Gateway/addGatewaySendInterceptor", "gateway.send"],
    ["@webpack/common/Clipboard/copy", "clipboard"], ["@webpack/common/ClipboardUtils/copy", "clipboard"],
    ["@webpack/common/showToast", "toast"], ["@webpack/common/Toasts/show", "toast"],
    ["__native/openFile", "files.pick"], ["__native/copy", "clipboard"], ["__native/openUrl", "links"],
    ["__native/toast", "toast"], ["__native/notify", "notify"], ["__native/navigate", "navigate"],
    ["__native/rest", "rest"], ["__native/fetch", "fetch"], ["fetch", "fetch"],
]);

function startup(plugin, imports, warn) {
    const start = plugin.get("start"), required = plugin.get("requires")?.[0] ?? [];
    if (!start || plugin.has("...") || (plugin.has("requires") && required.open !== "[")) return;
    if (required.some(t => t !== "," && !quoted(t))) return;
    const body = start.at(-1);
    const statements = body?.open === "{" ? split(body, ";") : [start.slice(start.indexOf("=>") + 1)];
    for (const row of statements) {
        if (["if", "switch", "throw", "try", "for", "while", "do"].includes(row[0])) break;
        let i = ["const", "let", "var"].includes(row[0]) && row[2] === "=" ? 3 : row[0] === "return" ? 1 : 0;
        if (row[i] === "await") i++;
        if (typeof row[i] !== "string") continue;
        if (row[i] === "globalThis" && row[i + 1] === ".") i += 2;
        let name = imports.get(row[i]) ?? row[i];
        while (row[i + 1] === ".") { name += "/" + row[i + 2]; i += 2; }
        const feature = calls.get(name);
        if (feature && row[i + 1]?.open === "(" && !required.some(t => key(t) === feature))
            warn("missing-requires", 'Add "' + feature + '" to requires or guard the call in start() with hostHas.');
        if (row[0] === "return") break;
    }
}

function unused(options, name, all, warn) {
    const candidates = fields(options);
    for (const list of all) for (let i = 0; i < list.length; i++) {
        if (list[i] === "Settings" && list[i + 2] === "plugins") return;
        if ((list[i] !== name && list[i] !== "settings") || ![".", "?."].includes(list[i + 1])) continue;
        const method = list[i + 2];
        if (!["store", "plain", "use"].includes(method)) continue;
        const next = i + (method === "use" ? 4 : 3);
        if (list[next] === "?." && list[next + 1]?.open === "[") return;
        const access = list[next];
        if (access === "." || access === "?.") candidates.delete(list[next + 1]);
        else if (access?.open === "[" && access.length === 1 && quoted(access[0])) candidates.delete(key(access[0]));
        else if (list[i - 1] === "=" && list[i - 2]?.open === "{") {
            for (const field of fields(list[i - 2]).keys()) {
                if (field === "...") return;
                candidates.delete(field);
            }
        } else return; // the store escapes, or a dynamic key could read any setting
    }
    for (const [id, [definition]] of candidates) {
        if (definition?.open !== "{" || typeof id !== "string" || !/^[\w$-]+$/.test(id)) continue;
        const options = fields(definition);
        if (!options.has("component") && !options.has("onChange") && !options.has("..."))
            warn("unused-setting", 'Check whether "' + id + '" has an effect outside this file or add a handler here.');
    }
}

// An empty list means that nothing was found. When the hints could not be worked out, that is one itself.
// Only a syntax error gives none: the build reports it. parse: for the test.
const unavailable = why => [{ code: "hints-unavailable", message: "The hints are not available for this file: " + why }];
const isSyntaxError = e => Array.isArray(e?.errors) && e.errors.some(x => x?.location);

export function diagnose(source, loader, parse = transformSync) {
    try { return hints(source, loader, parse); }
    catch (e) { return isSyntaxError(e) ? [] : unavailable(String(e?.message ?? e).split("\n")[0]); }
}

// The lists every plugin that comes with Cinder has (tools/plugin_notes.mjs). Without them a user's own plugin runs
// as well, but its page says that it doesn't tell what it does with data.
export function missingNotes(source, loader) {
    let all;
    try { all = groups(source, loader, transformSync); } catch { return []; }   // (diagnose() or the build says why)
    for (const list of all) for (let i = 0; i < list.length; i++) {
        const args = list[i + 1];
        if (list[i] !== "definePlugin" || args?.open !== "(" || args[0]?.open !== "{") continue;
        const plugin = fields(args[0]), missing = FIELDS.filter(f => !plugin.has(f));
        if (missing.length && !plugin.has("...")) return [{ code: "missing-notes",
            message: `Add ${missing.join(" and ")} to definePlugin: what the plugin sends, keeps or weakens, or an empty list. See "Privacy and security notes" in docs/writing-plugins.md.` }];
    }
    return [];
}

function hints(source, loader, parse) {
    let all;
    try { all = groups(source, loader ?? "tsx", parse); }
    catch (e) {
        if (loader || !isSyntaxError(e)) throw e;
        all = groups(source, "ts", parse);
    }
    if (!all.length) return unavailable("its code could not be taken apart.");
    const warnings = new Map(), imports = bindings(all[0]);
    const warn = (code, message) => warnings.set(message, { code, message });
    const patch = () => warn("webpack-patch", "Replace webpack source patches or code finders with a supported Cinder hook or store.");
    for (const list of all) for (let i = 0; i < list.length; i++) {
        const word = list[i], args = list[i + 1];
        if (typeof word !== "string" || args?.open !== "(") continue;
        const imported = list[i - 1] === "." && imports.get(list[i - 2]) === "@webpack" ? "@webpack/" + word : imports.get(word);
        if (/^@webpack\/find(?:Component)?ByCode(?:Lazy)?$/.test(imported)) patch();
        if (args[0]?.open !== "{") continue;
        if (word === "definePluginSettings" || imported === "@api/Settings/definePluginSettings") {
            if (list[i - 1] === "=") unused(args[0], list[i - 2], all, warn);
        } else if (word === "definePlugin") {
            const plugin = fields(args[0]), patches = plugin.get("patches")?.[0];
            if (plugin.has("patches") && !(patches?.open === "[" && !patches.length)) patch();
            const options = plugin.get("options")?.[0];
            if (options?.open === "{") unused(options, "settings", all, warn);
            startup(plugin, imports, warn);
        }
    }
    return [...warnings.values()];
}
