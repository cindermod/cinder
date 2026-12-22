// A note above the message box: what a plugin answers to the user's own command or tap, where it can't stand in the chat
// (gateway.inject). It is drawn next to Discord's toasts (lib/bars.js), which are over every screen, so it is only
// there while the box of its chat is.
import { box, onBox, placeBox } from "./lib/composer.js";
import { INSETS, layer, OVERLAY, place } from "./lib/bars.js";
import { Tree } from "./lib/tree.js";
import { ui } from "./lib/ui.js";

const BOX = 60;         // points: the message box, with one line in it
const HIGHEST = 0.4;    // of the screen. More than that scrolls

const styles = ({ space, radii, colors, shadows }) => ({
    area: { position: "absolute", left: 0, right: 0, paddingHorizontal: space.PX_8 },
    note: Object.assign({ borderRadius: radii.md, backgroundColor: colors.BACKGROUND_SURFACE_HIGHEST, overflow: "hidden" }, shadows && shadows.SHADOW_HIGH),
    line: { flexDirection: "row", alignItems: "center", gap: space.PX_16, paddingHorizontal: space.PX_12, paddingVertical: space.PX_8 },
    answer: { paddingHorizontal: space.PX_12, paddingBottom: space.PX_12, gap: space.PX_8 },
    panel: { backgroundColor: colors.BACKGROUND_SURFACE_HIGH },
    grow: { flex: 1 },
});

export default cinder => {
    let answers = [], redraw = () => { }, useStyles;   // answers: { id, channelId, name, tree }, the newest first
    const change = now => { answers = now; redraw({}); };
    const close = gone => { change(answers.filter(a => !gone.includes(a))); for (const a of gone) cinder.post("closed", a.id); };
    const on = { tapped: id => cinder.post("click", id), held: id => cinder.post("click", id, 2), typed() { } };

    // How high the keyboard is, now and later.
    function useKeyboard() {
        const { React, RN } = ui(cinder), { Keyboard } = RN;
        const now = () => { const m = Keyboard && Keyboard.metrics && Keyboard.metrics(); return m ? m.height : 0; };
        const [height, set] = React.useState(now);
        React.useEffect(() => {
            if (!Keyboard) return undefined;
            const all = [["keyboardWillShow", e => set(e.endCoordinates.height)], ["keyboardDidShow", e => set(e.endCoordinates.height)], ["keyboardWillHide", () => set(0)], ["keyboardDidHide", () => set(0)]]
                .map(([name, f]) => Keyboard.addListener(name, f));
            return () => { for (const one of all) one.remove(); };
        }, []);
        return height;
    }

    function Note() {
        const { React, RN, h, part, icon, Boundary } = ui(cinder);
        const [, again] = React.useState();
        if (!useStyles) useStyles = part("createStyles")(styles);
        const style = useStyles(), keyboard = useKeyboard();
        const { bottom } = cinder.value(cinder.find(INSETS), "default")();
        React.useEffect(() => { redraw = again; again({}); return () => { if (redraw === again) redraw = () => { }; }; }, []);
        const here = box(), shown = here ? answers.filter(a => !a.channelId || a.channelId === here.channelId) : [];
        if (!shown.length) return null;
        const Text = part("Text"), Pressable = part("PressableOpacity"), Close = icon("XSmall");
        const button = (label, onPress, say) => h(Pressable, { onPress, accessibilityRole: "button", accessibilityLabel: say, hitSlop: 8 }, h(Text, { variant: "body-sm/semibold", color: "text-link" }, label));
        const cross = (onPress, say) => h(Pressable, { onPress, accessibilityRole: "button", accessibilityLabel: say, hitSlop: 12 }, Close ? h(Close, { size: "sm" }) : h(Text, { variant: "body-md/semibold" }, "\u00d7"));
        const several = shown.length > 1;
        const note = h(RN.View, { style: style.note, accessibilityLiveRegion: "polite" },
            h(RN.View, { style: style.line }, h(RN.View, { style: style.grow }, h(Text, { variant: "body-xs/medium", color: "text-muted" }, "Only you can see this")),
                several ? button("Close all", () => close(shown)) : null,
                several || !shown[0].channelId ? null : button("Copy", () => cinder.post("copy", shown[0].id)), several ? null : cross(() => close(shown), "Close")),
            h(RN.ScrollView, { style: { maxHeight: RN.Dimensions.get("window").height * HIGHEST }, keyboardShouldPersistTaps: "handled" }, shown.map(a => h(RN.View, { key: a.id, style: style.answer },
                h(RN.View, { style: { flexDirection: "row", alignItems: "center", gap: 16 } }, h(RN.View, { style: style.grow }, h(Text, { variant: "body-md/semibold", color: "text-strong", lineClamp: 1 }, a.name)),
                    several && a.channelId ? button("Copy", () => cinder.post("copy", a.id), `Copy the answer of ${a.name}`) : null, several ? cross(() => close([a]), `Close the answer of ${a.name}`) : null),
                h(Boundary, { instead: h(Text, { variant: "body-sm/medium", color: "text-muted" }, "This can't be shown here. You can copy it.") }, a.tree ? h(Tree, { cinder, node: a.tree, on, panel: style.panel }) : null)))));
        return h(cinder.value(cinder.find(OVERLAY), "default") || RN.View, { pointerEvents: "box-none", style: RN.StyleSheet.absoluteFill },
            h(RN.View, { style: [style.area, { bottom: (keyboard || bottom) + BOX }], pointerEvents: "box-none" }, note));
    }
    layer(Note);
    onBox(() => { if (answers.length) redraw({}); });

    let placed = false;
    return {
        late: true,   // the message box comes with the first chat
        several: true,
        module(exports, { path }) {
            placed = place(cinder, exports, path) || placed;
            if (placeBox(cinder, exports, path) && placed) cinder.ready();
        },
        on: {
            show(id, channelId, name, tree) { change([{ id, channelId, name, tree }].concat(answers.filter(a => a.id !== id))); },
            tree(id, tree) { change(answers.map(a => a.id === id ? Object.assign({}, a, { tree }) : a)); },
            hide(id) { change(answers.filter(a => a.id !== id)); },
        },
    };
};
