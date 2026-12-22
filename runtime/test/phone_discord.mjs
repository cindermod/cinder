// The parts of Discord's React Native client that menus, windows and bars touch, for the fake phone: the
// same paths, exports, props and nesting as in Discord 359.0, written anew and only as deep as Cinder
// looks. What draws is a host element with the name of the component ("Row", "Sheet", "Text").
//
//   const discord = makeDiscord({ lazy: ["path", ...], without: ["path", ...] })
//   startPhone({ plugins, discord: discord.files })
//   discord.sheets          the open sheets, bottom first: { key, root } (root: see phone_react.mjs)
//   discord.show(phone, path, props, key)   opens Discord's own sheet of that module
//   startPhone({ system: others() })        every other feature is there and does nothing, so that a plugin
//                           that needs one of them starts as well
//   discord.log             what was done: ["copy", text], ["go", path], ["browser", url], ...
import { contract } from "../host/build.mjs";
import { React, jsxRuntime, mount } from "./phone_react.mjs";

const { jsx, jsxs } = jsxRuntime;
const { Fragment } = React;
const SHEET = "design/components/Sheet/native/", TABLE = "design/components/TableRow/native/";
const ICONS = "design/components/Icon/native/redesign/generated/";
const TOKENS = "../discord_common/js/packages/tokens/native.tsx", STYLES = "design/components/Styles/native/createStyles.tsx";
const TRACKER = "utils/ImportTracker.tsx";
export const ICON_NAMES = ["Copy", "Link", "Trash", "Flag", "Reaction", "Pencil", "Language", "Eye", "EyeSlash", "Image", "Embed", "User", "Group", "Download", "MagnifyingGlass",
    "PlusLarge", "At", "Quote", "Pause", "CheckmarkLarge", "CheckmarkSmall", "XSmall", "Shield", "CircleInformation", "ScreenStream", "LinkExternalSmall", "SuperReaction", "DoubleCheckmark", "Upload"];
// The rows of a message's sheet, by the keys of Discord's translations.
export const TEXTS = { "5IEsGx": "Reply", fsBWmS: "Edit Message", I3ltXO: "Forward", rBIGBL: "Create Thread", JrGD7E: "Copy Text", Xrt5Po: "Copy Message Link", RpE9k7: "Mark Unread", PHjkRE: "Apps",
    CvQ18w: "Pin Message", "Bse+F/": "Unpin Message", tpxJto: "Bookmark", SvXS1Z: "Remove Bookmark", mJ3P0N: "Remind Me", zBoHlf: "Copy Message ID", "+78Pfm": "Report Message", xwMqD7: "Delete Message" };
const LOADED_ICONS = new Set(["Copy", "Link", "Trash", "Flag", "Reaction"]);   // what the message sheet uses itself

const MINE = /^(core|activity\.|menu\.|modal|toast|notice|notify|navigate|links$|clipboard|settings\.|message\.send|redraw|image\.inline|text\.|color\.user|slot\.(?!chatbar)|message\.click|choices|hook\.(emojiAutocomplete|linkTrust|relativeTime|imageLink|typingDots|forumDefaults|charCounter|gifPicker|dmOrder|appBadge|callIdle|callTimer|friendBadge|soundVolume|volume|deletedLook)$)/;
export const others = more => ({
    ...Object.fromEntries([...contract.features.map(f => f.id), ...Object.keys(contract.hooks).map(h => `hook.${h}`)].filter(id => !MINE.test(id))
        .map(id => [id, new Proxy({}, { get: () => () => undefined })])),
    ...more,
});

export function makeDiscord({ lazy = [], without = [] } = {}) {
    const log = [], sheets = [];
    const one = v => Array.isArray(v) ? v : [v];
    const actions = {
        openLazy(importer, key, props, stacking = "replaceTopSheet") {
            const found = typeof importer.then === "function" ? importer.then(m => m.default) : importer();
            return found.then(Component => {
                const sheet = { key, root: mount(jsx(Component, props ?? {})) };
                if (stacking === "replaceAll") actions.hideAllActionSheets();
                else if (stacking !== "stack" || sheets.length >= 3) sheets.pop()?.root.unmount();
                sheets.push(sheet);
            });
        },
        hideActionSheet(key) {
            const gone = key === undefined || key === null ? sheets.slice(-1) : sheets.filter(s => s.key === key);
            for (const s of gone) { sheets.splice(sheets.indexOf(s), 1); s.root.unmount(); }
        },
        hideAllActionSheets() { for (const s of sheets.splice(0)) s.root.unmount(); },
    };
    // Discord's TableRow draws what it is given; a Text needs a style it knows.
    const ROW_ICON = { token: "TABLEROW_ICON" };   // the colour that a row gives its icon
    const VARIANT = /^(body|heading)-(xs|sm|md|lg|xl|xxl)\/(normal|medium|semibold)$|^footnote\/semibold$/;
    const Text = ({ variant, children, ...rest }) => {
        if (!VARIANT.test(variant)) throw Error(`no text style ${variant}`);
        return jsx("Text", { variant, ...rest, children });
    };
    const host = name => ({ children, ...props }) => jsx(name, { ...props, children });

    const files = {
        // As in Discord: the code, and the module that hands it on, which is the one others depend on.
        "npm:react/code": () => ({ ...React }), "npm:react": r => r("npm:react/code"),
        "npm:jsx/code": () => ({ ...jsxRuntime }), "npm:jsx": r => r("npm:jsx/code"),
        "npm:react-native": () => ({
            Alert: { alert(title, text, buttons, options) { self.alerts.push({ title, text, buttons, options }); } },
            get View() { return "View"; }, get ScrollView() { return "ScrollView"; }, get Pressable() { return "Pressable"; }, get Image() { return "Image"; },
            get StyleSheet() { return { absoluteFill: { position: "absolute" } }; },
            // "#rrggbbaa" as the number that native views take: aarrggbb
            get processColor() { return c => { const h = c.slice(1).padEnd(8, "f"); return parseInt(h.slice(6) + h.slice(0, 6), 16); }; },
            get AppState() { return { currentState: "active", addEventListener(_, f) { self.appState = f; } }; },
            get Linking() { return { openURL(url) { log.push(["system", url]); return Promise.resolve(); } }; },
        }),
        // Discord's translations: a proxy with an answer to every name, from before the rest.
        // The table t answers to every key; a key that Discord doesn't have any more has no text.
        "intl/index.native.tsx": () => ({ intl: { string: m => TEXTS[m.key] ?? "" }, t: new Proxy({}, { get: (_, key) => ({ key }) }), default: new Proxy({}, { get: () => () => "", has: () => true, getOwnPropertyDescriptor: () => ({ value: () => "", writable: true, enumerable: true, configurable: true }) }) }),
        "Constants.tsx": () => ({
            LinkingTypes: { CHANNEL: "channel", MESSAGE: "message", USER_PROFILE: "user", INVITE: "invite", ONE_TIME_LOGIN: "one-time-login", REMOTE_AUTH: "remote-auth", GUILD_TEMPLATE: "template", GUILD_EVENT_DETAILS: "event" },
            WebBrowserType: { EXTERNAL: "external", IN_APP: "in-app" },
        }),
        "Dispatcher.tsx": () => ({ default: { dispatch() { } } }),
        "utils/PlatformUtils.tsx": () => ({ isIOS: () => true }),
        [TOKENS]: () => ({ default: {
            colors: Object.fromEntries(["BACKGROUND_SURFACE_HIGH", "BACKGROUND_SURFACE_HIGHEST", "INTERACTIVE_ICON_DEFAULT", "TEXT_FEEDBACK_CRITICAL", "TEXT_MUTED", "TEXT_DEFAULT"].map(c => [c, { token: c }])),
            space: { PX_8: 8, PX_12: 12, PX_16: 16 }, radii: { md: 12, round: 999 }, shadows: { SHADOW_HIGH: { shadowOpacity: 1 } } } }),
        [STYLES]: [() => ({ createStyles: styles => () => styles }), ["npm:slices"]],
        // The colour of a token in the theme of now. d.theme is "dark" or "light".
        "design/tokens/native/useToken.tsx": () => ({ useToken: t => { React.useState(0); return t && t.token ? `${self.theme}(${t.token})` : undefined; } }),
        // react-native-svg: parse reads SVG text, SvgAst draws it. Nothing has used it yet; its neighbours must
        // stay untouched. d.parsed counts what was read.
        "npm:svg": [() => ({ SvgAst: ({ ast, override }) => ast ? jsx("Svg", { xml: ast.xml, ...override }) : null,
            parse(xml) { self.parsed.push(xml); if (!/^<svg [^]*<\/svg>$/.test(xml) || xml.includes("<broken")) throw Error("not SVG"); return { xml }; } }),
            ["b1", "b2", "b3", "b4", "b5", "b6", "npm:slices", "npm:react", "npm:jsx", "tags", "x"], "lazy"],
        "npm:not-svg": [() => { log.push(["loaded the wrong one"]); return {}; }, ["b1", "b2", "b3", "b4", "b5", "b6", "other", "npm:react", "npm:jsx", "tags", "x"], "lazy"],
        "design/components/Icon/native/BaseIconImage.tsx": () => ({ BaseIconImage: host("IconImage") }),
        ...Object.fromEntries(ICON_NAMES.flatMap(name => [
            [`npm:asset-${name}`, () => ({ asset: name }), []],
            [`${ICONS}${name}Icon.tsx`, () => ({ [`${name}Icon`]: props => jsx("Icon", { ...props, name }) }),
                // Nearly all have these six; this one doesn't.
                name === "Embed" ? ["npm:react", "npm:react-native", "npm:jsx", TOKENS, "k", "design/components/Icon/native/BaseIconImage.tsx", `npm:asset-${name}`, TRACKER]
                    : ["npm:react", "npm:jsx", TOKENS, "design/components/Icon/native/BaseIconImage.tsx", `npm:asset-${name}`, TRACKER]],
        ].map(([path, make, deps]) => [path, [make, deps, LOADED_ICONS.has(name) ? undefined : "lazy"]]))),

        "design/components/Text/native/Text.tsx": () => ({ Text }),
        "design/components/Styles/native/styleConstants.tsx": () => ({}),
        "design/void/Pressables/native/Pressables.tsx": [() => ({ PressableOpacity: host("Pressable"), PressableHighlight: host("Pressable") }),
            ["npm:react", "npm:react-native", "design/components/Styles/native/styleConstants.tsx", "form", "npm:jsx", STYLES, TOKENS, "utils/PlatformUtils.tsx", "sheetutils", TRACKER]],
        "../discord_common/js/packages/design/hooks/useFieldLabelA11yNative.tsx": () => ({ useFieldLabelA11yNative: p => p }),
        "design/components/TextInput/native/TextInput.native.tsx": [() => ({ TextInput: host("TextInput") }),
            ["npm:rest", "npm:react", "npm:jsx", "../discord_common/js/packages/design/hooks/useFieldLabelA11yNative.tsx", "input", "field", "name", TRACKER]],

        [`${SHEET}BottomSheet.native.tsx`]: () => ({ BottomSheet: function BottomSheet(p) { return jsx("Sheet", p); } }),
        [`${SHEET}ActionSheet.native.tsx`]: [r => ({ ActionSheet: function ActionSheet(p) { return jsx(r(`${SHEET}BottomSheet.native.tsx`).BottomSheet, p); } }),
            ["npm:react", "npm:jsx", STYLES, TOKENS, `${SHEET}BottomSheet.native.tsx`, TRACKER]],
        [`${SHEET}BottomSheetTitleHeader.native.tsx`]: [() => ({ BottomSheetTitleHeader: ({ title }) => jsx("Title", { children: title }) }),
            ["npm:slices", "npm:react", "npm:react-native", "npm:jsx", STYLES, TOKENS, "a", "b", "design/components/Text/native/Text.tsx", "c", TRACKER]],
        [`${TABLE}TableRow.native.tsx`]: () => ({ TableRow: host("Row") }),
        [`${TABLE}TableRowIcon.native.tsx`]: () => ({ TableRowIcon: ({ IconComponent }) => IconComponent ? jsx(IconComponent, { size: "md", color: ROW_ICON }) : null }),
        [`${TABLE}TableRowGroup.native.tsx`]: () => ({ TableRowGroup: host("Group") }),
        [`${TABLE}TableSwitchRow.native.tsx`]: () => ({ TableSwitchRow: host("Switch") }),
        [`${SHEET}ActionSheetRow.native.tsx`]: [r => {
            const Row = ({ label, icon, trailing, variant = "default", ...rest }) => {
                if (typeof label !== "string") throw Error("a row needs a label");
                return jsx(r(`${TABLE}TableRow.native.tsx`).TableRow, { label, variant, ...rest, children: [icon, trailing] });
            };
            Row.Icon = p => jsx(r(`${TABLE}TableRowIcon.native.tsx`).TableRowIcon, p);
            Row.Group = p => jsx(r(`${TABLE}TableRowGroup.native.tsx`).TableRowGroup, p);
            return { ActionSheetRow: Row, ActionSheetSwitchRow: ({ icon, ...p }) => jsx(r(`${TABLE}TableSwitchRow.native.tsx`).TableSwitchRow, { ...p, children: icon }) };
        }, ["npm:react", "npm:react-native", "npm:jsx", `${TABLE}TableRow.native.tsx`, `${TABLE}TableRowIcon.native.tsx`, `${TABLE}TableRowGroup.native.tsx`, `${TABLE}TableSwitchRow.native.tsx`, TRACKER]],
        "modules/action_sheet/native/ActionSheetStore.tsx": () => ({ default: { isOpen: () => sheets.length > 0 } }),
        "modules/action_sheet/native/ActionSheetActionCreators.tsx": [() => ({ default: actions }),
            ["npm:rest", "npm:react", "modules/action_sheet/native/ActionSheetStore.tsx", "npm:jsx", "h1", "h2", "k", "Dispatcher.tsx", TRACKER]],
        "modules/app_analytics/useAnalyticsLocations.tsx": () => ({ AnalyticsLocationProvider: ({ children }) => jsx(Fragment, { children }) }),
        [`${SHEET}showSimpleActionSheet.native.tsx`]: r => ({
            showSimpleActionSheet({ key, options, hasIcons }) {
                const { ActionSheet } = r(`${SHEET}ActionSheet.native.tsx`), { ActionSheetRow: Row } = r(`${SHEET}ActionSheetRow.native.tsx`);
                actions.openLazy(Promise.resolve({ default: () => jsxs(ActionSheet, { children: [false, jsx(Row.Group, { hasIcons, children: options.map((o, i) =>
                    jsx(Row, { label: o.label, onPress() { actions.hideActionSheet(key); o.onPress(); } }, i)) })] }) }), key);
            },
        }),
        "modules/action_sheet/native/showSimpleActionSheet.tsx": r => ({ showSimpleActionSheet: r(`${SHEET}showSimpleActionSheet.native.tsx`).showSimpleActionSheet }),

        // ---- the menus ----
        "modules/messages/native/long_press/LongPressMessageActionSheet.tsx": r => ({
            default: function LongPressMessageActionSheet({ message }) {
                const [, again] = React.useState(0);
                self.redrawMessageSheet = () => again(n => n + 1);
                const { ActionSheet } = r(`${SHEET}ActionSheet.native.tsx`), { ActionSheetRow: Row } = r(`${SHEET}ActionSheetRow.native.tsx`);
                const Icon = name => r(`${ICONS}${name}Icon.tsx`)[`${name}Icon`];
                const row = (label, icon, variant) => ({ label, icon: jsx(Row.Icon, { IconComponent: Icon(icon) }), variant, onPress() { actions.hideActionSheet(); log.push([label, message.id]); } });
                const groups = message.state === "SEND_FAILED" ? [[row("Retry", "Copy")]] : 
                    self.full ? [["5IEsGx", "I3ltXO", "rBIGBL", "fsBWmS"], ["JrGD7E", "Xrt5Po", "RpE9k7", "PHjkRE", message.pinned ? "Bse+F/" : "CvQ18w", "SvXS1Z", "mJ3P0N", "zBoHlf"], ["xwMqD7", "+78Pfm"]].map((g, i) => g.map(key => row(TEXTS[key], "Copy", i === 2 ? "danger" : undefined)))
                    : [[row("Reply", "Reaction")], [row("Copy Text", "Copy"), row("Copy Message Link", "Link")], [row("Delete Message", "Trash", "danger")]];
                return jsx(r("modules/app_analytics/useAnalyticsLocations.tsx").AnalyticsLocationProvider, { value: [], children:
                    jsxs(ActionSheet, { showGradient: true, header: undefined, children: groups.map((g, i) => jsx(Row.Group, { hasIcons: true, children: [...g.map((p, j) => jsx(Row, p, j)), i === 0 && self.odd && jsx("Hint", {}, "hint"),
                        // More rows in the last group: a label, or [label] for one inside of something else.
                        ...i === groups.length - 1 ? (self.more ?? []).map((l, k) => Array.isArray(l) ? jsx("View", { children: jsx(Row, { label: l[0] }) }, `more${k}`) : jsx(Row, { label: l }, `more${k}`)) : []] }, i)) }) });
            },
        }),
        "modules/channel/native/ChannelLongPressActionSheet.tsx": r => {
            const channels = () => self.channels;
            function ChannelLongPressActionSheetConnected({ channel }) {
                React.useState(channel.id);
                const { ActionSheet } = r(`${SHEET}ActionSheet.native.tsx`), { ActionSheetRow: Row } = r(`${SHEET}ActionSheetRow.native.tsx`);
                return jsx(r("modules/app_analytics/useAnalyticsLocations.tsx").AnalyticsLocationProvider, { value: [], children:
                    jsxs(ActionSheet, { header: jsx("Header", { children: channel.name }), children: ["Mark As Read", "Mute"].map(label => jsx(Row.Group, { hasIcons: true, children: [jsx(Row, { label }, 0)] }, label)) }) });
            }
            return { default: function ChannelLongPressActionSheet({ channelId, onClose }) {
                const channel = React.useMemo(() => channels()[channelId], [channelId]);
                return channel ? jsx(ChannelLongPressActionSheetConnected, { channel, onClose }) : null;
            } };
        },
        "modules/threads/native/components/ThreadLongPressActionSheet.tsx": r => {
            function ThreadLongPressActionSheetConnected() {
                const { ActionSheet } = r(`${SHEET}ActionSheet.native.tsx`), { ActionSheetRow: Row } = r(`${SHEET}ActionSheetRow.native.tsx`);
                return jsxs(ActionSheet, { children: [[jsx(Row.Group, { children: jsx(Row, { label: "Leave Thread" }) }, "a")], jsx(Row.Group, { children: jsx(Row, { label: "Copy Thread ID" }) }, "developer-actions")] });
            }
            return { default: ({ channelId, onClose }) => jsx(ThreadLongPressActionSheetConnected, { channel: self.channels[channelId], onClose }) };
        },
        "modules/guild_action_sheet/native/components/GuildActionSheetActions.tsx": r => {
            const rows = (...labels) => { const { ActionSheetRow: Row } = r(`${SHEET}ActionSheetRow.native.tsx`); return jsx(Row.Group, { hasIcons: false, children: labels.map(label => jsx(Row, { label }, label)) }); };
            return { GuildActionSheetPrimaryActions: () => rows("Create Channel"), GuildActionSheetSecondaryActions: () => { React.useState(0); return rows("Edit Server Profile", "Leave Server"); }, GuildActionSheetDirectoryActions: () => rows("Leave Hub") };
        },
        "modules/guild_action_sheet/native/components/GuildActionSheet.tsx": r => ({
            default: { $$typeof: Symbol.for("react.memo"), type: ({ guild }) => {
                const a = r("modules/guild_action_sheet/native/components/GuildActionSheetActions.tsx");
                return jsx(r(`${SHEET}BottomSheet.native.tsx`).BottomSheet, { children: jsxs("View", { children: [jsx(a.GuildActionSheetPrimaryActions, { guild }), jsx(a.GuildActionSheetSecondaryActions, { guild })] }) });
            } },
        }),
        // A popup is drawn as its items.
        "design/components/ContextMenu/native/ContextMenu.native.tsx": () => ({ ContextMenu: ({ items, children }) => jsxs("Popup", { sections: items.map(s => s.map(i => i.label)), children: [...items.flat().map((i, n) => jsx("Item", { ...i, children: i.IconComponent ? jsx(i.IconComponent, {}) : null }, n)), children?.({})] }) }),
        "modules/user_profile/native/UserProfileOverflowMenu.tsx": r => ({
            default: function UserProfileOverflowMenu({ user }) {
                const ref = React.useRef(null);
                const menu = jsx(r("design/components/ContextMenu/native/ContextMenu.native.tsx").ContextMenu, { onOpen() { }, children: () => jsx("Dots", {}),
                    items: [[{ label: "Copy User ID", action() { log.push(["Copy User ID", user.id]); } }], [{ label: "Block", variant: "destructive", action() { } }]] });
                return jsxs(r("modules/app_analytics/useAnalyticsLocations.tsx").AnalyticsLocationProvider, { value: [], children: [jsx("View", { ref, children: jsx("View", { children: menu }) }), jsx("Coachmark", {})] });
            },
        }),
        "modules/user_profile/native/UserProfileRolesCard.tsx": r => {
            const RoleItem = ({ role }) => {
                React.useState(0);
                const text = jsx(Text, { variant: "body-xs/medium", children: role.name });
                if (!self.developer) return jsx("View", { children: text });
                return jsx("Pressable", { onPress() { }, children: text, onLongPress() {
                    r("modules/action_sheet/native/showSimpleActionSheet.tsx").showSimpleActionSheet({ key: self.roleSheet, hasIcons: false, options: [{ label: "Copy Role ID", onPress() { log.push(["copy", role.id]); } }] });
                } });
            };
            const RolesList = ({ roles, guildId }) => jsx("View", { children: roles.map(role => jsx(RoleItem, { role, guildId }, role.id)) });
            return { default: ({ roles, guildId }) => jsx("Card", { children: jsx(RolesList, { roles, guildId }) }), RoleItem, RolesList };
        },
        "modules/messages/native/emoji/MessageEmojiActionSheet.tsx": r => {
            const sheet = name => function MessageEmoji({ emojiNode }) {
                React.useState(0);
                return jsx(r(`${SHEET}BottomSheet.native.tsx`).BottomSheet, { startExpanded: true, children: jsx("View", { children: jsx("Emoji", { children: name, id: emojiNode.id }) }) });
            };
            const Custom = sheet("custom"), Standard = sheet("standard");
            return { default: ({ emojiNode }) => jsx("id" in emojiNode ? Custom : Standard, { emojiNode }) };
        },

        // ---- links, places, toasts ----
        "stores/SelectedChannelStore.tsx": () => {
            class Store { getChannelId() { return self.selected; } addChangeListener(f) { self.select = id => { self.selected = id; f(); }; } }
            return { default: new Store() };
        },
        "modules/routing/router_utils.tsx": () => ({ transitionTo(path, options) { log.push(["go", path, options?.openChannel]); } }),
        "modules/user_profile/native/showUserProfileActionSheet.tsx": () => ({ default(p) { log.push(["profile", p.userId, p.channelId]); } }),
        "modules/links/native/handleURL.tsx": () => ({ default(url) { log.push(["discord-opens", url]); return Promise.resolve(); } }),
        "utils/native/parseURL.tsx": () => ({ default(url) {
            const [, kind] = /discord(?:\.gg|\.com\/(invite|login|ra))\//.exec(url) ?? [];
            return { payload: url.includes("discord.gg") || kind === "invite" ? { type: "invite" } : kind === "login" ? { type: "one-time-login" } : kind === "ra" ? { type: "remote-auth" } : { type: null } };
        } }),
        "modules/links/native/handleSupportedURL.tsx": () => ({ default({ payload }) { log.push(["inside", payload.type]); return true; } }),
        "modules/links/native/BrowserManager.tsx": () => ({ browserManagerOpenUrl(url, type) { log.push(["browser", type, url]); return Promise.resolve(); } }),
        "utils/ClipboardUtils.native.tsx": () => ({ SUPPORTS_COPY: true, copy(text) { log.push(["copy", text]); return Promise.resolve(); } }),
        "../discord_common/js/packages/design/components/Toast/toastUtils.shared.tsx": () => ({ useToastStore() { }, popToast() { }, showToast({ text, variant = "default" }) { log.push(["toast", text, variant]); } }),
        "modules/safe_area/useSafeAreaInsets.native.tsx": () => ({ default: () => ({ top: 47, bottom: 34 }) }),
        "design/void/OverlayView/native/OverlayView.tsx": () => ({ default: "Overlay" }),
        "modules/toast/native/AppToastContainer.tsx": () => ({ default: () => { React.useState(0); return jsx("Toasts", {}); } }),
    };
    for (const p of without) delete files[p];
    for (const p of lazy) { const f = files[p]; files[p] = [Array.isArray(f) ? f[0] : f, Array.isArray(f) ? f[1] : [], "lazy"]; }

    const self = {
        files, log, sheets, alerts: [], channels: {}, selected: undefined, full: false, odd: false, developer: true, theme: "dark", parsed: [], roleSheet: "RoleItem", appState: null,
        async show(phone, path, props, key = path) {
            await actions.openLazy(Promise.resolve(phone.discord.r(path)), key, props);
            await phone.settle();
            return sheets.at(-1).root;
        },
        mount: (phone, path, props) => { const made = phone.discord.r(path).default; return mount(jsx(typeof made === "function" ? made : made.type, props)); },
        swipe(key) { actions.hideActionSheet(key); },
        press: (root, label) => {
            const all = [...root.all("Row"), ...root.all("Switch"), ...root.all("Item")].filter(r => r.props.label === label);
            if (all.length !== 1) throw Error(`${all.length} rows "${label}" in ${root.all("Row").map(r => r.props.label)}`);
            const { props } = all[0];
            if (props.disabled) return "disabled";
            const f = props.onPress ?? props.action ?? (props.onValueChange && (() => props.onValueChange(!props.value)));
            if (!f) return "nothing";
            f();
        },
        labels: root => root.all("Group").map(g => g.children.filter(c => c.props).map(r => r.props.label)),
    };
    return self;
}
