// Discord's own parts, for what Cinder adds to its screens: rows, sheets, text, icons. One for all features.
//
// Discord loads a part when a screen first needs it. Most of what is here has loaded long before a plugin
// asks; the rest is loaded with cinder.load, by what it depends on.
const isReact = e => ["createElement", "cloneElement", "useState", "useEffect", "Component"].every(k => own(e, k));
const isJsx = e => ["jsx", "jsxs", "Fragment"].every(k => own(e, k));
const isReactNative = e => ["View", "Pressable", "Image", "AppState", "StyleSheet"].every(k => own(e, k));
const isSvg = e => ["parse", "SvgAst"].every(k => own(e, k));
const isTracker = e => own(e, "fileFinishedImporting");
let own;

const SHEET = "design/components/Sheet/native/";
const TABLE = "design/components/TableRow/native/";
const ICONS = "design/components/Icon/native/redesign/generated/";
const TOKENS = "../discord_common/js/packages/tokens/native.tsx";
const STYLES = "design/components/Styles/native/createStyles.tsx";
// name: [path, export, its dependencies as cinder.load wants them]
const PARTS = {
    ActionSheet: [`${SHEET}ActionSheet.native.tsx`, "ActionSheet", [isReact, isJsx, STYLES, TOKENS, `${SHEET}BottomSheet.native.tsx`, isTracker]],
    BottomSheet: [`${SHEET}BottomSheet.native.tsx`, "BottomSheet"],
    Title: [`${SHEET}BottomSheetTitleHeader.native.tsx`, "BottomSheetTitleHeader", [null, isReact, isReactNative, isJsx, STYLES, TOKENS, null, null, null, null, isTracker]],
    Row: [`${SHEET}ActionSheetRow.native.tsx`, "ActionSheetRow", [isReact, isReactNative, isJsx, `${TABLE}TableRow.native.tsx`, `${TABLE}TableRowIcon.native.tsx`, `${TABLE}TableRowGroup.native.tsx`, `${TABLE}TableSwitchRow.native.tsx`, isTracker]],
    SwitchRow: [`${SHEET}ActionSheetRow.native.tsx`, "ActionSheetSwitchRow"],
    ContextMenu: ["design/components/ContextMenu/native/ContextMenu.native.tsx", "ContextMenu"],
    Text: ["design/components/Text/native/Text.tsx", "Text"],
    PressableOpacity: ["design/void/Pressables/native/Pressables.tsx", "PressableOpacity", [isReact, isReactNative, null, null, isJsx, STYLES, TOKENS, null, null, isTracker]],
    TextInput: ["design/components/TextInput/native/TextInput.native.tsx", "TextInput", [null, isReact, isJsx, "../discord_common/js/packages/design/hooks/useFieldLabelA11yNative.tsx", null, null, null, isTracker]],
    sheets: ["modules/action_sheet/native/ActionSheetActionCreators.tsx", "default", [null, isReact, "modules/action_sheet/native/ActionSheetStore.tsx", isJsx, null, null, null, "Dispatcher.tsx", isTracker]],
    tokens: [TOKENS, "default"],
    createStyles: [STYLES, "createStyles"],
    useToken: ["design/tokens/native/useToken.tsx", "useToken"],
    showUserProfile: ["modules/user_profile/native/showUserProfileActionSheet.tsx", "default", [null, null, "stores/RelationshipStore.tsx", null, "stores/UserStore.tsx", null, null, null, null, "modules/action_sheet/native/ActionSheetActionCreators.tsx", null, isTracker]],
};
// What the module of react-native-svg that reads SVG text depends on. Discord loads the package with the first
// picture of its own that needs it.
const SVG = [null, null, null, null, null, null, [STYLES, 0], isReact, isJsx, null, null];
// Phoenix's names for icons that are called something else here.
const SAME_ICON = { Code: "Embed", TextUser: "User", Checkmark: "CheckmarkLarge" };

let made;
export const ui = cinder => made || (made = create(cinder));

function create(cinder) {
    own = cinder.own;
    const parts = {}, icons = new Map();
    const once = (name, get) => parts[name] || (parts[name] = get());
    const part = name => once(name, () => {
        const [path, key, like] = PARTS[name];
        const exports = cinder.find(path) || like && cinder.load(path, like);
        return exports && cinder.value(exports, key);
    });
    const self = {
        get React() { return once("React", () => cinder.library(isReact)); },
        get RN() { return once("RN", () => cinder.library(isReactNative)); },
        part,
        // What reads SVG text and what draws the result, and what gives the colour of a token in the theme of now (a
        // hook). undefined when this Discord has none. lib/picture.js uses them.
        get svg() { return once("svg", () => { const e = cinder.load(isSvg, SVG, 1); return e && { parse: cinder.value(e, "parse"), SvgAst: cinder.value(e, "SvgAst") }; }); },
        get useToken() { return once("useToken", () => cinder.value(cinder.find("design/tokens/native/useToken.tsx"), "useToken")); },
        h: (type, props, ...children) => self.React.createElement(type, props, ...children),

        // The component of an icon, by Phoenix's name ("Copy"). undefined when Discord has none of that name.
        icon(name) {
            if (!/^[A-Za-z0-9]+$/.test(name || "")) return undefined;
            name = `${own(SAME_ICON, name) ? SAME_ICON[name] : name}Icon`;
            if (!icons.has(name)) {
                // They are all alike: a picture and the component that shows it, so any number may be tried.
                const base = "design/components/Icon/native/BaseIconImage.tsx", path = `${ICONS}${name}.tsx`;
                // A few have other dependencies than the rest (EmbedIcon in 359.0).
                const found = cinder.load(path, [isReact, isJsx, TOKENS, base, null, isTracker], Infinity) || cinder.loadUser(path, base, 9);
                icons.set(name, cinder.value(found, name));
            }
            return icons.get(name);
        },

        // Shows a component as a sheet from the bottom, over the one that is open. close(key) without a key
        // closes the one on top. Swiping it down and tapping next to it are Discord's.
        open(key, Component, props) {
            part("sheets").openLazy(Promise.resolve({ default: Component }), key, props, "stack");
        },
        close: key => part("sheets").hideActionSheet(key),

        openProfile({ userId, channelId }) { part("showUserProfile")({ userId, channelId }); },

        // Whatever goes wrong inside stays inside: it shows nothing (or instead), and Discord's own rows stay.
        get Boundary() {
            return once("Boundary", () => {
                const { Component } = self.React;
                function Boundary(...args) { const it = Reflect.construct(Component, args, Boundary); it.state = { failed: false }; return it; }
                Boundary.prototype = Object.create(Component.prototype, { constructor: { value: Boundary } });
                Boundary.getDerivedStateFromError = () => ({ failed: true });
                Boundary.prototype.componentDidCatch = () => cinder.report("draw");
                Boundary.prototype.render = function () { return this.state.failed ? this.props.instead || null : this.props.children; };
                return Boundary;
            });
        },
    };
    return self;
}

// Replaces a component that a module exports. change(tree, props) gets what it draws and returns a new
// tree, or nothing if what it looks for isn't there. Then the component drawn at the top is followed, a
// few levels deep. If anything fails, Discord's own tree stays.
export function hook(cinder, exports, name, change, levels = 3) {
    const original = cinder.value(exports, name);
    const component = original && typeof original === "object" ? cinder.value(original, "type") : original;   // memo()
    if (typeof component !== "function") return false;
    const followed = new Map();
    const wrap = (type, left) => {
        if (!followed.has(type)) followed.set(type, function (props) {
            const tree = type(props);
            try {
                const changed = change(tree, props);
                if (changed) return changed;
                const next = tree && tree.type;
                if (left && typeof next === "function" && !(next.prototype && next.prototype.isReactComponent))
                    return ui(cinder).h(wrap(next, left - 1), Object.assign({}, tree.props, tree.key === null ? null : { key: tree.key }));
            } catch (e) { cinder.report("menu-hook"); }
            return tree;
        });
        return followed.get(type);
    };
    cinder.replace(exports, name, wrap(component, levels));
    return true;
}

// Finds the first element of this type in a tree, and returns the tree with edit(element) in its place.
export function edit(cinder, tree, type, change, depth = 6) {
    if (!tree || typeof tree !== "object" || !type || !depth) return undefined;
    if (Array.isArray(tree)) {
        for (let i = 0; i < tree.length; i++) {
            const one = edit(cinder, tree[i], type, change, depth - 1);
            if (one) return tree.slice(0, i).concat([one], tree.slice(i + 1));
        }
        return undefined;
    }
    if (tree.type === type) return change(tree);
    const children = tree.props && edit(cinder, tree.props.children, type, change, depth - 1);
    return children && ui(cinder).React.cloneElement(tree, { children });
}
