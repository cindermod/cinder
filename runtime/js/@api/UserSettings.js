/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Vencord: src/api/UserSettings.ts. Discord's own settings of your account, by group and name:
//   const ShowCurrentGame = getUserSetting("status", "showCurrentGame");
//   ShowCurrentGame.getSetting();                  // undefined until Discord has said it
//   await ShowCurrentGame.updateSetting(false);    // or updateSetting(old => !old)
// Cinder reads them from what Discord sends (PreloadedUserSettings, a protobuf message). It knows the places
// in SETTINGS (named in https://github.com/dolfies/discord-protos); any other is undefined and can't be changed, which is said in the log once.
import { FluxDispatcher } from "@webpack/common";
import { RestAPI } from "cinder/rest";
import { currentLogin } from "cinder/stores";
import { notHere } from "cinder/missing";
import { proxyLazy } from "@utils/lazy";

const C = globalThis.__cinder;
const SETTINGS_URL = "/users/@me/settings-proto/1";
// "group.name": where it is ([group's field, its field]), how its value is kept there, and Discord's default.
// (a StringValue and a BoolValue are messages around the value, a flag is the value itself)
const text = { find: message, read: b => new TextDecoder().decode(new Uint8Array(last(b, 1, 2) ?? [])), write: (no, v) => field(no, field(1, [...new TextEncoder().encode(v)])) };
const bool = { find: message, read: b => !!last(b, 1, 0), write: (no, v) => field(no, v ? [8, 1] : []) };
const flag = { find: (b, no) => last(b, no, 0), read: n => !!n, write: (no, v) => [...varint(no * 8), v ? 1 : 0] };
const SETTINGS = {
    "status.status": { at: [11, 1], as: text, default: "online" },
    "status.showCurrentGame": { at: [11, 3], as: bool, default: true },
    "textAndImages.messageDisplayCompact": { at: [6, 17], as: bool, default: false },
    "voiceAndVideo.disableStreamPreviews": { at: [5, 10], as: bool, default: false },
    "appearance.developerMode": { at: [13, 2], as: flag, default: false },
};

// ---- protobuf --------------------------------------------------------------------------------------------
const bytesOf = base64 => Array.from(atob(base64), c => c.charCodeAt(0));
function varint(n) { const out = []; while (n > 127) { out.push(n % 128 | 128); n = Math.floor(n / 128); } out.push(n); return out; }
const field = (no, body) => [...varint(no * 8 + 2), ...varint(body.length), ...body];
// A message's fields: [number, wire type, value (a number, or bytes), where it starts and ends].
function* fields(b) {
    let i = 0;
    const number = () => { let n = 0, m = 1, c; do { if (i >= b.length) throw new Error("truncated"); c = b[i++]; n += (c & 127) * m; m *= 128; } while (c & 128); return n; };
    while (i < b.length) {
        const start = i, key = number(), wire = key % 8;
        let value;
        if (wire === 0) value = number();
        else {
            const len = wire === 2 ? number() : wire === 1 ? 8 : wire === 5 ? 4 : NaN;
            if (!(i + len <= b.length)) throw new Error("truncated");
            value = b.slice(i, i += len);
        }
        yield [Math.floor(key / 8), wire, value, start, i];
    }
}
// The last value of a field. One that is there more than once counts as one: the parts of a message are joined.
function last(b, no, wire) {
    let found;
    for (const [n, w, value] of fields(b)) if (n === no && w === wire) found = value;
    return found;
}
function message(b, no) {
    const parts = [...fields(b)].filter(([n, w]) => n === no && w === 2);
    return parts.length ? parts.flatMap(p => p[2]) : undefined;
}

// ---- what Discord said -------------------------------------------------------------------------------------
let login = null, values = {};      // of this login
let asked = null;                   // the login that a question is out for
const listeners = new Set();
const tell = () => { for (const fn of [...listeners]) try { C.callOwned(fn); } catch (e) { C.report("user settings", e); } };
function take(proto, partial) {
    if (login !== currentLogin() && partial) return;   // (one part alone would count as all of them: know() asks)
    if (login !== currentLogin()) { login = currentLogin(); values = {}; }
    try {
        const b = bytesOf(proto);
        for (const [name, { at: [group, no], as, default: none }] of Object.entries(SETTINGS)) {
            const g = message(b, group), v = g && as.find(g, no);
            // A full answer leaves out what is Discord's default, a partial one what did not change.
            if (v !== undefined) values[name] = as.read(v); else if (!partial || g) values[name] = none;
        }
    } catch (e) { return C.report("your Discord settings", e); }
    tell();
}
FluxDispatcher.subscribe("READY", C.unowned(e => { if (typeof e?.userSettingsProto === "string") take(e.userSettingsProto, false); }));
FluxDispatcher.subscribe("USER_SETTINGS_PROTO_UPDATE", C.unowned(e => { if (e?.settings?.type === 1 && typeof e.settings.proto === "string") take(e.settings.proto, !!e.partial); }));
async function fetchAll() {
    const mine = currentLogin();
    const proto = (await RestAPI.get({ url: SETTINGS_URL }))?.body?.settings;
    if (!mine || mine !== currentLogin() || typeof proto !== "string") throw new Error("your Discord settings are not known");
    return proto;
}
const know = C.unowned(() => {
    const mine = currentLogin();
    if (!mine || login === mine || asked === mine) return;
    asked = mine;   // a plugin turned on later missed READY: Discord is asked once
    fetchAll().then(proto => take(proto, false)).catch(e => C.report("your Discord settings", e));
});

// A change sends its whole group, so one waits for the one before: each reads what that left.
let changing = Promise.resolve();
async function change(id, value, mine, owner) {
    const { at: [groupNo, no], as, default: none } = SETTINGS[id];
    const same = () => { if (!mine || mine !== currentLogin()) throw new Error("another account is logged in"); };
    same();
    // The group is sent as it is now with this one changed, so that the others in it stay.
    const g = message(bytesOf(await fetchAll()), groupNo) ?? [], old = as.find(g, no);
    same();
    const next = typeof value === "function" ? C.runAs(owner, value, undefined, old !== undefined ? as.read(old) : none) : value;
    const rest = [...fields(g)].filter(f => f[0] !== no).flatMap(([, , , start, end]) => g.slice(start, end));
    const settings = btoa(String.fromCharCode(...field(groupNo, [...rest, ...as.write(no, next)])));
    same();
    await RestAPI.patch({ url: SETTINGS_URL, body: { settings } });
    if (mine !== currentLogin()) return;
    know();
    if (login === mine) { values[id] = next; tell(); }
}

function definition(group, name) {
    const id = `${group}.${name}`, known = SETTINGS[id];
    const getSetting = () => {
        if (!known) return void notHere(`the Discord setting ${id}`);
        know();
        return login && login === currentLogin() ? values[id] : undefined;
    };
    return {
        userSettingsAPIGroup: group, userSettingsAPIName: name, getSetting,
        useSetting() {
            const [, redraw] = C.useReducer(x => x + 1, 0);
            C.useEffect(() => { const fn = C.claim(redraw); listeners.add(fn); return () => listeners.delete(fn); }, []);
            return getSetting();
        },
        async updateSetting(value) {
            if (!known) { notHere(`the Discord setting ${id}`); throw new Error("Cinder can't change this Discord setting"); }
            const mine = currentLogin(), owner = C.currentOwner();
            const changed = changing.then(() => change(id, value, mine, owner));
            changing = changed.catch(() => { });
            return changed;
        },
    };
}
const made = new Map();
export function getUserSetting(group, name) {
    const id = `${group}.${name}`;
    if (!made.has(id)) made.set(id, definition(group, name));
    return made.get(id);
}
export const getUserSettingLazy = (group, name) => proxyLazy(() => getUserSetting(group, name));
export const UserSettings = Object.fromEntries(Object.keys(SETTINGS).map(id => [id, getUserSetting(...id.split("."))]));
