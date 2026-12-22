// The column of servers. It is a list that places everything by its size, and finds what was touched by where the
// finger is, so elements of plugins have to be part of the list: "above" as its header, and "in" below the
// line between the chats and the servers. useGuildsBarProps() makes what the list gets.
import { slots } from "./lib/slot.js";
import { ui } from "./lib/ui.js";

const PATH = "modules/guilds_bar/native/hooks/useGuildsBarProps.tsx";
const SECTIONS = "modules/guilds_bar/native/GuildsBarConstants.tsx";
const GUESS = 24;   // until it has been drawn once and its height is known
const NARROW = { position: "absolute", top: 0, left: 4, right: 4, alignItems: "center" };   // the column is 72 wide

export default cinder => {
    const slot = slots(cinder);
    const heights = new Map();   // "above", "in" -> what it takes
    let redraw = () => { };

    // Lies in the space the list gives it, and says when it needs another.
    function Place({ name }) {
        const { h } = ui(cinder);
        return h(slot.Slot, { name, style: NARROW, onLayout({ nativeEvent: { layout } }) {
            const height = Math.ceil(layout.height);
            if (heights.get(name) === height) return;
            heights.set(name, height);
            redraw();
        } });
    }

    function add(props, above, inside) {
        const data = props && props.listDataProps;
        const { SEPARATOR } = cinder.value(cinder.find(SECTIONS), "FastListRenderSections") || {};
        if (!data || typeof data.renderItem !== "function" || typeof data.itemSize !== "function" || data.renderHeader) throw Error("another list");
        const { h, RN } = ui(cinder);
        const more = {};
        if (above) Object.assign(more, { headerSize: above, renderHeader: () => h(Place, { name: "above" }) });
        if (inside && SEPARATOR !== undefined) Object.assign(more, {
            itemSize: (section, item) => data.itemSize(section, item) + (section === SEPARATOR ? inside : 0),
            renderItem: (section, item) => section !== SEPARATOR ? data.renderItem(section, item)
                : h(RN.View, null, data.renderItem(section, item), h(RN.View, { style: { height: inside } }, h(Place, { name: "in" }))),
        });
        return Object.assign({}, props, { listDataProps: Object.assign({}, data, more) });
    }

    return {
        late: true,
        on: slot.on,
        module(exports, { path }) {
            if (path !== PATH) return;
            const original = cinder.value(exports, "default");
            if (typeof original !== "function" || !ui(cinder).React) return cinder.missing();
            let failed = false;
            cinder.replace(exports, "default", function () {
                const props = original.apply(this, arguments);
                const { React } = ui(cinder);
                const [, again] = React.useState(0);
                React.useEffect(() => { redraw = () => again(n => n + 1); }, []);
                const size = name => slot.useTree(name, true) ? heights.get(name) || GUESS : 0;
                const above = size("above"), inside = size("in");
                // The list places everything again when it gets other props, so they only change when they must.
                return React.useMemo(() => {
                    if (failed || !above && !inside) return props;
                    try { return add(props, above, inside); } catch (e) { failed = true; cinder.report("server-list"); return props; }
                }, [props && props.listProps, props && props.listDataProps, above, inside]);
            });
            cinder.ready();
        },
    };
};
