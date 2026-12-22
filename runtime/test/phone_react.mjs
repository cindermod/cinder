// A small React for the fake phone (phone.mjs), enough for what runs in Discord's React Native client:
// function and class components, hooks, error boundaries, fragments. Not for style.
//
//   const root = mount(element)      renders it. root.render() draws what changed since.
//   root.tree()                      the host elements: { type, key, props, children } and strings. It is
//                                    rendered again first if any state changed.
//   root.all(type), root.text()      every host element of a type; all text
//   root.unmount()                   effects are cleaned up
// Components are functions or classes; a host element's type is a string.
// It is strict where a mistake would go unnoticed: props are frozen, and a component must call the same
// number of hooks each time.
const ELEMENT = Symbol.for("react.element");
const Fragment = Symbol.for("react.fragment");
const MEMO = Symbol.for("react.memo");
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
    memo: (type, compare = null) => ({ $$typeof: MEMO, type, compare }),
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

// As React does it, a component is only drawn again when its state changed or it gets other props: the very
// same element, or with memo() equal props, leaves it as it is. So a test can count what is drawn again.
const equal = (a, b) => { const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every(k => Object.is(a[k], b[k])); };

export function mount(top) {
    const root = { dirty: true, effects: [] };
    // What a component keeps: { type, hooks, element, out, kids: place -> the components in it, up }
    const all = { kids: new Map(), up: null, out: [] };
    let gone = false;

    function touch(it) {
        it.dirty = root.dirty = true;
        for (let up = it.up; up; up = up.up) up.below = true;
    }
    const clean = it => { for (const kid of it.kids.values()) clean(kid); for (const h of it.hooks ?? []) h.clean?.(); };

    // Draws it anew, with everything in it that changed.
    function run(it) {
        it.dirty = it.below = false;
        const before = it.kids;
        const fill = make => {
            it.kids = new Map();
            it.old = before;
            it.out = draw(make(), "", it);
            for (const [place, kid] of before) if (it.kids.get(place) !== kid) clean(kid);
        };
        const { type, element: { props } } = it;
        if (type.prototype?.isReactComponent) {
            it.instance ??= new type(props);
            it.instance.props = props;
            guard(it, () => fill(() => it.instance.render()));
            return;
        }
        fill(() => {
            const outer = current;
            current = { hooks: it.hooks, at: 0, first: it.first, root: { effects: root.effects, set dirty(v) { touch(it); } } };
            try {
                const out = type(props);
                if (!it.first && current.at !== it.hooks.length) throw Error("fewer hooks than the last time");
                return out;
            } finally { current = outer; it.first = false; }
        });
    }
    function guard(it, f) {
        try { f(); } catch (error) {
            const derive = it.type?.getDerivedStateFromError;
            if (!derive || it.failing) throw error;
            it.instance.state = { ...it.instance.state, ...derive(error) };
            it.instance.componentDidCatch?.(error);
            it.failing = true;
            try { run(it); } finally { it.failing = false; }
        }
    }
    // Only what changed inside of it.
    function look(it) {
        it.below = false;
        guard(it, () => { for (const kid of [...it.kids.values()]) if (kid.dirty) run(kid); else if (kid.below) look(kid); });
    }

    function component(element, place, up) {
        const memo = element.type.$$typeof === MEMO;
        const type = memo ? element.type.type : element.type;
        const old = up.old?.get(place);
        const it = old && old.type === type ? old : { type, hooks: [], kids: new Map(), first: true, dirty: true };
        it.up = up;
        up.kids.set(place, it);
        const same = it.element && (it.element.props === element.props || memo && (element.type.compare ?? equal)(it.element.props, element.props));
        if (!same) it.element = element;
        if (!same || it.dirty) run(it); else if (it.below) look(it);
        return [{ it }];
    }
    function draw(node, place, up) {
        if (!present(node)) return [];
        if (typeof node === "string" || typeof node === "number") return [String(node)];
        if (Array.isArray(node)) return node.flatMap((n, i) => draw(n, `${place}.${n?.key ?? i}`, up));
        if (!isElement(node)) throw Error(`not something React draws: ${Object.prototype.toString.call(node)}`);
        const { type, key, props } = node;
        const memo = type?.$$typeof === MEMO, inner = memo ? type.type : type;
        const here = `${place}<${typeof inner === "function" ? inner.name : String(inner)}:${key ?? ""}>`;
        if (type === Fragment) return draw(props.children, here, up);
        if (typeof inner === "function") return component(node, `${here}${memo ? "memo" : ""}`, up);
        if (typeof type !== "string") throw Error(`element type ${typeof type}`);
        const { children, ...rest } = props;
        return [{ type, key, props: rest, children: draw(children, here, up) }];
    }
    const flatten = nodes => nodes.flatMap(n => typeof n === "string" ? [n] : n.it ? flatten(n.it.out) : [{ ...n, children: flatten(n.children) }]);
    function render() {
        for (let i = 0; root.dirty && !gone; i++) {
            if (i > 50) throw Error("renders without end");
            root.dirty = false;
            if (i === 0 && !all.drawn) { all.drawn = true; all.out = draw(top, "", all); } else look(all);
            for (const f of root.effects.splice(0)) f();
        }
    }
    const walk = (nodes, f) => { for (const n of nodes) if (typeof n === "object") { f(n); walk(n.children, f); } };
    const self = {
        render,
        tree() { render(); return flatten(all.out); },
        all(type) { const out = []; walk(self.tree(), n => { if (n.type === type) out.push(n); }); return out; },
        text(nodes = self.tree()) { return nodes.map(n => typeof n === "string" ? n : self.text(n.children)).filter(Boolean).join("|"); },
        unmount() { if (!gone) { gone = true; clean(all); all.kids = new Map(); } },
    };
    render();
    return self;
}
