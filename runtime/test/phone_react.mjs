// A small React for the fake phone (phone.mjs), enough for what runs in Discord's React Native client:
// function and class components, hooks, error boundaries, fragments. Not for performance or for style.
//
//   const root = mount(element)      renders it
//   root.tree()                      the host elements: { type, key, props, children } and strings. It is
//                                    rendered again first if any state changed.
//   root.all(type), root.text()      every host element of a type; all text
//   root.unmount()                   effects are cleaned up
// Components are functions or classes; a host element's type is a string.
// It is strict where a mistake would go unnoticed: props are frozen, and a component must call the same
// number of hooks each time.
const ELEMENT = Symbol.for("react.element");
const Fragment = Symbol.for("react.fragment");
const flat = c => Array.isArray(c) ? c.flatMap(flat) : [c];
const present = c => c !== null && c !== undefined && typeof c !== "boolean";

export const isElement = e => !!e && e.$$typeof === ELEMENT;
const element = (type, key, props) => {
    if (type === undefined || type === null) throw Error("element type is undefined");
    return Object.freeze({ $$typeof: ELEMENT, type, key, props: Object.freeze(props) });
};
function createElement(type, config, ...children) {
    const { key = null, ...props } = config ?? {};
    if (children.length) props.children = children.length === 1 ? children[0] : children;
    return element(type, key === null || key === undefined ? null : String(key), props);
}
function cloneElement(e, config, ...children) {
    const { key = e.key, ...props } = config ?? {};
    const all = { ...e.props, ...props };
    if (children.length) all.children = children.length === 1 ? children[0] : children;
    return element(e.type, key, all);
}

let current = null;   // { hooks, at, first, root }
function hook(make) {
    if (!current) throw Error("a hook outside a component");
    const { hooks, first } = current, i = current.at++;
    if (first) hooks.push(make());
    else if (i >= hooks.length) throw Error("more hooks than the last time");
    return hooks[i];
}
const changed = (a, b) => !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));

function Component(props) { this.props = props; }
Component.prototype.isReactComponent = {};

export const React = {
    createElement, cloneElement, Fragment, Component, version: "19.0.0",
    useState(initial) {
        const { root } = current;
        const h = hook(() => {
            const h = { value: typeof initial === "function" ? initial() : initial };
            h.set = v => { const next = typeof v === "function" ? v(h.value) : v; if (!Object.is(next, h.value)) { h.value = next; root.dirty = true; } };
            return h;
        });
        return [h.value, h.set];
    },
    useRef(value) { return hook(() => ({ current: value })); },
    useEffect(run, deps) {
        const { root } = current;
        const h = hook(() => ({}));
        if (changed(h.deps, deps)) { h.deps = deps; root.effects.push(() => { h.clean?.(); h.clean = run() || undefined; }); }
    },
    useMemo(make, deps) {
        const h = hook(() => ({}));
        if (changed(h.deps, deps)) { h.deps = deps; h.value = make(); }
        return h.value;
    },
    useCallback: (f, deps) => React.useMemo(() => f, deps),
    useLayoutEffect: (run, deps) => React.useEffect(run, deps),
    useImperativeHandle(ref, make, deps) { React.useEffect(() => { if (ref) ref.current = make(); }, deps); },
    // Its value is for everything drawn inside, as long as only one is on screen.
    createContext(value) {
        const context = { value };
        context.Provider = ({ value, children }) => { context.value = value; return children; };
        return context;
    },
    useContext: context => { hook(() => ({})); return context.value; },
};
export const jsxRuntime = {
    Fragment,
    jsx: (type, props, key) => element(type, key === undefined ? null : String(key), { ...props }),
    jsxs: (type, props, key) => element(type, key === undefined ? null : String(key), { ...props }),
};

export function mount(top) {
    const root = { dirty: true, effects: [] };
    let states = new Map(), seen, result, gone = false;   // place -> what a component keeps

    function component(e, place) {
        const old = states.get(place);
        const it = old && old.type === e.type ? old : { type: e.type, hooks: [] };
        if (it !== old) { if (old) clean(old); it.first = true; }
        states.set(place, it);
        seen.add(place);
        if (e.type.prototype?.isReactComponent) {
            it.instance ??= new e.type(e.props);
            it.instance.props = e.props;
            try { return draw(it.instance.render(), `${place}/`); } catch (error) {
                const derive = e.type.getDerivedStateFromError;
                if (!derive) throw error;
                it.instance.state = { ...it.instance.state, ...derive(error) };
                it.instance.componentDidCatch?.(error);
                return draw(it.instance.render(), `${place}/failed`);
            }
        }
        const before = current;
        current = { hooks: it.hooks, at: 0, first: it.first, root };
        let out;
        try {
            out = e.type(e.props);
            if (!it.first && current.at !== it.hooks.length) throw Error("fewer hooks than the last time");
        } finally { current = before; }
        it.first = false;
        return draw(out, `${place}/`);
    }
    function draw(node, place) {
        if (!present(node)) return [];
        if (typeof node === "string" || typeof node === "number") return [String(node)];
        if (Array.isArray(node)) return node.flatMap((n, i) => draw(n, `${place}.${n?.key ?? i}`));
        if (!isElement(node)) throw Error(`not something React draws: ${Object.prototype.toString.call(node)}`);
        const { type, key, props } = node;
        const here = `${place}<${typeof type === "function" ? type.name : String(type)}:${key ?? ""}>`;
        if (type === Fragment) return draw(props.children, here);
        if (typeof type === "function") return component(node, here);
        if (type?.$$typeof === Symbol.for("react.memo")) return component({ ...node, type: type.type }, `${here}memo`);
        if (typeof type !== "string") throw Error(`element type ${typeof type}`);
        const { children, ...rest } = props;
        return [{ type, key, props: rest, children: draw(children, here) }];
    }
    const clean = it => { for (const h of it.hooks) h.clean?.(); };
    function render() {
        for (let i = 0; root.dirty && !gone; i++) {
            if (i > 50) throw Error("renders without end");
            root.dirty = false;
            seen = new Set();
            result = draw(top, "");
            for (const [place, it] of [...states]) if (!seen.has(place)) { states.delete(place); clean(it); }
            for (const f of root.effects.splice(0)) f();
        }
        return result;
    }
    const walk = (nodes, f) => { for (const n of nodes) if (typeof n === "object") { f(n); walk(n.children, f); } };
    const self = {
        tree: render,
        all(type) { const out = []; walk(render(), n => { if (n.type === type) out.push(n); }); return out; },
        text(nodes = render()) { return nodes.map(n => typeof n === "string" ? n : self.text(n.children)).filter(Boolean).join("|"); },
        unmount() { if (!gone) { gone = true; for (const it of states.values()) clean(it); states = new Map(); } },
    };
    render();
    return self;
}
