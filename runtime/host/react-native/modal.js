// A plugin's window as a sheet from the bottom, like Discord's own: it scrolls, and closes with a swipe down
// or a tap next to it. A second one opens over the first.
import { ui } from "./lib/ui.js";
import { Tree } from "./lib/tree.js";

const NEEDED = ["ActionSheet", "Text", "PressableOpacity", "sheets", "createStyles", "tokens"];
const name = key => `CINDER-MODAL-${key}`;
const AGAIN = 500, TRIES = 60;   // ms and times: right after a start Discord hasn't loaded what shows a sheet

export default cinder => {
    const open = new Map();   // key -> { tree, redraw }
    let useStyles;
    // One window is over, and only that one: another may have opened with its key since.
    const over = (key, modal) => { if (modal && open.get(key) === modal && open.delete(key)) cinder.post("closed", key); };
    const on = { tapped: id => cinder.post("tapped", id), held: id => cinder.post("held", id), typed: (id, text) => cinder.post("typed", id, text) };

    function Modal({ id }) {
        const { React, h, part, Boundary } = ui(cinder);
        const [, redraw] = React.useState();
        const { panel } = useStyles();
        const modal = open.get(id);
        React.useEffect(() => {
            if (modal) modal.redraw = () => redraw({});
            return () => over(id, modal);   // however it closed
        }, []);
        return h(part("ActionSheet"), null, modal && modal.tree ? h(Boundary, null, h(Tree, { cinder, node: modal.tree, on, panel })) : null);
    }

    function show(key, modal) {
        if (open.get(key) !== modal) return;   // closed meanwhile
        const { part, open: sheet } = ui(cinder);
        const missing = NEEDED.filter(p => !part(p));
        if (missing.length && ++modal.tries < TRIES) return void setTimeout(() => show(key, modal), AGAIN);
        try {
            if (missing.length) throw Error("missing");
            if (!useStyles) useStyles = part("createStyles")({ panel: { backgroundColor: part("tokens").colors.BACKGROUND_SURFACE_HIGH } });
            sheet(name(key), Modal, { id: key });
            modal.shown = true;
        } catch (e) { cinder.report("modal"); over(key, modal); }   // often in a timer, where nobody else catches it
    }

    return {
        module(exports, { path }) {
            // Discord's text is there as soon as there is a screen; the other parts are loaded when needed.
            if (path === "design/components/Text/native/Text.tsx") cinder.ready();
        },
        on: {
            open(key, tree) {
                const modal = { tree: tidy(tree), redraw() { }, tries: 0 };
                open.set(key, modal);
                show(key, modal);
            },
            tree(key, tree) {
                const modal = open.get(key);
                if (!modal) return;
                modal.tree = tidy(tree);
                modal.redraw();
            },
            close(key) {
                const modal = open.get(key);
                if (!modal) return;
                if (!modal.shown) return over(key, modal);
                ui(cinder).close(name(key));
                // The sheet says so itself when it goes. This is for one that never came.
                setTimeout(() => over(key, modal), 1000);
            },
        },
    };
};

// The outer boxes are the desktop window: its width, its frame and its background. The sheet has its own.
function tidy(tree) {
    let node = tree;
    for (let i = 0; i < 2 && node && node.t === "div"; i++) {
        const { w, h, maxh, bg, radius, clip, scroll, ...st } = node.st || {};
        const rest = Object.assign({}, node, { st });
        if (!node.c || node.c.length !== 1 || node.click) return rest;
        node = node.c[0].t === "div" && !Object.keys(st).length ? node.c[0] : (i = 2, rest);
    }
    return node;
}
