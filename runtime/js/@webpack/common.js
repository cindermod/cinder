// Vencord: src/webpack/common. Phoenix has no webpack; these are Cinder's native equivalents.
const C = globalThis.__cinder;
const N = globalThis.__native;

export const Menu = C.Menu;
export const React = { createElement: C.h, Fragment: C.Fragment, useState: v => [v, () => {}], useEffect() {}, useMemo: f => f() };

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
        const d = action.d ?? toGateway(action);
        N.inject(JSON.stringify({ t: action.type, op: 0, d }));
        return Promise.resolve();
    },
};

export const Toasts = {
    Type: { MESSAGE: "message", SUCCESS: "success", FAILURE: "failure", CUSTOM: "custom", CLIP: "clip", LINK: "link", FORWARD: "forward", BOOKMARK: "bookmark", CLOCK: "clock" },
    Position: { TOP: 0, BOTTOM: 1 },
    genId: () => String(Math.random()).slice(2),
    show(data) { console.info(`toast: ${data?.message ?? data}`); },   // TODO: native toast
    pop() {},
    create: (message, type, options) => ({ message, type, id: Toasts.genId(), options }),
};
export function showToast(message, type) { Toasts.show({ message, type }); }

export const Clipboard = { copy: text => N.copy(String(text)), SUPPORTS_COPY: true };
export const ClipboardUtils = Clipboard;

export {
    UserStore, ChannelStore, GuildStore, GuildMemberStore, RelationshipStore, PresenceStore,
    MessageStore, ReadStateStore, SelectedChannelStore, SelectedGuildStore,
    VoiceStateStore, PermissionStore, PermissionsBits, GuildRoleStore, GuildMemberCountStore,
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
export const UserUtils = {
    getUser: id => {
        const u = _Users.getUser(id);
        return u ? Promise.resolve(u) : fetchUser(String(id));
    },
};
export const useState = React.useState, useEffect = React.useEffect, useMemo = React.useMemo;
export const useRef = v => ({ current: v }), useCallback = f => f, useReducer = (r, s) => [s, () => { }];
export const moment = undefined;
