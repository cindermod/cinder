// A phone has no panel of the account in a corner. What opens from the bar at the bottom is the closest: the own
// profile, YouScreenUserProfileContent. Elements of plugins go between the name with its buttons and the tabs below.
import { lists, put } from "./lib/lists.js";
import { slots } from "./lib/slot.js";
import { ui } from "./lib/ui.js";

export default cinder => {
    const slot = slots(cinder);
    const { component } = lists(cinder);
    return {
        late: true,   // it loads when the profile is first opened
        on: slot.on,
        module(exports, { path }) {
            if (path !== "modules/user_profile/native/YouScreenUserProfileContent.tsx") return;
            // The box has the picture, the status, the name and buttons, and last the tabs with their pages.
            const hooked = component(exports, "default", tree => put(cinder, tree,
                ({ children: c }) => Array.isArray(c) && c.length === 4 && !!c[3] && !!c[3].props && typeof c[3].props.onLayout === "function",
                box => {
                    const { h, React } = ui(cinder), c = box.props.children;
                    const mine = h(slot.Slot, { key: "cinder", name: "above", style: { marginHorizontal: 16, marginBottom: 16 } });
                    return React.cloneElement(box, { children: [...c.slice(0, 3), mine, c[3]] });
                }, 3), () => true);
            if (hooked) cinder.ready(); else cinder.missing();
        },
    };
};
