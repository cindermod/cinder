// A plugin's window as a sheet from the bottom, like Discord's own: it scrolls, and closes with a swipe down
// or a tap next to it. A second one opens over the first.
import { ui } from "./lib/ui.js";
import { Tree } from "./lib/tree.js";

const NEEDED = ["ActionSheet", "Text", "PressableOpacity", "sheets", "createStyles", "tokens"];
const name = key => `CINDER-MODAL-${key}`;

export default cinder => {
    const open = new Map();   // key -> { tree, redraw }
    let useStyles;
    const over = key => { if (open.delete(key)) cinder.post("closed", key); };
    const on = { tapped: id => cinder.post("tapped", id), held: id => cinder.post("held", id), typed: (id, text) => cinder.post("typed", id, text) };

    function Modal({ id }) {
        const { React, h, part, Boundary } = ui(cinder);
        const [, redraw] = React.useState();
        const { panel } = useStyles();
        const modal = open.get(id);
        React.useEffect(() => {
            if (modal) modal.redraw = () => redraw({});
            // However it closed. The next one with the same key may be there already.
            return () => { if (open.get(id) === modal) over(id); };
        }, []);
        return h(part("ActionSheet"), null, modal && modal.tree ? h(Boundary, null, h(Tree, { cinder, node: modal.tree, on, panel })) : null);
    }

    return {
        module(exports, { path }) {
            // Discord's text is there as soon as there is a screen; the other parts are loaded when needed.
            if (path === "design/components/Text/native/Text.tsx") cinder.ready();
        },
        on: {
            open(key, tree) {
                const { part, open: show } = ui(cinder);
                open.set(key, { tree: tidy(tree), redraw() { } });
                try {
                    const missing = NEEDED.filter(p => !part(p));
                    if (missing.length) throw Error(`no ${missing}`);
                    if (!useStyles) useStyles = part("createStyles")({ panel: { backgroundColor: part("tokens").colors.BACKGROUND_SURFACE_HIGH } });
                    show(name(key), Modal, { id: key });
                } catch (e) { over(key); throw e; }
            },
            tree(key, tree) {
                const modal = open.get(key);
                if (!modal) return;
                modal.tree = tidy(tree);
                modal.redraw();
            },
            close(key) {
                if (!open.has(key)) return;
                ui(cinder).close(name(key));
                // The sheet says so itself when it goes. This is for one that never came.
                setTimeout(() => over(key), 1000);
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
