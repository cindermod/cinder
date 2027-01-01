// What a plugin of the user's gets for a part of Vencord's that Cinder doesn't have (core/stand_ins.h makes the import), so
// that the rest of the plugin can run. It is there to be named, not to be used: it never answers for the missing part.
// - Used as a component it draws nothing.
// - Calling it, new, making a text or a number of it, going through it, writing into it and JSON throw "This plugin uses
//   Vencord's ColorPicker, which Cinder doesn't have.": so it can't get into a message, a request, a file or a setting.
// - Reading something of it gives a stand-in again while the plugin's files load, because files do that at their top. Later
//   that is a question ("is it muted?", `type === Types.REPLY`), and no answer is better than a wrong one: it throws too. Only
//   what looks like a component's name can still be read, for <Missing.Item />.
// - Adding and removing a listener does nothing: nothing ever changes.
// What it can't know: `if (thing)` is true for it, and comparing it with === is false.
const C = globalThis.__cinder;

const QUIET = new Set(["addChangeListener", "removeChangeListener", "addReactChangeListener", "removeReactChangeListener", "enableStyle", "disableStyle"]);
// A promise, a function or an element would have these, and Cinder and the engine look for them: it is none of it.
const NOT = new Set(["then", "catch", "finally", "$$typeof", "cinderIcon", "displayName", "$$vencordGetWrappedComponent"]);
const ASKS = new Set([Symbol.toPrimitive, Symbol.iterator, Symbol.asyncIterator, Symbol.hasInstance]);
const DEEP = 12;   // `while (node.parent) node = node.parent` has to end
const MOST = 5000;
const isComponent = name => /^[A-Z]\w*[a-z]/.test(name);

// What another plugin is called, by its folder: isPluginEnabled(OtherPlugin.name) has an answer, whether Cinder has that plugin or not.
const nameOf = folder => C.plugins.find(p => p.name.toLowerCase() === folder.toLowerCase())?.name ?? folder;

// it: { file, name, words, top }. name: for the plugin's page, words: what the sentence calls it, top: "" or "<module> <name>".
function make(it, all, depth = 0) {
    const refuse = () => { throw C.refusal(it); };
    const quiet = () => { C.askedFor(it); };
    const part = (key, plain) => {
        const name = `${it.name}.${key}`, id = `${it.id}.${key}`;
        if (all.has(id)) return all.get(id);
        if (depth >= DEEP || all.size >= MOST) return refuse();
        const long = !/^[\w$]+$/.test(key) || name.length > 48 || plain;
        return make({ ...it, folder: undefined, id, ...(long ? {} : { name, words: `${it.words}.${key}` }) }, all, depth + 1);
    };
    const made = new Proxy(function () { }, {
        get(_, key) {
            if (typeof key === "symbol") return ASKS.has(key) ? refuse : undefined;
            if (key === "name" && it.folder) return nameOf(it.folder);
            if (NOT.has(key)) return undefined;
            if (QUIET.has(key)) return quiet;
            if (key === "toJSON") return refuse;
            return C.loadingUser(it) || isComponent(key) ? part(key, key === "prototype") : refuse();
        },
        // getUserSettingLazy() and its like stand at the top of a file and only say what will be needed.
        apply: QUIET.has(it.name) ? quiet : () => it.name.endsWith("Lazy") && C.loadingUser(it) ? part("()", true) : refuse(),
        construct: refuse, set: refuse, has: refuse, deleteProperty: refuse, defineProperty: refuse, ownKeys: refuse, getOwnPropertyDescriptor: refuse, setPrototypeOf: refuse,
    });
    C.newPart(made, it);
    all.set(it.id, made);
    return made;
}

const files = new Map();   // the plugin's main file, as the engine calls it -> its stand-ins: the same one for the same thing
const standInsOf = file => files.get(file) ?? files.set(file, new Map()).get(file);
/** What a finder of "@webpack" gives for something in Discord's web code. id: what it looked for, name: the same in a word, if it has one. */
export function missingFind(file, id, name) {
    const all = standInsOf(file), plain = /^[\w$]{1,40}$/.test(name ?? "");
    return all.get(id) ?? make({ file, id, name: plain ? name : "(something)", words: `${plain ? name : "something"} of Discord's web code` }, all);
}

/** The stand-ins for what a plugin's file imports from a module: missingPart(file, "@webpack/common")("ColorPicker"). */
export function missingPart(file, from) {
    const all = standInsOf(file), plugin = /^@(?:\w*plugins)\/([^/]+)/.exec(from)?.[1];
    const tail = from.replace(/\.js$/, "").split("/").at(-1);
    return name => {
        const id = `${from} ${name}`;
        if (all.has(id)) return all.get(id);
        const own = name === "default" ? tail : name;
        return make({
            file, id, folder: plugin && name === "default" && from.split("/").length === 2 ? plugin.split(".")[0] : undefined, name: plugin ? `${plugin}/${own}` : own,
            words: from === "~plugins" ? "Vencord's list of its plugins" : plugin ? `code of another plugin (${plugin}: ${own})` : `Vencord's ${own}`,
        }, all);
    };
}
/** The same for a module of Node's or Electron's: missingNode(file, "node:fs", why)("readFile"). why: core/user_plugins.h node_module(). */
export function missingNode(file, from, why) {
    const all = standInsOf(file), of = from.replace(/^node:/, "");
    return name => {
        const id = `${of} ${name}`, own = name === "default" ? of : `${of}.${name}`;
        return all.get(id) ?? make({ file, id, name: own, text: why.replace(/"[^"]+"(?=, which Cinder doesn't have)/, own) }, all);
    };
}
