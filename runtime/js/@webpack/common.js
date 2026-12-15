// Vencord: src/webpack/common. Phoenix has no webpack; these are Cinder's native equivalents.
const C = globalThis.__cinder;
const N = globalThis.__native;

export const Menu = C.Menu;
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
        C.fluxListeners.get(type).add(fn);
        N.fluxWant(type);
    },
    unsubscribe(type, fn) { C.fluxListeners.get(type)?.delete(fn); },
    dispatch(action) {
        if (!action?.type) return Promise.resolve();
        if (action.type === "CREATE_PENDING_REPLY") {
            // Phoenix starts replies itself: run its own Reply command (only inside a message click).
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
    // other Vencord types show as a message.
    show(data) {
        const message = String(data?.message ?? data?.text ?? data ?? "");
        const type = data?.type ?? data?.variant;
        const kind = type === "success" ? 1 : type === "failure" || type === "critical" || type === "error" ? 2 : 0;
        if (!N.toast?.(message, kind)) console.info(`toast: ${message}`);
    },
    pop() {},
    create: (message, type, options) => ({ message, type, id: Toasts.genId(), options }),
};
// Both of Vencord's forms: showToast(message, Toasts.Type.SUCCESS) and the current
// showToast({ text, variant: "success" | "critical" | ... }).
export function showToast(message, type) {
    Toasts.show(message && typeof message === "object" ? message : { message, type });
}

export const Clipboard = { copy: text => N.copy(String(text)), SUPPORTS_COPY: true };
export const ClipboardUtils = Clipboard;

export {
    UserStore, ChannelStore, GuildStore, GuildMemberStore, RelationshipStore, PresenceStore, SessionsStore, SpotifyStore,
    MessageStore, ReadStateStore, SelectedChannelStore, SelectedGuildStore, TypingStore, UserGuildSettingsStore,
    VoiceStateStore, DraftStore, DraftType, ApplicationStreamingStore, ApplicationStreamPreviewStore, PermissionStore, PermissionsBits, GuildRoleStore, GuildMemberCountStore, EmojiStore,
} from "cinder/stores";

// UserUtils.getUser: from the store, else GET /users/:id through Phoenix's client.
import { UserStore as _Users } from "cinder/stores";
import { RestAPI as RestAPI_ } from "cinder/rest";
// Users fetched over REST: one request per id at a time, kept 10 minutes; ids Discord does not
// know (404) are remembered too, so plugins that check many ids do not repeat requests.
const _fetchedUsers = new Map();   // id -> { at, promise }
function fetchUser(id) {
    const hit = _fetchedUsers.get(id);
    if (hit && Date.now() - hit.at < 600_000) return hit.promise;
    const promise = RestAPI_.get({ url: `/users/${id}` }).then(r => r.body, e => {
        if (e?.status !== 404) _fetchedUsers.delete(id);   // retry later after a transient failure
        throw e;
    });
    promise.catch(() => { });
    _fetchedUsers.set(id, { at: Date.now(), promise });
    if (_fetchedUsers.size > 2000) _fetchedUsers.delete(_fetchedUsers.keys().next().value);
    return promise;
}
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
export function TextInput({ value, defaultValue, onChange, placeholder, name, id, type, style }) {
    return C.h("input", { type: type ?? "text", value, defaultValue, placeholder, name, id, style, onChange: e => onChange?.(e.currentTarget.value, name) });
}
export function TextArea(props) { return TextInput({ ...props, type: "text" }); }
export const moment = undefined;
// No live re-render on Phoenix: the getter runs each time Cinder asks the plugin for its output.
export const useStateFromStores = (stores, getState) => getState();
// Phoenix draws no tooltip for plugin output yet: only the children are shown. A render-function
// child gets empty tooltip props, as Discord's Tooltip passes them.
export function Tooltip({ children }) { return typeof children === "function" ? children({}) : children ?? null; }
Tooltip.Colors = {}; Tooltip.Positions = {};
export const TooltipContainer = ({ children }) => children ?? null;
// Discord's status colours (its useStatusFillColor hook, found by Vencord with mapMangledModule).
const STATUS_COLORS = { online: "#23a55a", idle: "#f0b232", dnd: "#f23f43", streaming: "#593695", offline: "#80848e", invisible: "#80848e" };
export const useStatusFillColor = status => STATUS_COLORS[status] ?? STATUS_COLORS.offline;

// Vencord's MessageActions (startEditMessage, deleteMessage). Editing runs Phoenix's own Edit
// command, which only works while Phoenix handles a click on that message (a message click
// handler such as MessageClickActions); elsewhere it is logged and ignored. Deleting goes through
// Discord's API (Phoenix's REST client).
export const MessageActions = {
    startEditMessage(channelId, messageId) {
        if (!C.queueUiCommand?.({ cmd: "edit", id: messageId })) console.warn("MessageActions.startEditMessage: only available from a message click");
    },
    endEditMessage() { },
    deleteMessage(channelId, messageId) {
        return RestAPI_.del({ url: `/channels/${channelId}/messages/${messageId}` });
    },
    // Reply options for sendMessage from a PendingReplyStore entry (Vencord's shape).
    getSendMessageOptionsForReply(reply) {
        if (!reply?.message) return {};
        return {
            messageReference: { channel_id: reply.channel?.id ?? reply.message.channel_id, message_id: reply.message.id },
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

export const AuthenticationStore = { getId: () => _Users.getCurrentUser()?.id, getName: () => "AuthenticationStore" };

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
