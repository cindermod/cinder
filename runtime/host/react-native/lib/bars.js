// Bars at the top of the screen that can be tapped: notices and notifications. Discord has none that
// others can fill (its toasts can't be tapped), so they are drawn next to Discord's toasts, which are on
// every screen: components_native/MainShared draws AppToastContainer once.
import { ui } from "./ui.js";

const CONTAINER = "modules/toast/native/AppToastContainer.tsx";
export const INSETS = "modules/safe_area/useSafeAreaInsets.native.tsx";
export const OVERLAY = "design/void/OverlayView/native/OverlayView.tsx";
const layers = [];   // components that others draw over every screen (answer.js)
export const layer = Component => { layers.push(Component); };
let bars = [], redraw = () => { }, useStyles, seen = false;

// { id, text, title?, button?, tapped(), closed(), icon?, seconds? }
export function show(bar) {
    hide(bar.id);
    bars = bars.concat(bar);
    redraw({});
    if (bar.seconds) setTimeout(() => { if (bars.includes(bar)) { hide(bar.id); bar.closed(); } }, bar.seconds * 1000);
}
export function hide(id) {
    bars = bars.filter(b => b.id !== id);
    redraw({});
}

// Colours are Discord's tokens, so that the bars follow the theme.
const styles = ({ space, radii, colors, shadows }) => ({
    area: { position: "absolute", left: 0, right: 0, paddingHorizontal: space.PX_8, gap: space.PX_8 },
    bar: Object.assign({ flexDirection: "row", alignItems: "center", gap: space.PX_12, padding: space.PX_12, borderRadius: radii.md, backgroundColor: colors.BACKGROUND_SURFACE_HIGHEST }, shadows && shadows.SHADOW_HIGH),
    text: { flex: 1 },
});

function Bar({ cinder, bar, style }) {
    const { h, part, RN, icon } = ui(cinder);
    const Text = part("Text"), Pressable = part("PressableOpacity"), Close = icon("XSmall");
    const over = how => () => { if (how !== "tapped" || !bar.stays) hide(bar.id); bar[how](); };
    return h(Pressable, { style: style.bar, onPress: bar.button ? undefined : over("tapped"), accessibilityRole: "alert" },
        h(RN.View, { style: style.text },
            bar.title ? h(Text, { variant: "body-md/semibold", color: "text-strong", lineClamp: 1 }, bar.title) : null,
            h(Text, { variant: "body-sm/medium", color: "text-default", lineClamp: 4 }, bar.text)),
        bar.button ? h(Pressable, { onPress: over("tapped"), accessibilityRole: "button" }, h(Text, { variant: "body-sm/semibold", color: "text-link" }, bar.button)) : null,
        h(Pressable, { onPress: over("closed"), accessibilityRole: "button", accessibilityLabel: "Dismiss", hitSlop: 12 }, Close ? h(Close, { size: "sm" }) : h(Text, { variant: "body-md/semibold" }, "×")));
}

function Bars({ cinder }) {
    const { React, RN, h, Boundary } = ui(cinder);
    const [, again] = React.useState();
    const style = useStyles();
    const { top } = cinder.value(cinder.find(INSETS), "default")();
    React.useEffect(() => { redraw = again; again({}); return () => { if (redraw === again) redraw = () => { }; }; }, []);
    if (!bars.length) return null;
    const area = h(RN.View, { style: [style.area, { top }], pointerEvents: "box-none" }, bars.map(bar => h(Boundary, { key: bar.id }, h(Bar, { cinder, bar, style }))));
    return h(cinder.value(cinder.find(OVERLAY), "default") || RN.View, { pointerEvents: "box-none", style: RN.StyleSheet.absoluteFill }, area);
}

// For a feature's module(): hooks the container, once for both features. True when it is there.
export function place(cinder, exports, path) {
    if (path !== CONTAINER) return false;
    const Original = cinder.value(exports, "default");
    if (typeof Original !== "function") return false;
    if (seen) return true;
    seen = true;
    cinder.replace(exports, "default", function (props) {
        const own = Original(props);
        try {
            const { React, h, part, Boundary } = ui(cinder);
            if (!useStyles) useStyles = part("createStyles")(styles(part("tokens")));
            return h(React.Fragment, null, own, h(Boundary, { key: "CINDER" }, h(Bars, { cinder })), layers.map((L, i) => h(Boundary, { key: `CINDER-${i}` }, h(L, { cinder }))));
        } catch (e) { cinder.report("bars"); return own; }
    });
    return true;
}
