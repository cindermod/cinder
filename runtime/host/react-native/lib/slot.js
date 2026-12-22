// A place for elements of plugins (features/lib/slot.js) in Discord's React Native client.
//   const slot = slots(cinder);
//   return { module(...) { ...put h(slot.Slot, { name: "above" }) somewhere... }, on: slot.on };
// It draws nothing while the place is empty, and only itself again when a plugin changes it.
import { ui } from "./ui.js";
import { Tree } from "./tree.js";

export function slots(cinder) {
    const trees = new Map(), watching = new Map();   // name -> tree; name -> what draws it again
    const on = {
        tapped: id => cinder.post("click", id),
        held: id => cinder.post("click", id, 2),
        typed: (id, text) => cinder.post("input", id, text),
    };
    let useStyles;

    // The tree of a place, inside a component of ours or Discord's. null: empty.
    function useTree(name) {
        const { React } = ui(cinder);
        const [, redraw] = React.useState(0);
        const shown = trees.get(name) || null;
        const drawn = React.useRef();
        drawn.current = shown;
        React.useEffect(() => {
            const look = () => { if ((trees.get(name) || null) !== drawn.current) redraw(n => n + 1); };
            if (!watching.has(name)) watching.set(name, new Set());
            watching.get(name).add(look);
            look();
            return () => { watching.get(name).delete(look); };
        }, [name]);
        return shown;
    }

    // style, onLayout: of the box around it
    function Slot({ name, style, onLayout }) {
        const node = useTree(name);
        const { h, part, RN, Boundary } = ui(cinder);
        if (!useStyles) useStyles = part("createStyles")({ panel: { backgroundColor: part("tokens").colors.BACKGROUND_SURFACE_HIGH } });
        const { panel } = useStyles();
        return node ? h(RN.View, { style, onLayout }, h(Boundary, null, h(Tree, { cinder, node, on, panel }))) : null;
    }

    return {
        Slot, useTree,
        on: {
            set(name, tree) {
                if (tree) trees.set(name, tree); else trees.delete(name);
                for (const look of [...watching.get(name) || []]) look();
            },
        },
    };
}
