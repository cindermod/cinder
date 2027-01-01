// `document`, for the user's own plugins. Discord's new app has no web page, but many of Vencord's plugins listen for keys
// there, or add a style sheet, beside the thing that they are for, and would stop with that. So listening and style sheets do
// nothing, and everything else throws what it is. The plugin's page names both (js/cinder.js askedFor).
const C = globalThis.__cinder;

const about = name => ({ name, text: `This plugin uses ${name}, a part of Discord's web page. The new app has none.` });
const refuse = name => { throw C.refusal(about(name)); };
const quiet = name => { C.askedFor(about(name)); };
// Has what has has. Anything else of it throws, except what the engine and Cinder look for in everything: it is no promise, no
// element and no list.
const only = (name, has) => new Proxy(Object.freeze(has), {
    get: (t, key) => Object.hasOwn(t, key) ? t[key] : typeof key === "symbol" && key !== Symbol.toPrimitive || ["then", "catch", "$$typeof"].includes(key) ? undefined
        : refuse(typeof key === "symbol" ? name : `${name}.${key}`),
    set: (_, key) => refuse(`${name}.${String(key)}`), ownKeys: () => refuse(name),
});

const styles = new Set();
const element = () => {
    const made = {
        tagName: "STYLE", id: "", textContent: "", innerHTML: "", innerText: "", className: "", dataset: {},
        setAttribute(name, value) { if (name === "id") made.id = String(value); },
        appendChild: node => node, append() { }, remove() { styles.delete(made); },
    };
    return made;
};
const add = node => {
    if (node?.tagName !== "STYLE") refuse("document.head.appendChild");
    quiet("document.head");
    styles.add(node);
    return node;
};
const page = {
    addEventListener() { quiet("document.addEventListener"); }, removeEventListener() { },
    createElement: tag => String(tag).toLowerCase() === "style" ? element() : refuse("document.createElement"),
    // null: what a page says for anything that isn't on it.
    getElementById(id) {
        const found = [...styles].find(s => s.id === String(id)) ?? null;
        if (!found) quiet("document.getElementById");
        return found;
    },
    head: only("document.head", { appendChild: add, append(...nodes) { nodes.forEach(add); }, removeChild(node) { styles.delete(node); return node; } }),
};
const window = { addEventListener() { quiet("window.addEventListener"); }, removeEventListener() { } };
// What of it doesn't throw (tools/plugin-report/facts.mjs)
export const documentHas = Object.keys(page), windowHas = Object.keys(window);

// (configurable: Cinder can start a second time in one process, as some tests do)
for (const [name, value] of Object.entries({ document: only("document", page), ...window })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
