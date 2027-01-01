/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/webpack/common. Phoenix has no webpack; these are Cinder's native equivalents.
const C = globalThis.__cinder;
const N = globalThis.__native;
let jumpUnplaced = 0;   // jumps to a channel no store could place (logged once)

export const Menu = C.Menu;
// Vencord's ContextMenuApi: openContextMenu(event, render) opens the rendered Menu as a Phoenix menu
// where the plugin element was clicked; Phoenix closes it (an item click, a click elsewhere, Esc).
export const ContextMenuApi = { openContextMenu: (event, render) => C.openContextMenu(event, render), closeContextMenu() {} };
export const React = {
    createElement: C.h, Fragment: C.Fragment, useState: C.useState, useEffect: C.useEffect, useLayoutEffect: C.useEffect,
    useMemo: C.useMemo, useCallback: C.useCallback, useRef: C.useRef, useReducer: C.useReducer,
};

// FluxDispatcher: subscribe to gateway dispatches; dispatch() hands Phoenix a synthetic gateway
// event (only gateway-shaped actions exist on Phoenix).
function toGateway(action) {
    const { type, ...rest } = action;
    switch (type) {
        case "MESSAGE_CREATE": case "MESSAGE_UPDATE": return action.message;
        case "MESSAGE_DELETE": return { id: action.id, channel_id: action.channelId, guild_id: action.guildId };
        default: return rest;
    }
}
export const FluxDispatcher = {
    subscribe(type, fn) {
        if (!C.fluxListeners.has(type)) C.fluxListeners.set(type, new Set());
        const set = C.fluxListeners.get(type);
        // Counted natively (one want per listener, one unwant when it goes): the gateway thread
        // only copies events of a type into JS while something wants them.
        // The listener runs under the owner it was added under (js/cinder.js "owners").
        if (!set.has(fn)) { set.add(C.claim(fn)); N.fluxWant(type); }
    },
    unsubscribe(type, fn) { if (C.fluxListeners.get(type)?.delete(fn)) N.fluxUnwant?.(type); },
    dispatch(action) {
        if (!action?.type) return Promise.resolve();
        if (action.type === "CREATE_PENDING_REPLY") {
            // Phoenix starts replies itself: run its own Reply command (only inside a message click
            // or a plugin keybind).
            C.queueUiCommand?.({ cmd: "reply", id: action.message?.id, mention: action.shouldMention !== false });
            return Promise.resolve();
        }
        if (action.type === "DELETE_PENDING_REPLY") return Promise.resolve();   // Phoenix's reply bar is its own
        const d = action.d ?? toGateway(action);
        const frame = JSON.stringify({ t: action.type, op: 0, d });
        N.inject(frame);
        // Like Vencord's dispatch, Cinder's own stores and flux subscribers see the action too (an
        // injected frame reaches Phoenix but not Cinder's gateway hook).
        globalThis.__cinder?.flux?.(action.type, frame);
        return Promise.resolve();
    },
};

export const Toasts = {
    Type: { MESSAGE: "message", SUCCESS: "success", FAILURE: "failure", CUSTOM: "custom", CLIP: "clip", LINK: "link", FORWARD: "forward", BOOKMARK: "bookmark", CLOCK: "clock" },
    Position: { TOP: 0, BOTTOM: 1 },
    genId: () => String(Math.random()).slice(2),
    // Phoenix's own toast: message (neutral), success (check icon) and failure (error icon); the
    // other Vencord types show as a message (js/cinder.js turns the words into the host's numbers).
    show(data) {
        const message = String(data?.message ?? data?.text ?? data ?? "");
        if (!N.toast?.(message, data?.type ?? data?.variant)) console.info("a toast can't be shown here");
    },
    pop() {},
    create: (message, type, options) => ({ message, type, id: Toasts.genId(), options }),
};
// Both of Vencord's forms: showToast(message, Toasts.Type.SUCCESS) and the current
// showToast({ text, variant: "success" | "critical" | ... }).
export function showToast(message, type) {
    Toasts.show(message && typeof message === "object" ? message : { message, type });
}

export { Parser } from "cinder/markdown";
// Clipboard.copy(text): whether the text is on the clipboard: a boolean, or a promise of one where that
// takes a moment (Linux), so await it. A copy that fails says so itself: callers only report success.
const copies = new Map();   // id -> resolve
let nextCopy = 1;
const copied = (ok, why) => {
    if (!ok) {
        const text = why ? `Couldn't copy: ${why}` : "Couldn't copy to the clipboard";
        if (!N.toast?.(text, Toasts.Type.FAILURE)) N.notify?.("Cinder", text, "");
    }
    return ok;
};
globalThis.__cinder.copyDone = (id, ok, why) => {
    const resolve = copies.get(id);
    copies.delete(id);
    resolve?.(copied(!!ok, why));
};
export const Clipboard = {
    copy(text) {
        const id = String(nextCopy++);
        const r = N.copy(String(text), id);
        return r === null ? new Promise(resolve => copies.set(id, resolve)) : copied(r !== false);
    },
    SUPPORTS_COPY: true,
};
export const ClipboardUtils = Clipboard;
// Vencord's NavigationRouter: opens a channel or message through Phoenix's discord:// handler
// (__native.navigate, core/js.cpp: only /channels/... paths with numeric ids). No history here,
// so back and forward do nothing.
export const NavigationRouter = {
    transitionTo: path => N.navigate(String(path)),
    transitionToGuild: (guildId, channelId, messageId) =>
        N.navigate(`/channels/${guildId ?? "@me"}${channelId ? `/${channelId}` : ""}${messageId ? `/${messageId}` : ""}`),
    back() { },
    forward() { },
    getHistory: () => ({ location: { pathname: "" } }),
};

export {
    UserStore, ChannelStore, GuildStore, GuildAvailabilityStore, GuildMemberStore, RelationshipStore, PresenceStore, SessionsStore, SpotifyStore,
    MessageStore, ReadStateStore, SelectedChannelStore, SelectedGuildStore, TypingStore, UserGuildSettingsStore,
    VoiceStateStore, DraftStore, DraftType, UploadAttachmentStore, UploadManager, ApplicationStreamingStore, ApplicationStreamPreviewStore, PermissionStore, PermissionsBits, GuildRoleStore, GuildMemberCountStore, EmojiStore, UserAffinitiesStore,
} from "cinder/stores";

// UserUtils.getUser: from the store, else GET /users/:id through Phoenix's client (cinder/lookups.js says how often).
import { UserStore as _Users, getSessionId as _getSessionId } from "cinder/stores";
import { RestAPI as RestAPI_ } from "cinder/rest";
import { fetchUser } from "cinder/userLook";
export { fetchUserLook, UserProfileStore } from "cinder/userLook";
export { IconUtils } from "cinder/iconUtils";
export { RestAPI } from "cinder/rest";
export { openModal, openModalLazy, closeModal, closeAllModals, openMediaModal } from "@utils/modal";
export const UserUtils = {
    getUser: id => {
        const u = _Users.getUser(id);
        return u ? Promise.resolve(u) : fetchUser(String(id));
    },
};
export const useState = C.useState, useEffect = C.useEffect, useLayoutEffect = C.useEffect, useMemo = C.useMemo;
export const useRef = C.useRef, useCallback = C.useCallback, useReducer = C.useReducer;

// Discord's TextInput / TextArea: onChange gets the text (and the name). Drawn as Phoenix text fields.
/** @param {{ value?: any, defaultValue?: any, onChange?: (text: string, name?: string) => void, placeholder?: string, name?: string, id?: string, inputRevision?: number, type?: string, style?: Record<string, any> }} props */
export function TextInput({ value, defaultValue, onChange, placeholder, name, id, inputRevision, type, style }) {
    return C.h("input", { type: type ?? "text", value, defaultValue, placeholder, name, id, inputRevision, style, onChange: e => onChange?.(e.currentTarget.value, name) });
}
/** @param {Parameters<typeof TextInput>[0] & { rows?: number }} props */
export function TextArea({ rows, ...props }) {
    return C.h("textarea", { ...TextInput(props).props, type: undefined, rows });
}
// Cinder's own: whether a TextArea has several lines here. Else it has one, which keeps no line breaks.
export const textAreaKeepsLines = () => N.largeText?.() === true;
export const moment = undefined;
// No live re-render on Phoenix: the getter runs each time Cinder asks the plugin for its output.
export const useStateFromStores = (stores, getState) => getState();
// Discord's Tooltip: children is a function given the props to put on the hovered element
// (onMouseEnter / onMouseLeave ...). While hovered, the child is wrapped in a column whose first (or,
// for "bottom", last) child is a zero-size zIndex layer at its centre holding the bubble, lifted off
// it by a margin: the bubble overflows the layer, so it floats over what is around without moving
// or widening anything. "left" / "right" are drawn
// as "top".
const TIP_H = 32, TIP_GAP = 8, TIP_EDGE = 4;
// Where a window cuts off what is drawn in it (cinder/ui.js hoverRoom: what is hovered there, [from the window's left, its
// width, to the window's right]), the bubble stays inside: null while it fits over the middle, else moved to the edge and, where the
// text is longer than the window is wide, in lines. A text is taken for a little wider than it is (as ui/tooltip.cpp does).
function tipPlace(text, room) {
    if (!room || (typeof text !== "string" && typeof text !== "number")) return null;
    let width = 24;
    for (const c of String(text)) width += c.codePointAt(0) >= 0x2000 ? 15 : 8;
    const [left, own, right] = room, middle = left + own / 2, all = left + own + right;
    const most = all - 2 * TIP_EDGE;
    if (most < 80) return null;
    if (width > most) return { justifyContent: "flex-start", marginLeft: TIP_EDGE - middle, width: most };
    if (middle - width / 2 < TIP_EDGE) return { justifyContent: "flex-start", marginLeft: TIP_EDGE - middle };
    if (middle + width / 2 > all - TIP_EDGE) return { justifyContent: "flex-end", marginRight: middle - all + TIP_EDGE };
    return null;
}
export function Tooltip({ children, text, position = "top", shouldShow = true, forceOpen = false, spacing = TIP_GAP }) {
    const [shown, setShown] = C.useState(false);
    const [room, setRoom] = C.useState(null);
    const tipProps = {
        onMouseEnter: e => { setRoom(e?.room ?? null); setShown(true); },
        onMouseLeave: () => setShown(false),
        onClick: () => setShown(false),
        onContextMenu: () => setShown(false),
        onFocus() {}, onBlur() {},
        "aria-label": typeof text === "string" ? text : undefined,
        // An icon drawn in text (cinder.js iconOf) shows this when hovered (ui/tooltip.cpp).
        // Strings and numbers, as the tipSink below.
        "data-cinder-tip": shouldShow && (typeof text === "string" || typeof text === "number") && String(text).trim() ? String(text) : undefined,
    };
    // Text-only places (message decorations) gather the tooltips of what they show, for Phoenix's
    // own tooltip there (cinder.js messageDecoration).
    if (Array.isArray(C.tipSink) && shouldShow && text != null && text !== "" && text !== false) {
        const tip = typeof text === "string" || typeof text === "number" ? String(text).trim() : "";
        if (tip && !C.tipSink.includes(tip)) C.tipSink.push(tip);
    }
    let child = typeof children === "function" ? children(tipProps) : children ?? null;
    // An icon given as it is (not through the props function) gets the text too.
    if (child && typeof child === "object" && (child.type === "svg" || child.type === "phoenix-icon") && tipProps["data-cinder-tip"]
        && child.props?.["data-cinder-tip"] === undefined)
        child = { ...child, props: { ...child.props, "data-cinder-tip": tipProps["data-cinder-tip"] } };
    if (!(shown || forceOpen) || !shouldShow || text == null || text === "" || text === false) return child;
    const below = position === "bottom";
    const { justifyContent = "center", width, ...edge } = tipPlace(text, room) ?? {};
    // As Discord's own tooltip: a one pixel edge (a box around the box: there are no borders).
    const bubble = C.h("div", {
        style: {
            background: "var(--border-normal, #111214)", borderRadius: 4, padding: 1, ...edge, ...(width ? { width } : { height: TIP_H }),
            ...(below ? { marginTop: spacing } : width ? { marginBottom: spacing } : { marginTop: -(TIP_H + spacing) }),
        },
    }, C.h("div", {
        style: {
            background: "var(--background-surface-high, #111214)", color: "var(--text-default, #dbdee1)", fontSize: 14, fontWeight: 500, borderRadius: 3,
            padding: "6px 11px", ...(width ? { display: "flex", flexDirection: "column" } : { height: TIP_H - 2 }),
        },
    }, text));
    // (A row centres what is in it from top to bottom: without alignItems, half the bubble's height off. One in lines is as
    // high as they need, so over the element it stands on its lower edge.)
    const layer = C.h("div", { style: { display: "flex", justifyContent, alignItems: width && !below ? "flex-end" : "flex-start", height: 0, width: 0, zIndex: 1000 } }, bubble);
    // The column is as wide as the child: across all of a wider parent it would move the child to the middle. A child that was as
    // wide as its parent (a label, next to its text) keeps the width it had, where that is known (and half a pixel: widths come rounded, and a
    // text that lacks a hair goes into a second line).
    const own = child?.props?.style?.width, full = own === "100%";
    const sized = room && child?.type === "div" && (own === undefined || full);
    if (sized) child = { ...child, props: { ...child.props, style: { ...child.props?.style, width: room[1] + 0.5 } } };
    const over = C.h("div", { style: { display: "flex", flexDirection: "column", alignItems: "center" } }, below ? [child, layer] : [layer, child]);
    return full && !sized ? over : C.h("div", { style: { display: "flex" } }, over);
}
Tooltip.Colors = { PRIMARY: "primary", BLACK: "black", GREY: "grey", BRAND: "brand", GREEN: "green", YELLOW: "yellow", RED: "red", CUSTOM: "custom", PREMIUM: "premium" };
Tooltip.Positions = { TOP: "top", BOTTOM: "bottom", LEFT: "left", RIGHT: "right", CENTER: "center", WINDOW_CENTER: "window_center" };
// Vencord's TooltipContainer: its children in a div that shows the tooltip on hover.
export const TooltipContainer = ({ children, text, element = "div", className, ...rest }) =>
    C.h(Tooltip, { text, ...rest }, p => C.h("div", { className, ...p }, children));
// Discord's status colours (its useStatusFillColor hook, found by Vencord with mapMangledModule).
const STATUS_COLORS = { online: "#23a55a", idle: "#f0b232", dnd: "#f23f43", streaming: "#593695", offline: "#80848e", invisible: "#80848e" };
export const useStatusFillColor = status => STATUS_COLORS[status] ?? STATUS_COLORS.offline;

// Vencord's MessageActions (startEditMessage, deleteMessage). Editing runs Phoenix's own Edit
// command, which only works in a plugin keybind's onKeyDown or while Phoenix handles a click on
// that message (a message click handler such as MessageClickActions); elsewhere it is logged and
// ignored. Deleting goes through Discord's API (Phoenix's REST client).
export const MessageActions = {
    startEditMessage(channelId, messageId) {
        if (!C.queueUiCommand?.({ cmd: "edit", id: messageId })) console.warn("MessageActions.startEditMessage: only available from a message click or keybind");
    },
    endEditMessage() { },
    // Opens the channel at that message through Phoenix's discord:// handler (__native.navigate).
    // Any snowflake works as messageId: JumpToTop passes the channel's own id for its first message.
    jumpToMessage({ channelId, messageId }) {
        if (!channelId) return;
        const guildId = C.channelGuild?.(channelId);
        // A guild channel the stores can't place goes to the DM route, which may not open it.
        if (!guildId && !C.channelById?.(channelId) && !jumpUnplaced++) N.log("info", "jumpToMessage: a channel isn't known, opening it as a DM");
        C.noteNavigate?.();
        N.navigate(`/channels/${guildId ?? "@me"}/${channelId}${messageId ? `/${messageId}` : ""}`);
    },
    deleteMessage(channelId, messageId) {
        return RestAPI_.del({ url: `/channels/${channelId}/messages/${messageId}` });
    },
    // Discord's "Wave to say hi!" (POST /channels/:id/greet), with the options of
    // getSendMessageOptionsForReply below (reply to that message, mention or not).
    sendGreetMessage(channelId, stickerId, options = {}) {
        const body = { sticker_ids: [stickerId] };
        if (options.messageReference) body.message_reference = options.messageReference;
        if (options.allowedMentions) body.allowed_mentions = options.allowedMentions;
        return RestAPI_.post({ url: `/channels/${channelId}/greet`, body });
    },
    // Discord's internal send, for messages without files: `message` as Discord's composer gives it
    // ({ content, tts }), `options` as getSendMessageOptionsForReply's plus stickerIds, flags and
    // poll. Other options (attachments, ...) are not sent: files go through @api/Upload's sendFiles.
    // Sent through Phoenix's client as a plain API request (Phoenix's composer is not involved).
    _sendMessage(channelId, message = {}, options = {}) {
        const body = { content: message.content ?? "", tts: !!message.tts, flags: options.flags ?? 0, nonce: String((BigInt(Date.now() - 1420070400000) << 22n)) };
        if (options.stickerIds?.length) body.sticker_ids = options.stickerIds;
        if (options.messageReference) body.message_reference = options.messageReference;
        if (options.allowedMentions) body.allowed_mentions = options.allowedMentions;
        if (options.poll) body.poll = options.poll;
        return RestAPI_.post({ url: `/channels/${channelId}/messages`, body });
    },
    // Reply options for sendMessage from a PendingReplyStore entry (Vencord's shape).
    getSendMessageOptionsForReply(reply) {
        if (!reply?.message) return {};
        return {
            messageReference: {
                guild_id: reply.channel?.guild_id ?? reply.message.guild_id ?? C.channelGuild?.(reply.channel?.id ?? reply.message.channel_id) ?? undefined,
                channel_id: reply.channel?.id ?? reply.message.channel_id,
                message_id: reply.message.id,
            },
            allowedMentions: reply.shouldMention === false ? { parse: ["users", "roles", "everyone"], replied_user: false } : undefined,
        };
    },
};

// Vencord's PendingReplyStore. Phoenix keeps its reply state to itself, so Cinder never knows
// one is pending: commands send plain messages (Phoenix's reply bar stays as it was).
export const PendingReplyStore = { addChangeListener() { }, removeChangeListener() { }, getPendingReply: () => undefined };

// Whether a message is being edited. Phoenix does not expose this; Cinder's click handler only
// runs outside the edit box, so "not editing" is what plugins see there.
export const EditMessageStore = { isEditing: () => false, isEditingAny: () => false, getEditingMessage: () => null, getName: () => "EditMessageStore" };

// Vencord's UsernameUtils: the name Discord shows for a user (display name, else username).
export const UsernameUtils = {
    getName: u => u?.globalName ?? u?.global_name ?? u?.username,
    getGlobalName: u => u?.globalName ?? u?.global_name ?? null,
    getUserTag: u => u?.tag ?? u?.username,
};
export const AuthenticationStore = { getId: () => _Users.getCurrentUser()?.id, getSessionId: _getSessionId, getName: () => "AuthenticationStore" };

export const WindowStore = { isFocused: () => true, isElementFullScreen: () => false, addChangeListener() { }, removeChangeListener() { }, getName: () => "WindowStore" };

// Discord's MessageTypeSets (message types that can be replied to, deleted, ...).
const REPLYABLE = [0, 7, 8, 9, 10, 11, 12, 18, 19, 20, 22, 23, 24, 25, 26, 27, 28, 29, 31, 32, 36, 37, 38, 39, 44, 45, 46];
export const MessageTypeSets = { REPLYABLE: new Set(REPLYABLE) };

// Discord ids carry their creation time (ms since 2015-01-01 in the top 42 bits).
export const SnowflakeUtils = {
    extractTimestamp: id => Number(BigInt(id) >> 22n) + 1420070400000,
    fromTimestamp: ms => String(BigInt(Math.floor(ms) - 1420070400000) << 22n),
    age: id => Date.now() - SnowflakeUtils.extractTimestamp(id),
};

// Discord's form components (Vencord finds them in webpack), drawn as Cinder elements.
import { Button as VcButton } from "@components/Button";
import { Switch as VcSwitch } from "@components/Switch";
import { FormSwitch as VcFormSwitch } from "@components/FormSwitch";
import { Text as VcText } from "@components/Text";
import { ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize } from "@utils/modal";

export const Button = VcButton;
export const Switch = VcSwitch;
export const FormSwitch = VcFormSwitch;
export function Text({ variant = "text-md/normal", tag = "div", style, children, ...rest }) {
    const [size, weight] = String(variant).replace(/^(text|heading)-/, "").split("/");
    return VcText({ tag, size: size === "xxl" || size === "xl" || size === "lg" || size === "md" || size === "sm" || size === "xs" || size === "xxs" ? size : "md", weight: weight ?? "normal", style, ...rest, children });
}
export const Heading = Text;
export const Forms = {
    FormTitle: ({ children, tag, style }) => VcText({ tag: tag ?? "h5", size: "xs", weight: "bold", style: { color: "var(--header-secondary, #b5bac1)", textTransform: "uppercase", marginBottom: 8, ...style }, children }),
    FormText: ({ children, style }) => VcText({ size: "sm", style: { color: "var(--text-muted)", ...style }, children }),
    FormSection: ({ children, title, style }) => C.h("div", { style: { display: "flex", flexDirection: "column", gap: 8, ...style } }, title ? Forms.FormTitle({ children: title }) : null, children),
    FormDivider: ({ style }) => C.h("div", { style: { height: 1, width: "100%", flexShrink: 0, background: "var(--background-modifier-accent, #3f4147)", margin: "8px 0", ...style } }),
    FormSwitch: ({ children, note, value, onChange, disabled, hideBorder }) => VcFormSwitch({ title: children, description: note, value, onChange, disabled, hideBorder }),
};
export const FormTitle = Forms.FormTitle, FormText = Forms.FormText, FormSection = Forms.FormSection, FormDivider = Forms.FormDivider;
export function Checkbox({ value, onChange, disabled, children }) {
    return C.h("div", { style: { display: "flex", flexDirection: "row", gap: 8 }, onClick: disabled ? undefined : e => onChange?.(e, !value) },
        C.h("div", { style: { width: 20, height: 20, borderRadius: 4, background: value ? "var(--checkbox-background-selected-default, #5865f2)" : "var(--slider-track-background, #4e5058)", color: "#ffffff", textAlign: "center" } }, value ? "✓" : ""),
        children);
}

// Discord's Modal (title, actions) as Vencord's newer plugins use it.
const ACTION_VARIANTS = { "critical-primary": "dangerPrimary", "critical-secondary": "dangerSecondary", critical: "dangerPrimary", danger: "dangerPrimary", expressive: "primary" };
export function Modal({ title, subtitle, actions = [], actionBarInput, notice, input, onClose, size = ModalSize.MEDIUM, children, ...rest }) {
    return ModalRoot({
        ...rest, onClose, size, children: [
            // The subtitle has a line of its own: a long one beside the X pushed it out of the window.
            ModalHeader({
                style: { flexDirection: "column", alignItems: "stretch", gap: 0 },
                children: [
                    C.h("div", { style: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8 } },
                        C.h("div", { style: { width: "100%" } }, VcText({ size: "lg", weight: "bold", children: title })),
                        C.h("div", { style: { color: "var(--interactive-normal, #b5bac1)", padding: 4, flexShrink: 0 }, onClick: () => onClose?.() }, "✕")),
                    subtitle ? VcText({ size: "sm", style: { color: "var(--text-muted)" }, children: subtitle }) : null,
                ],
            }),
            input ? C.h("div", { style: { padding: "0 16px 8px 16px" } }, input) : null,
            ModalContent({
                children: [
                    notice ? C.h("div", { style: { background: notice.type === "critical" ? "var(--background-feedback-mod-critical, #3d2629)" : "var(--card-secondary-bg, #2b2d31)", color: notice.type === "critical" ? "var(--text-feedback-critical, #f23f43)" : undefined, padding: 8, borderRadius: 4 } }, notice.message) : null,
                    children,
                ],
            }),
            actions.length || actionBarInput ? ModalFooter({
                children: [
                    actionBarInput ? C.h("div", { style: { width: "100%" } }, actionBarInput) : null,
                    ...actions.map(a => VcButton({ variant: ACTION_VARIANTS[a.variant] ?? a.variant ?? "primary", disabled: a.disabled, onClick: a.onClick, children: a.text })),
                ],
            }) : null,
        ],
    });
}

// Discord's TabBar: TabBar.Item children ({ id, children }); a click selects (onItemSelect(id)).
// The selected tab is drawn in the text colour with a bar under it ("brand" look).
export function TabBar({ selectedItem, onItemSelect, children, style }) {
    // Cinder calls components when the element is made, so the items arrive as TabBar.Item's nodes.
    const items = [].concat(children ?? []).flat(Infinity).filter(c => c?.type === "cinder-tab");
    return C.h("div", { style: { display: "flex", flexDirection: "row", gap: 24, ...style } },
        items.map(it => {
            const p = it.props ?? {};
            const selected = p.id === selectedItem;
            return C.h("div", {
                style: { display: "flex", flexDirection: "column", gap: 6 },
                onClick: p.disabled ? undefined : () => onItemSelect?.(p.id),
            },
            C.h("div", { style: { color: selected ? "var(--header-primary, #f2f3f5)" : "var(--interactive-normal, #b5bac1)", fontWeight: 500 } }, p.children),
            C.h("div", { style: { height: 2, borderRadius: 1, background: selected ? "var(--control-primary-background-default, #5865f2)" : "#00000000" } }));
        }));
}
TabBar.Item = function TabBarItem(props) { return { type: "cinder-tab", props }; };

// Discord's Timestamp, as above its messages: "10:08 PM" today, "Yesterday at 10:08 PM", else "12/15/26, 10:08 PM".
export function Timestamp({ timestamp, compact, style }) {
    const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
    const h = d.getHours() % 12 || 12, m = String(d.getMinutes()).padStart(2, "0"), ap = d.getHours() < 12 ? "AM" : "PM";
    const time = `${h}:${m} ${ap}`, now = new Date();
    const on = days => d.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).toDateString();
    return C.h("span", { style }, compact || on(0) ? time : on(1) ? `Yesterday at ${time}`
        : `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}, ${time}`);
}

// Discord's Select (options; isSelected/select/serialize) and SearchableSelect (value/onChange):
// a box showing the choice; a click opens the list under it (with a search field for
// SearchableSelect).
function SelectBox({ label, placeholder, open, setOpen, disabled }) {
    return C.h("div", {
        style: { display: "flex", flexDirection: "row", width: "100%", background: "var(--background-mod-normal, #1e1f22)", borderRadius: 4, padding: "8px 12px", gap: 8, color: label ? "var(--text-default, #dbdee1)" : "var(--input-placeholder-text-default, #80848e)" },
        onClick: disabled ? undefined : () => setOpen(!open),
    }, C.h("div", { style: { width: "100%" } }, label ?? placeholder ?? "Select"), open ? "▴" : "▾");
}
function OptionList({ options, isSelected, pick, max }) {
    return C.h("div", { style: { display: "flex", flexDirection: "column", background: "var(--card-secondary-bg, #2b2d31)", borderRadius: 4, padding: 4 } },
        options.slice(0, max).map(o => C.h("div", {
            style: { padding: "6px 8px", borderRadius: 4, width: "100%", ...(isSelected(o) ? { background: "var(--interactive-background-selected, #404249)", color: "var(--interactive-text-active, #ffffff)" } : {}) },
            onClick: o.disabled ? undefined : () => pick(o),
        }, o.label)),
        options.length > max ? C.h("div", { style: { padding: "4px 8px", color: "var(--icon-muted, #80848e)", fontSize: 12 } }, `${options.length - max} more: type to search`) : null);
}
export function Select({ options = [], isSelected, select, serialize, placeholder, closeOnSelect = true, isDisabled, maxVisibleItems = 8 }) {
    const [open, setOpen] = C.useState(false);
    const [page, setPage] = C.useState(0);
    // A plain Select has no search field. Offer every option without building a long list in one frame.
    const size = Number.isFinite(maxVisibleItems) ? Math.max(1, Math.floor(maxVisibleItems)) : 8;
    const selected = options.findIndex(o => isSelected?.(o.value));
    const last = Math.max(0, Math.ceil(options.length / size) - 1);
    const current = Math.min(page, last);
    const toggle = next => {
        if (next) setPage(Math.max(0, Math.floor(selected / size)));
        setOpen(next);
    };
    return C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4, width: "100%" } },
        SelectBox({ label: options[selected]?.label, placeholder, open: open && !isDisabled, setOpen: toggle, disabled: isDisabled }),
        open && !isDisabled && last > 0 ? C.h("div", { style: { display: "flex", flexDirection: "row", alignItems: "center", gap: 8 } },
            VcButton({ variant: "secondary", size: "small", disabled: current === 0, onClick: () => setPage(current - 1), children: "Previous" }),
            C.h("span", {}, (current + 1) + " of " + (last + 1)),
            VcButton({ variant: "secondary", size: "small", disabled: current === last, onClick: () => setPage(current + 1), children: "Next" })) : null,
        open && !isDisabled ? OptionList({
            options: options.slice(current * size, (current + 1) * size), max: size,
            isSelected: o => !!isSelected?.(o.value), pick: o => { select?.(o.value); if (closeOnSelect) setOpen(false); }
        }) : null);
}
export function SearchableSelect({ options = [], value, onChange, placeholder, closeOnSelect = true, maxVisibleItems = 5, multi, isDisabled }) {
    const [open, setOpen] = C.useState(false);
    const [query, setQuery] = C.useState("");
    const values = multi ? [].concat(value ?? []) : [value];
    const current = multi ? options.filter(o => values.includes(o.value)).map(o => o.label).join(", ") || undefined : options.find(o => o.value === value)?.label;
    const q = query.trim().toLowerCase();
    // A chosen one that the short list would leave out comes first, so it is seen and marked.
    const place = options.findIndex(o => values.includes(o.value));
    const all = place >= maxVisibleItems ? [options[place], ...options.filter((_, i) => i !== place)] : options;
    const shown = q ? options.filter(o => String(o.label).toLowerCase().includes(q)) : all;
    const pick = o => {
        if (multi) onChange?.(values.includes(o.value) ? values.filter(v => v !== o.value) : [...values, o.value]);
        else onChange?.(o.value);
        if (closeOnSelect && !multi) { setOpen(false); setQuery(""); }
    };
    return C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4, width: "100%" } },
        SelectBox({ label: current, placeholder, open, setOpen: o => { setOpen(o); if (!o) setQuery(""); }, disabled: isDisabled }),
        open ? C.h("input", { type: "search", placeholder: "Search", value: query, onChange: e => setQuery(e.currentTarget.value) }) : null,
        open ? OptionList({ options: shown, max: maxVisibleItems, isSelected: o => values.includes(o.value), pick }) : null);
}
