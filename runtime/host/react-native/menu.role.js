// Long press on a role in a profile. RoleItem({ role }) in UserProfileRolesCard has a menu only with
// Discord's developer mode on: then its long press opens a simple sheet with the key "RoleItem", and the
// entries are added to that one. Without it, the role gets a long press with a sheet of the same kind.
import { edit, hook, ui } from "./lib/ui.js";
import { group, on } from "./lib/menu.js";

const KEY = "CINDER-ROLE";

export default cinder => {
    // The sheet: Discord's options, if there are any, and the entries.
    function RoleSheet({ role, options }) {
        const { h, part, Boundary, close } = ui(cinder);
        const Row = part("Row");
        return h(part("ActionSheet"), null,
            h(Boundary, { key: "title" }, h(part("Title"), { title: role.name })),
            options.length ? h(Row.Group, { key: "own" }, options.map((o, i) => h(Row, { key: i, label: o.label, onPress() { close(KEY); o.onPress(); } }))) : null,
            group(cinder, { roleId: role.id }, { close: () => close(KEY) }));
    }
    const show = (role, options) => ui(cinder).open(KEY, RoleSheet, { role, options });
    let pressed = null;   // the role whose own long press runs now

    return {
        late: true, on,
        several: true,
        module(exports, { path }) {
            if (path === "modules/action_sheet/native/showSimpleActionSheet.tsx" || path === "design/components/Sheet/native/showSimpleActionSheet.native.tsx") {
                const original = cinder.value(exports, "showSimpleActionSheet");
                if (typeof original !== "function") return;
                cinder.replace(exports, "showSimpleActionSheet", function (sheet) {
                    if (pressed && sheet && sheet.key === "RoleItem" && Array.isArray(sheet.options)) {
                        const role = pressed;
                        pressed = null;
                        try { return show(role, sheet.options); } catch (e) { cinder.report("menu-hook"); }
                    }
                    return original.apply(this, arguments);
                });
            }
            if (path !== "modules/user_profile/native/UserProfileRolesCard.tsx") return;
            // The card draws a RolesList, which draws a RoleItem for each role.
            const RolesList = cinder.value(exports, "RolesList"), RoleItem = cinder.value(exports, "RoleItem");
            if (typeof RolesList !== "function" || typeof RoleItem !== "function") return cinder.missing();
            function Item(props) {
                const tree = RoleItem(props);
                try {
                    const { React, h, part } = ui(cinder);
                    const own = tree.props.onLongPress;
                    if (!own) return h(part("PressableOpacity"), { onLongPress: () => show(props.role, []) }, tree);
                    return React.cloneElement(tree, {
                        onLongPress(...args) { pressed = props.role; try { return own.apply(this, args); } finally { pressed = null; } },
                    });
                } catch (e) { cinder.report("menu-hook"); return tree; }
            }
            function List(props) {
                const tree = RolesList(props);
                try {
                    const { React, h } = ui(cinder);
                    const items = [].concat(tree.props.children).map(e => e && e.type === RoleItem ? h(Item, Object.assign({}, e.props, { key: e.key })) : e);
                    return React.cloneElement(tree, { children: items });
                } catch (e) { cinder.report("menu-hook"); return tree; }
            }
            if (hook(cinder, exports, "default", tree => edit(cinder, tree, RolesList, list => ui(cinder).h(List, list.props)))) cinder.ready();
            else cinder.missing();
        },
    };
};
