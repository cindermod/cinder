// The lists of Discord's React Native client for the fake phone, on top of phone_discord.mjs: members, private
// chats, channels with the people in voice, the typing line, the servers, the own profile, User Settings and
// the text of a message. The same paths, exports, props and nesting as in Discord 359.0, written anew and only as
// deep as Cinder looks.
//
//   const lists = makeLists({ ... });    see `state` for what can be given
//   startPhone({ plugins, discord: lists.files })
//   lists.show(phone, "members")         mounts a list: members, dms, channels, typing, servers, profile, settings
//   lists.drawn                          how often each of Discord's own components was drawn: { UserRow: 12, ... }
//   lists.scroll(name, to)               rows are reused, as in Discord's lists
import { React, jsxRuntime, mount } from "./phone_react.mjs";
import { makeDiscord } from "./phone_discord.mjs";

const { jsx, jsxs } = jsxRuntime;
const { Fragment, memo } = React;
const USERS = "modules/main_tabs_v2/native/shared_components/user_list/", CHATS = "modules/main_tabs_v2/native/tabs/messages/";
const CHANNELS = "modules/channel_list_v2/native/", SIDEBAR = "modules/guild_sidebar/native/", BAR = "modules/guilds_bar/native/";
const TEXT = "design/components/Text/native/Text.tsx", TRACKER = "utils/ImportTracker.tsx";
const ICONS = "design/components/Icon/native/redesign/generated/", TOKENS = "../discord_common/js/packages/tokens/native.tsx";
export const PATHS = { row: `${USERS}UserRow.tsx`, dm: `${CHATS}items/channel/MessagesItemChannelContent.tsx`, dmRow: `${CHATS}items/channel/MessagesItemChannelBase.tsx`,
    text: `${CHANNELS}items/TextChannel.tsx`, item: `${SIDEBAR}ChannelItem.tsx`, voice: `${SIDEBAR}VoiceUserNameItem.tsx`, typing: "modules/chat/useTypingText.tsx",
    members: `${USERS}GuildChannelUserList.tsx`, servers: `${BAR}hooks/useGuildsBarProps.tsx`, profile: "modules/user_profile/native/YouScreenUserProfileContent.tsx",
    settings: "modules/settings/native/renderer/SettingBuilders.tsx", markup: "modules/messages/native/renderer/MarkupParsers.tsx" };

export function makeLists(given = {}) {
    const state = {
        guildId: "g1", roleStyle: "username", theme: "dark", visible: 10,
        users: {},        // id -> { id, username }
        groups: [],       // the member list: [{ title, members: [{ id, owner }] }]
        dms: [],          // { id, users: [id, ...], name }
        channels: [],     // { id, type: "text" | "voice" | "thread", name, users: [id, ...], subtitle }
        typing: [],       // ids, in the open chat
        ...given,
    };
    const drawn = {}, tops = {}, listeners = new Set();
    const count = name => { drawn[name] = (drawn[name] ?? 0) + 1; };
    const discord = makeDiscord();
    const flatten = s => Array.isArray(s) ? Object.assign({}, ...s.map(flatten)) : s || {};
    const user = id => state.users[id];
    const nameOf = u => state.nicks?.[u.id] ?? u.username;
    const channelOf = c => ({ ...c, guild_id: c.users && !c.type ? null : state.guildId, isDM: () => c.users?.length === 1 && !c.type, isPrivate: () => !c.type, getRecipientId: () => c.users[0], getGuildId: () => state.guildId, recipients: c.users });

    const LayerScope = ({ children }) => jsx("Layer", { children });
    // A list that shows `visible` rows and reuses them: a row that leaves at the top comes back at the bottom.
    function Rows({ name, rows }) {
        const [top, setTop] = React.useState(0);
        tops[name] = setTop;
        const out = [];
        for (let i = top; i < Math.min(rows.length, top + state.visible); i++) out.push(jsx(Fragment, { children: rows[i]() }, `cell${i % state.visible}`));
        return jsx("List", { children: out });
    }

    const icon = name => [`${ICONS}${name}Icon.tsx`, [() => ({ [`${name}Icon`]: props => jsx("Icon", { ...props, name }) }), ["npm:react", "npm:jsx", TOKENS, "design/components/Icon/native/BaseIconImage.tsx", `npm:asset-${name}`, TRACKER], "lazy"]];
    const files = {
        ...discord.files,
        "npm:react-native": () => ({
            get View() { return "View"; }, get Pressable() { return "Pressable"; }, get Image() { return "Image"; }, get Text() { return "RNText"; },
            get StyleSheet() { return { absoluteFill: { position: "absolute" }, flatten }; }, get AppState() { return { currentState: "active", addEventListener() { } }; }, get Linking() { return {}; },
        }),
        "npm:svg": () => ({ parse(xml) { if (state.badSvg) throw Error("not an svg"); return { xml }; }, SvgAst: ({ ast, override }) => jsx("Svg", { xml: ast.xml, ...override }) }),
        ...Object.fromEntries(["Crown", "Lock"].flatMap(n => [[`npm:asset-${n}`, () => ({ asset: n })], icon(n)])),
        [TOKENS]: () => ({ default: { colors: Object.fromEntries(["BACKGROUND_SURFACE_HIGH", "BACKGROUND_SURFACE_HIGHEST", "TEXT_FEEDBACK_WARNING", "TEXT_MUTED"].map(c => [c, { token: c }])), space: {}, radii: {}, shadows: {} } }),
        "design/tokens/native/useToken.tsx": () => ({ useToken: t => typeof t === "string" ? t[0] === "#" ? t : { "text-subtle": "#aaaaaa", "text-muted": "#888888" }[t] ?? "#bbbbbb" : "#ffbb00" }),
        "modules/a11y/AccessibilityStore.tsx": () => { class Store { get roleStyle() { return state.roleStyle; } } return { default: new Store() }; },
        "modules/user_settings/ThemeStore.tsx": () => { class Store { get theme() { return state.theme; } } return { default: new Store() }; },
        "stores/UserStore.tsx": () => { class Store { getUser(id) { return user(id); } } return { default: new Store() }; },
        "utils/NicknameUtils.tsx": () => ({ default: { getName: (guildId, channelId, u) => nameOf(u) } }),
        "stores/TypingStore.tsx": () => { class Store { getTypingUsers() { return Object.fromEntries(state.typing.map(id => [id, 1])); } addChangeListener(f) { listeners.add(f); } removeChangeListener(f) { listeners.delete(f); } } return { default: new Store() }; },

        // ---- members ----
        [PATHS.row]: r => {
            const TableRow = ({ label, icon, onPress, onLongPress }) => jsx("Pressable", { onPress, onLongPress, children: [icon, label] });
            function UserRow({ user, guildId, isOwner = false, nickname, usernameColor, label, onPress, onLongPress }) {
                count("UserRow");
                React.useState(0);
                if (user.broken) throw Error("Discord's own");
                const name = label ?? nickname ?? user.username;
                const text = jsx(r(TEXT).Text, { lineClamp: 1, variant: "body-md/semibold", color: "mobile-text-heading-primary", style: [{ flexShrink: 1 }, usernameColor && { color: usernameColor }], accessibilityLabel: `${name}, Online`, children: name });
                const crown = label === undefined ? jsxs(Fragment, { children: [isOwner ? jsx("Icon", { name: "Crown", size: "xs" }) : undefined, undefined] }) : undefined;
                const box = jsxs("View", { style: { flexDirection: "row", gap: 4 }, children: [text, crown, jsx("GuildTag", { userId: user.id }), guildId !== undefined && jsx("LeaderboardBadge", {})] });
                const dot = state.roleStyle === "dot" && usernameColor ? jsxs("View", { children: [jsx("RoleDot", {}), box] }) : box;
                return jsx(TableRow, { label: dot, icon: jsx("Avatar", {}), onPress: () => onPress?.(user), onLongPress });
            }
            return { default: memo(UserRow) };
        },
        [`${USERS}UsersFastList.tsx`]: r => {
            const Section = memo(function UserSectionInner({ title }) { count("Section"); return jsx(r(TEXT).Text, { variant: "body-md/medium", color: "text-subtle", accessibilityRole: "header", children: [title, undefined] }); });
            return { UsersFastList: function UsersFastListInner({ sections, getItemProps, getSectionProps, ref }) {
                count("UsersFastList");
                React.useState(0);
                if (ref) ref.current = "the list";
                const row = p => p && (p.type === "user" ? jsx(r(PATHS.row).default, { ...p.props }) : p.type === "section" ? jsx(Section, { ...p.props }) : null);
                return jsx(Rows, { name: "members", rows: sections.flatMap((n, s) => [() => row(getSectionProps(s)), ...Array.from({ length: n }, (_, i) => () => row(getItemProps(s, i)))]) });
            } };
        },
        [PATHS.members]: r => ({ default: memo(function GuildChannelUserList({ guildId, onPress }) {
            const ref = React.useRef(null);
            self.listRef = ref;
            const getSectionProps = React.useCallback(s => ({ type: "section", props: { title: `${state.groups[s].title} — ${state.groups[s].members.length}` } }), [state.groups]);
            const getItemProps = React.useCallback((s, i) => { const m = state.groups[s].members[i]; return { type: "user", props: { user: user(m.id), guildId, isOwner: !!m.owner, usernameColor: m.color, onPress } }; }, [state.groups, guildId]);
            return jsxs(Fragment, { children: [undefined, jsx(r(`${USERS}UsersFastList.tsx`).UsersFastList, { ref, sections: state.groups.map(g => g.members.length), getItemProps, getSectionProps }, "guild-channel-user-list")] });
        }) }),

        // ---- private chats ----
        "modules/display_name_styles/native/UsernameWithEffects.tsx": r => ({ default: function UsernameWithEffects({ userId, userName, ...p }) { return jsx(r(TEXT).Text, { ...p, children: userName }); } }),
        [PATHS.dm]: r => ({ default: memo(function MessagesItemChannelContent({ channel }) {
            count("DM");
            React.useState(0);
            const style = { variant: "body-md/semibold", style: [{}, { flexShrink: 1 }], lineClamp: 1, ellipsizeMode: "tail" };
            const name = channel.isDM() ? jsx(r("modules/display_name_styles/native/UsernameWithEffects.tsx").default, { userId: channel.recipients[0], userName: channel.name, ...style }) : jsx(r(TEXT).Text, { ...style, children: channel.name });
            const box = jsxs("View", { name: "nameAndBadge", children: [name, channel.isDM() && jsx("GuildTag", {}), false] });
            return jsxs(Fragment, { children: [jsxs("View", { children: [jsxs("View", { children: [box, jsx("View", { children: jsx(r(TEXT).Text, { variant: "body-xs/medium", lineClamp: 1, children: "2h" }) })] }), jsx("View", { children: jsx("Preview", {}) })] }), undefined] });
        }) }),
        [PATHS.dmRow]: r => ({ default: function MessagesItemChannelBase({ channel }) {
            React.useState(0);
            return jsx("View", { collapsable: false, children: jsxs(r("design/void/Pressables/native/Pressables.tsx").PressableHighlight, { accessibilityRole: "button", accessibilityLabel: `${channel.name}, unread`, onPress() { }, onLongPress() { },
                children: [jsx("Nameplate", {}), false, jsx("Avatar", {}), jsx(r(PATHS.dm).default, { channel })] }) });
        } }),
// Discord's order: its own favorites, then by last message. state.dms is in that order.
        [`${CHATS}useMessagesData.tsx`]: () => ({ MessagesDataSections: { FavoriteChannels: 0, Channels: 1, Separator: 2, 0: "FavoriteChannels", 1: "Channels" }, default: function useMessagesData() {
            const [, again] = React.useState(0);
            self.redrawChats = () => again(n => n + 1);
            return React.useMemo(() => {
                const [channelFavorites, channels] = [true, false].map(f => state.dms.filter(c => !!c.favorite === f).map(c => ({ channelId: c.id, isFavorite: f })));
                return { channelFavorites, channels, showFullscreenEmptyState: false, sections: [channelFavorites.length, channels.length, 0, 0, 0] };
            }, [state.dms]);
        } }),
        [`${CHATS}items/MessagesItemChannel.tsx`]: r => {
            const Item = memo(function MessagesItemChannel({ channelId, placeholderHeight, row }) {
                const c = state.dms.find(d => d.id === channelId);
                return c ? jsx(r(PATHS.dmRow).default, { channel: channelOf(c) }) : jsx("Placeholder", { height: placeholderHeight, row });
            });
            const of = name => memo(({ [name]: function MessagesItem(p) { React.useState(false); return jsx(Item, { ...p }); } })[name]);
            return { MessagesItemChannelFast: of("Fast"), MessagesItemChannelFlash: of("Flash"), MessagesItemChannelLegend: of("Legend"), getMessagesItemChannelSizes() { } };
        },
        // state.list: which of Discord's three lists. Two of them first make one list of all sections.
        [`${CHATS}Messages.tsx`]: r => ({ default: memo(function Messages() {
            count("Messages");
            const data = r(`${CHATS}useMessagesData.tsx`).default(), Item = r(`${CHATS}items/MessagesItemChannel.tsx`)[`MessagesItemChannel${state.list ?? "Fast"}`];
            const { FavoriteChannels: F, Channels: C } = r(`${CHATS}useMessagesData.tsx`).MessagesDataSections;
            const rows = [[data.channelFavorites, data.sections[F]], [data.channels, data.sections[C]]].flatMap(([list, n]) => Array.from({ length: n }, (_, row) => () => jsx(Item, { channelId: list[row].channelId, placeholderHeight: 52, row })));
            return jsx(Rows, { name: "dms", rows });
        }) }),

        // ---- channels ----
        [`${SIDEBAR}BaseChannelItem.tsx`]: r => ({
            default: function BaseChannelItem({ icon, name, channelInfo, children, ...props }) { return jsxs("Pressable", { ...props, children: [jsxs("View", { children: [false, icon, name, channelInfo] }), children] }); },
            BaseChannelName: function BaseChannelName({ name, subtitle, textStyle }) {
                React.useState(0);
                return jsxs("View", { children: [jsx(r(TEXT).Text, { experimental_useNativeText: true, lineClamp: 1, variant: "body-md/medium", color: "redesign-channel-name-muted-text", style: [{ flexGrow: 1 }, textStyle], children: name }), subtitle ? jsx(r(TEXT).Text, { variant: "body-xs/medium", children: subtitle }) : null] });
            },
        }),
        [PATHS.item]: r => ({ default: memo(function ChannelItem({ channel, subtitle, ...rest }) {
            count("ChannelItem");
            const { default: Item, BaseChannelName } = r(`${SIDEBAR}BaseChannelItem.tsx`);
            return jsx(Item, { name: jsx(BaseChannelName, { mode: "Default", name: channel.name, subtitle }), icon: jsx("ChannelIcon", {}), ...rest });
        }), getChannelMode() { } }),
        [PATHS.text]: r => ({ default: memo(function TextChannel({ channel }) {
            count("TextChannel");
            React.useState(0);
            r(PATHS.item).getChannelMode();
            const { Text } = r(TEXT);
            const name = jsx(Text, { experimental_useNativeText: true, lineClamp: 1, style: { flex: 1, opacity: 1 }, variant: "body-md/medium", color: "redesign-channel-name-muted-text", children: channel.name });
            const row = jsxs("View", { children: [jsx("ChannelIcon", {}), channel.subtitle ? jsxs("View", { children: [name, jsx(Text, { variant: "body-xs/medium", children: channel.subtitle })] }) : name, undefined, jsx("ChannelInfo", {})] });
            return jsxs("NativeView", { children: [jsx("Unread", {}), jsxs("Pressable", { accessible: true, accessibilityRole: "button", accessibilityLabel: `${channel.name}, text channel`, onPress() { }, onLongPress() { }, children: [false, row] })] });
        }) }),
        [PATHS.voice]: r => ({ default: function VoiceUserNameItem({ user, guildId, isGuest, color, variant }) {
            count("VoiceUserNameItem");
            React.useState(0);
            return jsxs("View", { onLayout() { }, children: [jsxs(r(TEXT).Text, { variant, color, lineClamp: 1, style: undefined, children: [nameOf(user), isGuest ? jsx(r(TEXT).Text, { variant, children: " Guest" }) : undefined] }), undefined] });
        } }),
        [`${CHANNELS}RedesignChannelList.tsx`]: r => ({ default: memo(function ChannelsWithInstrumentation() {
            count("ChannelList");
            const row = c => {
                const channel = channelOf(c);
                if (c.type === "text") return jsx(r(PATHS.text).default, { channel });
                const people = c.type === "voice" && jsx("View", { children: (c.users ?? []).map(id => jsx(r(PATHS.voice).default, { user: user(id), guildId: state.guildId, variant: "body-sm/medium", color: "redesign-channel-name-muted-text" }, id)) });
                return jsx(r(PATHS.item).default, { channel, subtitle: c.subtitle, accessible: true, accessibilityRole: "button", accessibilityLabel: `${c.name}, ${c.type} channel`, onPress() { }, onLongPress() { }, children: people });
            };
            return jsx(Rows, { name: "channels", rows: state.channels.map(c => () => row(c)) });
        }) }),

        // ---- typing ----
        [PATHS.typing]: () => ({ default: function useTypingText({ typingUserIds }) {
            React.useState(0);
            const names = typingUserIds.map(user).filter(Boolean).map(nameOf);
            if (!names.length) return undefined;
            if (names.length > 3) return "Several people are typing...";
            if (state.language === "plain") return `${names.join(", ")} is typing...`;
            const bold = (n, i) => jsx("Bold", { children: [n] }, i);
            return [...names.flatMap((n, i) => i ? [i === names.length - 1 ? " and " : ", ", bold(n, i)] : [bold(n, i)]), names.length > 1 ? " are typing..." : " is typing..."];
        } }),
        "modules/chat/native/TypingIndicator.tsx": r => ({ default: function TypingIndicator({ channelId }) {
            const [, again] = React.useState(0);
            React.useEffect(() => { const f = () => again(n => n + 1); listeners.add(f); return () => listeners.delete(f); }, []);
            const text = r(PATHS.typing).default({ channelId, guildId: state.guildId, typingUserIds: state.typing.slice(0, 4) });
            return text === undefined ? null : jsx(r(TEXT).Text, { variant: "body-xs/medium", color: "interactive-text-default", lineClamp: 1, children: text });
        } }),

        // ---- servers ----
        [`${BAR}GuildsBarConstants.tsx`]: () => ({ FastListRenderSections: { MESSAGES: 0, SEPARATOR: 7, GUILDS: 8, 0: "MESSAGES", 7: "SEPARATOR", 8: "GUILDS" } }),
        [PATHS.servers]: () => ({ default: function useGuildsBarProps() {
            const listProps = React.useMemo(() => ({ insetStart: 47 }), []);
            const listDataProps = React.useMemo(() => ({ sections: [1, 0, 0, 0, 0, 0, 0, 1, 1, 1], itemSize: s => s === 7 ? 9 : 56, footerSize: () => 56, renderFooter: () => jsx("Add", {}), renderItem: (s, i) => s === 0 ? jsx("Home", {}) : s === 7 ? jsx("Line", {}) : jsx("Server", { id: `${s - 7}` }) }), []);
            return { listProps, listDataProps };
        } }),
        [`${BAR}GuildsBar.tsx`]: r => ({ default: memo(function GuildsBar() {
            const { listProps, listDataProps: d } = r(PATHS.servers).default(null);
            // As lib/native/FastList.tsx: everything has a place from its size, and a touch is found by it.
            const places = [], cells = [];
            let at = listProps.insetStart;
            const put = (what, size, make) => { if (size > 0) { places.push([what, at, size]); cells.push(jsx("Cell", { at, size, children: make() }, what)); at += size; } };
            put("header", d.headerSize ?? 0, () => d.renderHeader());
            d.sections.forEach((n, s) => { for (let i = 0; i < n; i++) put(`${s}:${i}`, d.itemSize(s, i), () => d.renderItem(s, i)); });
            put("footer", d.footerSize(), d.renderFooter);
            self.touch = y => places.find(([, start, size]) => y >= start && y < start + size)?.[0];
            count("GuildsBar");
            return jsx("List", { children: cells });
        }) }),

        // ---- the own profile, User Settings ----
        [PATHS.profile]: () => ({ default: function YouScreenUserProfileContent({ user }) {
            React.useState(0);
            const parts = [jsx("Avatar", {}), jsx("Status", {}), jsx("NameAndButtons", { user }), jsx("View", { style: { flex: 1 }, onLayout() { }, children: [jsx("Tabs", {}), jsx("Pages", {})] })];
            return jsx("AnimatedView", { children: jsx(LayerScope, { zIndex: 1, children: jsxs("View", { children: state.otherProfile ? [...parts, jsx("More", {})] : parts }) }) });
        } }),
        [PATHS.settings]: () => ({ createList: p => ({ type: "list", ...p }), createPressable: p => ({ type: "pressable", ...p }) }),
        "modules/user_settings/overview/native/SettingsOverviewScreen.tsx": r => ({ default: function SettingsOverviewScreen() {
            const { sections } = React.useMemo(() => r(PATHS.settings).createList({ sections: [{ label: "Account Settings", settings: ["ACCOUNT", "DEVICES"] }, { settings: ["LOGOUT"] }, { label: "App Information", settings: [] }] }), []);
            return jsx("List", { children: sections.filter(s => s.settings.length).map((s, i) => jsxs(Fragment, { children: [s.label, s.settings.map(k => jsx("Setting", { name: k }, k)), s.subLabel ? jsx("Below", { children: s.subLabel }) : null] }, i)) });
        } }),

        // ---- messages ----
        [PATHS.markup]: () => {
            const kept = new Map();   // Discord keeps what it has parsed
            return { parseMessageMarkup(message) { if (!kept.has(message)) { count("parse"); kept.set(message, { content: message.tree, hasSpoilerEmbeds: false }); } return kept.get(message); } };
        },
    };
    for (const p of state.without ?? []) delete files[p];
    Object.assign(files, state.files);

    const SCREENS = { members: [PATHS.members, () => ({ guildId: state.guildId, onPress: u => { self.pressed = u.id; } })], dms: [`${CHATS}Messages.tsx`], channels: [`${CHANNELS}RedesignChannelList.tsx`],
        typing: ["modules/chat/native/TypingIndicator.tsx", () => ({ channelId: discord.selected })], servers: [`${BAR}GuildsBar.tsx`], profile: [PATHS.profile, () => ({ user: user("1") })],
        settings: ["modules/user_settings/overview/native/SettingsOverviewScreen.tsx"] };
    const self = {
        files, state, drawn, discord,
        show(phone, name, props) { const [path, make = () => ({})] = SCREENS[name]; return mount(jsx(phone.discord.r(path).default, { ...make(), ...props })); },
        scroll(name, to) { tops[name](to); },
        // Who types changed.
        type(...ids) { state.typing = ids; for (const f of [...listeners]) f(); },
        // Every box says how high it is, as after drawing.
        layout(root, height) { for (const v of root.all("View")) v.props.onLayout?.({ nativeEvent: { layout: { height } } }); },
    };
    return self;
}
