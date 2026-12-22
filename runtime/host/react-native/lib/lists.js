// What plugins add to the rows of Discord's lists, for the features that change one (text.memberRow.js is a
// short example). A list can have thousands of rows, so:
//   - While no running plugin wants anything, a hooked row does one comparison and is Discord's own.
//   - What a plugin adds is an element of its own inside Discord's row. When an answer comes, only that element
//     is drawn again, not the row and not the list.
//   - A row that gets reused for another user or channel has another key, so it never shows the old one's.
//   - Whatever fails, the row is what Discord made.
import { drawn } from "./drawn.js";
import { Parts, words } from "./parts.js";
import { ui } from "./ui.js";

// changed(keys) and started(), as in lib/drawn.js, are for what else a feature changes that React doesn't draw.
export function lists(cinder, { changed = () => { }, started = () => { } } = {}) {
    const watching = new Map();   // key -> the elements that show it
    const open = new Set();
    let reported = false;
    const names = drawn(cinder, keys => { changed(keys); for (const key of keys) for (const look of [...watching.get(key) || []]) look(); },
        { inUse: key => watching.has(key), started: () => { started(); for (const again of [...open]) again(); } });

    // The answer for this key, inside an element of ours. The element is drawn again when it changes.
    function useAnswer(key, ...question) {
        const { React } = ui(cinder);
        const [, redraw] = React.useState(0);
        const answer = names.get(key, ...question);
        const shown = React.useRef();
        shown.current = answer;
        React.useEffect(() => {
            const look = () => { if (names.last(key) !== shown.current) redraw(n => n + 1); };
            if (!watching.has(key)) watching.set(key, new Set());
            const all = watching.get(key);
            all.add(look);
            look();   // it may have come since
            return () => { all.delete(look); if (!all.size && watching.get(key) === all) watching.delete(key); };
        }, [key]);
        return answer;
    }

    // Text of plugins after a name.
    function After({ id, question }) {
        const answer = useAnswer(id, ...question);
        const { h, Boundary } = ui(cinder);
        return answer ? h(Boundary, { key: id }, h(Parts, { cinder, answer })) : null;
    }

    // An element of Discord's that VoiceOver and TalkBack read as one, with a text of its own: it gets what
    // plugins add. say(label, words) makes the new text.
    function Labelled({ id, question, element, say }) {
        const answer = useAnswer(id, ...question);
        const { accessibilityLabel: label } = element.props;
        return answer && typeof label === "string" ? ui(cinder).React.cloneElement(element, { accessibilityLabel: say(label, words(answer)) }) : element;
    }

    function failed() {
        if (!reported) cinder.report("list-row");
        reported = true;
    }

    return {
        names, on: names.on, useAnswer, After, Labelled, failed,
        h: (...args) => ui(cinder).h(...args),

        // Replaces a component that a module exports, with or without memo(). change(tree, props) returns the new
        // tree, or nothing when this isn't what it looks for. It may not use hooks: it doesn't always run.
        // false: the module has no such component.
        component(exports, name, change, wanted = () => names.wanted) {
            const original = cinder.value(exports, name);
            const memo = !!original && typeof original === "object";
            const draw = memo ? cinder.value(original, "type") : original;
            if (typeof draw !== "function" || draw.prototype && draw.prototype.isReactComponent) return false;
            const changed = function (props) {
                const tree = draw.apply(this, arguments);
                if (!wanted()) return tree;
                try { return change(tree, props) || tree; } catch (e) { failed(); return tree; }
            };
            cinder.replace(exports, name, memo ? Object.assign({}, original, { type: changed }) : changed);
            return true;
        },

        // The list that has the rows, a component too. Rows that were drawn while no plugin wanted anything never
        // asked, so when that changes the list starts anew. That is right after a plugin was switched on.
        list(exports, name) {
            const original = cinder.value(exports, name);
            const memo = !!original && typeof original === "object";
            if (!ui(cinder).React || typeof (memo ? cinder.value(original, "type") : original) !== "function") return;
            const List = props => {
                const { React, h } = ui(cinder);
                const [key, again] = React.useState(0);
                React.useEffect(() => {
                    const more = () => again(n => n + 1);
                    open.add(more);
                    return () => { open.delete(more); };
                }, []);
                return h(original, Object.assign({}, props, { key }));
            };
            cinder.replace(exports, name, memo ? Object.assign({}, original, { type: List }) : List);
        },
    };
}

// ---- finding a place in what Discord drew -----------------------------------------------------------------
const isElement = e => !!e && typeof e === "object" && !Array.isArray(e) && !!e.props;

// Finds the first element for which test(props, element) holds, and returns the tree with change(element) in
// its place. undefined when there is none. depth: how many elements it may be inside of.
export function put(cinder, tree, test, change, depth = 6) {
    if (Array.isArray(tree)) {
        for (let i = 0; i < tree.length; i++) {
            const one = put(cinder, tree[i], test, change, depth);
            if (one) return tree.slice(0, i).concat([one], tree.slice(i + 1));
        }
        return undefined;
    }
    if (!isElement(tree)) return undefined;
    if (test(tree.props, tree)) return change(tree);
    const children = depth > 0 ? put(cinder, tree.props.children, test, change, depth - 1) : undefined;
    return children && ui(cinder).React.cloneElement(tree, { children });
}

// The box in which a name is the first of several things: the one whose first child is this. element goes to
// the end of it, first (if any) right behind the name.
export const beside = (cinder, tree, isName, element, first) => put(cinder, tree,
    p => Array.isArray(p.children) && isElement(p.children[0]) && isName(p.children[0].props),
    box => {
        const [name, ...rest] = box.props.children;
        return ui(cinder).React.cloneElement(box, { children: [name, first, ...rest, element].filter(Boolean) });
    });
