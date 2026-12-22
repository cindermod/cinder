// Plugins' buttons right of Discord's own at the left of the message box. See features/slot.chatbar.js.
//
// They are Discord's button (ChatInputActionButton), so size and colours are those of the ones next to them.
import { Picture } from "./lib/picture.js";
import { ui } from "./lib/ui.js";

const BUTTONS = "modules/chat_input/native/action_buttons/";
const WIDTH = 132;   // three of them; more can be reached by swiping, so that room for the text is left

export default cinder => {
    let buttons = [];
    const drawn = new Set();   // what redraws each message box on screen
    const actionButton = () => cinder.value(cinder.find(`${BUTTONS}ChatInputActionButton.tsx`), "default");

    // The icon as Discord's button wants it: a component that is given a style.
    const Letters = ({ label, style }) => { const { h, part } = ui(cinder); return h(part("Text"), { variant: "body-sm/semibold", color: "text-subtle", style }, label.slice(0, 2)); };
    const iconOf = ({ icon, label }) => ({ style }) => {
        const { h, part } = ui(cinder), letters = h(Letters, { label });
        const { colors } = part("tokens"), tint = [].concat(style).filter(Boolean).map(s => s.tintColor).filter(Boolean).pop();
        return icon ? h(Picture, { cinder, icon, size: 20, plain: tint || colors.INTERACTIVE_ICON_DEFAULT, or: letters }) : letters;
    };
    const icons = new Map();   // the same component for the same icon, or React would make it anew each time
    const component = button => {
        const key = JSON.stringify([button.icon, button.label]);
        if (!icons.has(key)) { if (icons.size > 100) icons.clear(); icons.set(key, iconOf(button)); }
        return icons.get(key);
    };

    function Buttons() {
        const { RN, h, Boundary } = ui(cinder), Button = actionButton();
        // Discord's button knows no long press, so ours is around it and takes the touches.
        const all = buttons.map((b, i) => h(Boundary, { key: i }, h(RN.Pressable, {
            accessibilityRole: "button", accessibilityLabel: b.label,
            onPress: () => cinder.post("click", b.id, 0), onLongPress: () => cinder.post("click", b.id, 2),
        }, h(RN.View, { pointerEvents: "none" }, h(Button, { IconComponent: component(b), accessible: false })))));
        const row = { flexDirection: "row", alignItems: "center" };
        return buttons.length <= 3 ? h(RN.View, { style: row }, all)
            : h(RN.ScrollView, { horizontal: true, showsHorizontalScrollIndicator: false, keyboardShouldPersistTaps: "always", style: { maxWidth: WIDTH, flexGrow: 0 }, contentContainerStyle: row }, all);
    }

    return {
        late: true,   // with the first chat that opens
        module(exports, { path }) {
            if (path !== `${BUTTONS}ChatInputActions.tsx`) return;
            const Original = cinder.value(exports, "default");
            const kind = Original && typeof Original === "object" ? cinder.value(Original, "type") : Original;   // memo()
            if (typeof kind !== "function") return cinder.missing();
            cinder.replace(exports, "default", function ChatInputActions(props) {
                const { React, RN, h, Boundary } = ui(cinder);
                const [, again] = React.useState();
                React.useEffect(() => { const redraw = () => again({}); drawn.add(redraw); return () => { drawn.delete(redraw); }; }, []);
                if (!buttons.length || !actionButton()) return h(Original, props);
                // Discord puts what is in this place below each other, so its buttons and ours are one row in it. They
                // stay at the bottom when the text gets higher, as Discord's do.
                return h(RN.View, { style: { flexDirection: "row", alignItems: "flex-end" } }, h(Original, props), h(Boundary, null, h(Buttons)));
            });
            cinder.ready();
        },
        on: {
            set(now) { buttons = now; for (const redraw of [...drawn]) redraw(); },
        },
    };
};
