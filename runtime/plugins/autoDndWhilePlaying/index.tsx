/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// Cinder: Vencord reacts to Discord's game detection (RUNNING_GAMES_CHANGE) and changes your synced
// status setting. Phoenix has no such event for plugins, but the presence it sends carries a
// "Playing" activity (type 0) while it detects a game, so that is the detector: the presence goes
// out unchanged. The status setting is changed as in Vencord, through Discord's settings API (PATCH
// /users/@me/settings-proto/1, PreloadedUserSettings.status.status), so other sessions and
// Phoenix's own status menu follow. The game rules are Vencord's; as plugins can't read Discord's
// Registered Games, the list shows the games this plugin has seen (their names stay on this computer).
// The current setting comes from READY and later updates; Phoenix
// identifies with the settings version it has cached, so READY often leaves the proto out, and then
// it is fetched (GET /users/@me/settings-proto/1) when first needed. Discord resets whatever is missing
// from the group of settings it is sent, and the custom status and activity sharing are in this one: so
// it is read right before each change and sent back whole, with only the status and its times changed.
// A change waits a few seconds,
// so a presence that flaps does not send several. Only Phoenix's own "Playing" activity counts:
// plugins see the presence in folder order, so CustomRPC's is added after this one looks.
// All of this is about one account: after a switch to another, nothing of the old one's status is used
// or put back. The old account then keeps the status this plugin gave it until it signs in again, as a request
// made now would go out as the new one.
// Except when both are connected (cinder/accounts): then no status can be changed at all. The plugin says
// so, as you may think you are invisible, and catches up when one is left: what it couldn't set, and the
// old status of the account that is left.

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { isConnected, onAccountsChange, tellRefused, twoAccounts } from "cinder/accounts";
import { accountGeneration } from "cinder/stores";
import { FluxDispatcher, RestAPI, Select, TextInput, UserStore, useState } from "@webpack/common";

const logger = new Logger("AutoDNDWhilePlaying");
const SETTLE_MS = 3000;
const GAMES_MS = 20000;   // after a start: so long Discord has to find a game that still runs
const AGAIN_MS = [10000, 30000, 90000, 270000, 600000];   // after a request that failed, the last one from then on

interface Game { key: string; name: string; }
type GameRule = "set" | "block";
type GameRules = Record<string, { name: string; rule: GameRule; }>;
const ruleOptions = [
    { label: "Default", value: "default" },
    { label: "Set status", value: "set" },
    { label: "Block changes", value: "block" }
];
const MAX_SEEN = 200;

let savedStatus: string | null = null;  // what to put back; null once you picked something yourself
let lastStatus: string | null = null;   // the synced status setting, as last seen or written (null: not known)
let shown: string | null = null;        // the status in the last presence that went out
// playing: whether the games that run, by their rules, are to change the status.
let games: Game[] = [], active = false;
let playing = false, timer: any = null, seenPresence = false;
let retry: any = null, failed = 0;   // the next try for what is owed, and how many didn't work
// With savedStatus: until when it was set, and since when (raw, as Discord wrote it). For account `whose`.
let savedTimes: { whose: string | null, status: string, expires: number, created: number[] } | null = null;

// Every question to Discord takes a moment, and its answer counts only if nothing moved meanwhile. A
// decision (apply) therefore changes nothing above until its write goes out, and it is dropped when one
// of these is no longer what it was at its start:
let gen = accountGeneration();   // the account all of this is about
let login = 0;                   // sign-ins (IDENTIFY), a reconnect of the same account too
let choice = 0;                  // status changes that weren't this plugin's: what you picked last always wins
let deciding: object | null = null;   // the decision at work

// From IDENTIFY to its READY nobody has said yet whose connection it is: nothing is decided or written
// then, only the last presence that went out is kept (identified), and that a decision is due (owed).
let connecting = false, identified: any = null, owed = false;

// Another account signed in beside the one whose status this plugin holds: what to put back on that one, if
// it is the one that is left. whose: the account of savedStatus. as: the account that is left, when it isn't
// the one that signed in last (UserStore knows only that one).
let left: { id: string, status: string, ours: string | null } | null = null;
let whose: string | null = null, as: string | null = null;
let looking: any = null, tries = 0, unlisten: (() => void) | null = null;
const LOOK_AGAIN_MS = 30000, LOOKS = 10;

// What this plugin changed, for each account: written down as the change goes out, and forgotten once it is put back or you
// picked another status. So a game that runs while Discord quits or crashes doesn't leave you on Do Not Disturb. set, at:
// the status it set and since when, as Discord has it. A status you picked yourself has a time of its own, also the same
// one and on another device: then nothing is put back.
interface Kept { back: string; expires: number; created: number[]; set: string; at: number[]; }
const KEY = "AutoDNDWhilePlaying_changed";
let kept: Record<string, Kept> = {}, loaded: Promise<void> | null = null;
let writing: Kept | null = null;   // the change that is on its way: Discord can tell of it before it answers
const me = (): string | undefined => as ?? UserStore.getCurrentUser()?.id;
const changedHere = (): Kept | undefined => kept[me() ?? ""];

function keep(id: string | null | undefined, changed: Kept | undefined) {
    if (!id || !changed && !kept[id]) return;
    if (changed) kept[id] = changed;
    else delete kept[id];
    DataStore.set(KEY, kept).catch(e => logger.error("Failed to save the status to put back", e));
}
const same = (a: number[], b: number[]) => a.length === b.length && a.every((byte, i) => byte === b[i]);
// Whether the setting still is what this plugin made of it, as far as it says. sure: only if it says so.
function isOurs(proto: string, changed: Kept | undefined, status: string, sure = false) {
    const { expires, created } = timesOf(proto);   // (throws when it can't be read: that says nothing about you)
    if ((statusOf(proto) || "online") !== status) return false;
    if (!changed) return !sure;
    return !expires && (created.length && changed.at.length ? same(created, changed.at) : !sure);
}
// A change of an earlier run of Discord, or one whose answer got lost: known again.
function adopt(id: string, changed: Kept) {
    logger.info(`${changed.set} is from this plugin: ${changed.back} is still to put back`);
    whose = id;
    savedStatus = changed.back;
    savedTimes = { whose: id, status: changed.back, expires: changed.expires, created: changed.created };
    lastStatus = changed.set;
}
function pickUp() {
    if (active && !connecting && changedHere() && !savedStatus && !timer) timer = setTimeout(apply, GAMES_MS);
}

function calm() {
    clearTimeout(retry);
    retry = null;
    failed = 0;
}
// A request failed: no READY may come for a long time, so it is tried again, less and less often.
function again() {
    owed = true;
    clearTimeout(retry);
    retry = setTimeout(() => { retry = null; if (owed && !timer) void apply(); }, AGAIN_MS[Math.min(failed++, AGAIN_MS.length - 1)]);
}

// Whether another account is in than the one all of the above is about: then it is forgotten.
function switched() {
    if (gen === accountGeneration()) return false;
    gen = accountGeneration();
    if (savedStatus && whose && twoAccounts()) {
        left = { id: whose, status: savedStatus, ours: lastStatus };
        logger.info("another account beside this one: its status is put back if it is the one that is left");
    } else if (savedStatus) logger.info("another account: the status to put back is forgotten");
    as = whose = null;
    savedStatus = lastStatus = shown = deciding = null;
    clearTimeout(timer);
    timer = null;
    calm();
    playing = owed = false;
    games = [];
    return true;
}

function identify(presence: any) {
    login++;
    connecting = true;
    identified = presence ?? null;
    if (timer || deciding) owed = true;
    calm();
    clearTimeout(timer);
    timer = deciding = null;
}

function ready() {
    const presence = identified, due = !switched() && owed;
    connecting = owed = false;
    identified = null;
    see(presence, "IDENTIFY");
    if (due && !timer) timer = setTimeout(apply, SETTLE_MS);   // (a reconnect of the same account)
    if (left && !twoAccounts()) look();
}

// Nothing else says that requests work again when the connection comes back with the same session.
function resumed() {
    if (switched() || !owed || connecting) return;
    calm();
    if (!timer) timer = setTimeout(apply, SETTLE_MS);
}

// What isn't done while it isn't clear which account this is, in your words: once for each (cinder/accounts).
const NAMES: Record<string, string> = { online: "Online", idle: "Idle", dnd: "Do Not Disturb", invisible: "Invisible" };
const nameOf = (status: string) => NAMES[status] ?? status;
function sorry(target: string, back: boolean) {
    const why = "Cinder isn't sure yet which account this is";
    if (back) return `AutoDNDWhilePlaying couldn't put your status back to ${nameOf(target)}: ${why}. It does once that is clear.`;
    if (target === "invisible") return `You are still visible to others: AutoDNDWhilePlaying couldn't set you to Invisible, as ${why}.`;
    return `Your status is still the one from before the game: AutoDNDWhilePlaying couldn't set ${nameOf(target)}, as ${why}.`;
}
function held() {
    const target = playing ? settings.store.statusToSet as string : savedStatus;
    if (!target || target === lastStatus || playing && lastStatus === "invisible") return;
    logger.info(`${playing ? "playing" : "stopped playing"}: not sure which account this is, nothing written`);
    tellRefused("AutoDNDWhilePlaying", sorry(target, !playing));
}

// One account is left, and maybe not the one that signed in last: asks which one it is, and goes on for that
// one. Phoenix's requests may still go out as the one that is gone for a moment, so it asks again.
function accountsChanged() {
    clearTimeout(looking);
    looking = null;
    tries = 0;
    if (!twoAccounts() && (left || owed)) look();
}
async function look() {
    clearTimeout(looking);
    looking = null;
    const waiting = left, at = login, before = choice;
    const stands = () => left === waiting && at === login && !connecting && !twoAccounts();
    let id: string | undefined, status: string | undefined;
    try {
        id = (await RestAPI.get({ url: "/users/@me" }))?.body?.id;
        if (id && !isConnected(id)) id = undefined;   // (still the one that is gone)
        if (waiting && id === waiting.id) {
            const proto = (await RestAPI.get({ url: "/users/@me/settings-proto/1" }))?.body?.settings;
            if (typeof proto === "string") status = statusOf(proto) || "online";
        }
    } catch (e) {
        logger.error("Failed to ask Discord which account is left", e);
    }
    if (!stands()) return;
    if (waiting && status !== undefined) {
        left = null;
        if (before !== choice || status !== waiting.ours) return logger.info("one account is left, you picked its status meanwhile: kept");
        logger.info(`one account is left: its status is still to put back (${status} -> ${waiting.status})`);
        as = whose = waiting.id;
        savedStatus = waiting.status;
        lastStatus = status;
        owed = false;
        if (!timer) timer = setTimeout(apply, SETTLE_MS);
        return;
    }
    if (owed && id && !left) {
        if (id !== (as ?? UserStore.getCurrentUser()?.id)) {   // nothing is known about its status yet
            as = id;
            savedStatus = lastStatus = whose = null;
        }
        owed = false;
        if (!timer) timer = setTimeout(apply, SETTLE_MS);
    }
    if (!left && !owed) return;
    if (++tries < LOOKS) looking = setTimeout(look, LOOK_AGAIN_MS);
    else if (left) {
        left = null;
        logger.info("the account whose status was to put back is gone: forgotten");
        if (owed) look();
    }
}

const rulesNow = (): GameRules => {
    const rules = settings.store.gameRules;
    return rules && typeof rules === "object" ? rules : {};
};

// Vencord's: by the game's id, else by its name (a rule from before Discord knew the id).
function getGameRule(game: Game, rules: GameRules) {
    return (Object.hasOwn(rules, game.key) ? rules[game.key] : Object.values(rules).find(entry => entry?.name === game.name))?.rule;
}

function setGameRule(key: string, name: string, rule: GameRule | "default") {
    const rules = { ...rulesNow() };
    if (rule === "default") delete rules[key];
    else rules[key] = { name, rule };
    settings.store.gameRules = rules;
}

// Vencord's handleRunningGamesChange: whether these games change the status.
function changesStatus(running: Game[]) {
    const rules = rulesNow(), found = running.map(game => getGameRule(game, rules));
    if (!found.length || found.includes("block")) return false;
    return !Object.values(rules).some(entry => entry?.rule === "set") || found.includes("set");
}

const seenGames = (): Game[] => Array.isArray(settings.store.gamesSeen) ? settings.store.gamesSeen : [];

// Keeps the games for the list in the settings, the last ones first.
function remember(running: Game[]) {
    const seen = seenGames(), fresh = running.filter(g => !seen.some(s => s.key === g.key && s.name === g.name));
    if (fresh.length) settings.store.gamesSeen = [...fresh, ...seen.filter(s => !fresh.some(g => g.key === s.key))].slice(0, MAX_SEEN);
}

// Something that decides about the status is different: decided again once it has settled.
function decide(why: string, again = false) {
    const now = changesStatus(games);
    if (now === playing && !(again && now)) return;
    playing = now;
    logger.info(`${now ? "playing" : "not playing"} (${why}); deciding in ${SETTLE_MS / 1000} s`);
    clearTimeout(timer);
    timer = setTimeout(apply, SETTLE_MS);
}

function GameList() {
    const { gameRules } = settings.use(["gameRules"]);
    const [search, setSearch] = useState("");

    const rows = new Map<string, { name: string; seen: boolean; }>();
    for (const [key, entry] of Object.entries(gameRules ?? {})) rows.set(key, { name: entry?.name || key, seen: false });
    for (const { key, name } of seenGames()) rows.set(key, { name, seen: true });

    const query = search.trim().toLocaleLowerCase();
    const filteredGames = Array.from(rows)
        .filter(([, game]) => game.name.toLocaleLowerCase().includes(query))
        .sort(([, a], [, b]) => a.name.localeCompare(b.name));

    return (
        <Flex flexDirection="column" gap="12px">
            <Paragraph>By default, your status is changed for all games.</Paragraph>
            <Paragraph>• If you set a game to "Set status", only games set to "Set status" will change your status.</Paragraph>
            <Paragraph>• If you set a game to "Block changes", your status will not be changed while that game is running.</Paragraph>

            <Flex gap="8px">
                <TextInput value={search} onChange={setSearch} placeholder="Search games..." />
                <Button variant="secondary" disabled={!Object.keys(gameRules ?? {}).length} onClick={() => { settings.store.gameRules = {}; }}>
                    Reset all
                </Button>
            </Flex>

            {!filteredGames.length
                ? <Paragraph>{query ? `No games match "${search}"` : "Play a game while this plugin is on to see it here."}</Paragraph>
                : filteredGames.map(([key, { name, seen }]) => (
                    <Flex key={key} gap="8px" alignItems="center">
                        <div style={{ width: 160, flexShrink: 0 }}>
                            <Select
                                options={ruleOptions}
                                isSelected={value => value === (gameRules?.[key]?.rule ?? "default")}
                                select={value => setGameRule(key, name, value as GameRule | "default")}
                                serialize={value => value}
                                closeOnSelect
                            />
                        </div>
                        <Flex flexDirection="column" gap="2px">
                            <Paragraph>{name}</Paragraph>
                            {!seen && <Paragraph size="xs">Not played yet. Choose "Default" to remove this rule.</Paragraph>}
                        </Flex>
                    </Flex>
                ))}
        </Flex>
    );
}

function GameRulesSection() {
    const [open, setOpen] = useState(false);
    return (
        <Flex flexDirection="column" gap="12px">
            <div style={{ width: "100%" }} onClick={() => setOpen(!open)}>
                <Paragraph weight="medium" size="md">{`${open ? "▾" : "▸"} Game rules`}</Paragraph>
            </div>
            {open && <GameList />}
        </Flex>
    );
}

const recheck = () => { if (active) decide("settings", true); };

const settings = definePluginSettings({
    statusToSet: {
        type: OptionType.SELECT,
        description: "Status to set while playing a game",
        onChange: recheck,
        options: [
            { label: "Online", value: "online" },
            { label: "Idle", value: "idle" },
            { label: "Do Not Disturb", value: "dnd", default: true },
            { label: "Invisible", value: "invisible" },
        ]
    },
    gameRules: {
        type: OptionType.COMPONENT,
        default: {} as GameRules,
        component: () => <GameRulesSection />,
        onChange: () => { if (active) decide("game rules"); }
    }
}).withPrivateSettings<{ gamesSeen?: Game[]; }>(["gamesSeen"]);

// ---- PreloadedUserSettings.status.status (fields 11 > 1 > 1: a StringValue) ----
const STATUS = 11;

function bytesOf(base64: string) {
    const s = atob(base64), b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
    return b;
}

// The fields in b[start, end): the number, the wire type, where it starts with its key, its content and its end.
interface Field { no: number; wire: number; from: number; at: number; end: number; }
function fieldsOf(b: Uint8Array, start = 0, end = b.length): Field[] {
    let i = start;
    const found: Field[] = [];
    const varint = () => { let r = 0, m = 1, c; do { if (i >= end) throw new Error("truncated"); c = b[i++]; r += (c & 0x7f) * m; m *= 128; } while (c & 0x80); return r; };
    while (i < end) {
        const from = i, key = varint(), wire = key & 7;
        let at = i;
        if (wire === 0) varint();
        else if (wire === 2) { const len = varint(); at = i; i += len; }
        else if (wire === 1) i += 8;
        else if (wire === 5) i += 4;
        else throw new Error("unknown wire type");
        if (i > end) throw new Error("truncated");
        found.push({ no: Math.floor(key / 8), wire, from, at, end: i });
    }
    return found;
}

// The last length-delimited field `field` in b[start, end), as [start, end); null when missing.
function lastField(b: Uint8Array, field: number, start: number, end: number): [number, number] | null {
    const f = fieldsOf(b, start, end).filter(f => f.no === field && f.wire === 2).pop();
    return f ? [f.at, f.end] : null;
}

// The status setting in a PreloadedUserSettings proto (base64); undefined when it is not in it.
export function statusOf(base64: string): string | undefined {
    try {
        const b = bytesOf(base64);
        const status = lastField(b, STATUS, 0, b.length);
        const value = status && lastField(b, 1, status[0], status[1]);
        const str = value && lastField(b, 1, value[0], value[1]);
        if (!str) return value ? "" : undefined;
        let s = "";
        for (let i = str[0]; i < str[1]; i++) s += String.fromCharCode(b[i]);
        return s;
    } catch { return undefined; }
}

// StatusSettings: status 1, custom_status 2, show_current_game 3, status_expires_at_ms 4 (a fixed64),
// status_created_at_ms 5 (a UInt64Value).
const EXPIRES = 4, CREATED = 5;
const varintOf = (n: number) => { const out: number[] = []; while (n > 0x7f) { out.push(n % 128 | 0x80); n = Math.floor(n / 128); } out.push(n); return out; };
const message = (no: number, body: number[]) => [no << 3 | 2, ...varintOf(body.length), ...body];

// The status group in a proto, field by field. Throws when it can't be read: then nothing may be written.
function statusFields(base64: string) {
    const b = bytesOf(base64);
    return fieldsOf(b).filter(f => f.no === STATUS && f.wire === 2)
        .flatMap(g => fieldsOf(b, g.at, g.end).map(f => ({ ...f, raw: [...b.subarray(f.from, f.end)], body: [...b.subarray(f.at, f.end)] })));
}

// Until when the status in it is set (0: for good) and since when.
export function timesOf(base64: string) {
    const fields = statusFields(base64), expires = fields.filter(f => f.no === EXPIRES && f.wire === 1).pop();
    return {
        expires: expires ? expires.body.reduceRight((n, byte) => n * 256 + byte, 0) : 0,
        created: fields.filter(f => f.no === CREATED).pop()?.raw ?? [],
    };
}

// What to send for another status: the whole group from `base64`, as what is left out would be reset, with
// this status and these times (none: for good). The other groups stay as they are when they aren't sent.
export function withStatus(base64: string, status: string, expires = 0, created: number[] = []) {
    const rest = statusFields(base64).filter(f => ![1, EXPIRES, CREATED].includes(f.no)).flatMap(f => f.raw);
    const until: number[] = [];
    for (let i = 0, n = expires; expires && i < 8; i++, n = Math.floor(n / 256)) until.push(n % 256);
    const group = [...message(1, message(1, [...status].map(c => c.charCodeAt(0) & 0xff))), ...rest,
        ...until.length ? [EXPIRES << 3 | 1, ...until] : [], ...created];
    let out = "";
    for (const byte of message(STATUS, group)) out += String.fromCharCode(byte);
    return btoa(out);
}
const createdNow = () => message(CREATED, [1 << 3, ...varintOf(Date.now())]);

// The status in a USER_SETTINGS_PROTO_UPDATE, undefined when it doesn't say.
function updatedStatus(e: any): string | undefined {
    if (e?.settings?.type !== 1 || typeof e.settings.proto !== "string") return undefined;
    // A partial update leaves out what did not change; a full one leaves out defaults.
    return statusOf(e.settings.proto) || (e.partial ? undefined : "online");
}

// Vencord's handleUserSettingsChange: a status picked meanwhile is not put back later.
function seeStatus(status: string, proto: string) {
    const id = me();
    if (writing && changedHere() === writing && status === writing.set) {   // (should the server have its own time for it: that one counts)
        try {
            const { expires, created } = timesOf(proto);
            if (!expires && created.length && !same(created, writing.at)) keep(id, writing = { ...writing, at: created });
        } catch { }
    }
    const changed = changedHere();
    let ours = false, picked = false;   // as far as its time says
    try {
        ours = !!changed && isOurs(proto, changed, changed.set, true);
        picked = !!changed && !ours && !isOurs(proto, changed, status);
    } catch { }
    if (ours && !savedStatus) {
        adopt(id as string, changed as Kept);
        if (!playing && !timer) timer = setTimeout(apply, GAMES_MS);
        return;
    }
    if (status === lastStatus && !(savedStatus && picked)) return;
    if (lastStatus !== null) {
        choice++;
        owed = false;
        calm();
    }   // (else it was only not known yet)
    lastStatus = status;
    savedStatus = null;
    if (!ours && !twoAccounts() && (picked || status !== changed?.set)) keep(id, undefined);
}

// You went invisible and the setting hasn't come back from Discord yet: the presence is there first.
const hidden = () => shown === "invisible" && lastStatus !== "invisible";

// Whether requests go out as the account Cinder knows. Between a sign-out and the next IDENTIFY they may
// already go out as somebody else, so a status is read and written only after a yes to this.
async function isMe() {
    const account = me();
    const id = (await RestAPI.get({ url: "/users/@me" }))?.body?.id;
    if (!account || id !== account) return false;
    whose = account;
    return true;
}

// The status to put back. One that was only set for some time, which is over: Online, as Discord does.
function due(status: string | null, id: string | null | undefined) {
    const times = savedTimes;
    return status && times && times.whose === id && times.status === status && times.expires > 0 && times.expires <= Date.now() ? "online" : status;
}

// The settings as they are now, which a change is made to.
async function current(): Promise<string> {
    const proto = (await RestAPI.get({ url: "/users/@me/settings-proto/1" }))?.body?.settings;
    if (typeof proto !== "string") throw new Error("Discord's answer has no settings");
    return proto;
}

// Whether it is set. proto: from current(). changed: what is kept of a change; null: a status is put back, with its times.
async function write(proto: string, status: string, changed: Kept | null, refused: string) {
    try {
        const times = !changed && savedTimes?.whose === whose && savedTimes.status === status ? savedTimes : null;
        const settings = times ? withStatus(proto, status, times.expires, times.created) : withStatus(proto, status, 0, changed?.at ?? createdNow());
        const id = whose;
        if (changed) keep(id, changed);
        writing = changed;
        const r = await RestAPI.patch({ url: "/users/@me/settings-proto/1", body: { settings }, refused });
        logger.info(`status set to ${status} (HTTP ${r?.status})`);
        failed = 0;
        const now = r?.body?.settings;
        if (!changed) keep(id, undefined);
        else if (typeof now === "string" && id && kept[id] === writing && statusOf(now) === status) keep(id, { ...changed, at: timesOf(now).created });
        return true;
    } catch (e: any) {
        if (e?.twoAccounts) logger.info(`status ${status} not set: not sure which account this is`);
        else logger.error(`Failed to set status ${status}`, e);
        return false;
    } finally {
        writing = null;
    }
}

// Vencord's RUNNING_GAMES_CHANGE handler, on the detected state once it has settled.
async function apply() {
    timer = null;
    clearTimeout(retry);
    retry = null;
    if (switched()) return;
    if (connecting) { owed = true; return; }
    if (twoAccounts()) {
        owed = true;
        return held();
    }
    owed = false;
    const run = deciding = { login, choice };
    // (a timer: the game began or ended meanwhile, and that decision is the one that counts)
    const stands = () => deciding === run && !timer && !connecting && login === run.login && choice === run.choice && gen === accountGeneration();
    try {
        if (lastStatus === null) {
            // READY did not carry it.
            logger.info("status setting not known yet, fetching it");
            const proto = (await RestAPI.get({ url: "/users/@me/settings-proto/1" }))?.body?.settings;
            const mine = await isMe();
            if (!stands()) return;
            if (!mine) { owed = true; return; }
            if (lastStatus === null && typeof proto === "string") {   // (an update meanwhile wins)
                lastStatus = statusOf(proto) || "online";
                logger.info(`status setting fetched: ${lastStatus}`);
            }
            if (lastStatus === null) return logger.info("status setting still not known: nothing changed");
        }
        const before = changedHere(), id = me() as string;
        if (before && !savedStatus) {
            // Changed before Discord was started again, or its answer got lost: whether it is still so.
            const proto = await current();
            const mine = await isMe();
            if (!stands()) return;
            if (!mine) { owed = true; return; }
            if (isOurs(proto, before, before.set, true)) adopt(id, before);
            else {
                logger.info("the status isn't this plugin's any more: kept");
                keep(id, undefined);
                lastStatus = statusOf(proto) || "online";
            }
        }
        let status = lastStatus as string;
        const target = playing ? settings.store.statusToSet as string : due(savedStatus, whose);
        const what = playing ? "playing" : "stopped playing";
        if (!target) return logger.info(`${what}: nothing to put back (${status})`);
        if (status === target) {
            if (!playing) {
                savedStatus = null;
                keep(id, undefined);
            }
            return logger.info(`${what}: already ${status}`);
        }
        if (playing && status === "invisible") return logger.info("playing: invisible, left alone");
        const proto = await current();
        const mine = await isMe();
        if (!stands() || hidden()) return logger.info(`${what}: something changed meanwhile, nothing written`);
        if (!mine) {
            owed = true;
            return logger.info(`${what}: not the account this status is for, nothing written`);
        }
        const now = statusOf(proto) || "online";
        if (savedStatus && !isOurs(proto, kept[id], status)) {
            logger.info(`${what}: you picked a status meanwhile (${now}): kept`);
            savedStatus = null;
            lastStatus = now;
            return keep(id, undefined);
        }
        if (now !== status) {   // (only when it is about to be changed for a game: that is the one to come back to)
            lastStatus = status = now;
            if (now === target || now === "invisible") return logger.info(`${what}: it is ${now}, left alone`);
        }
        logger.info(`${what}: ${status} -> ${target}`);
        const old = savedStatus, had = kept[id];
        if (playing && !old) savedTimes = { whose, status, ...timesOf(proto) };
        savedStatus = playing ? old ?? status : null;
        lastStatus = target;
        const times = savedTimes?.whose === id && savedTimes.status === savedStatus ? savedTimes : null;
        const changed = playing ? { back: savedStatus as string, expires: times?.expires ?? 0, created: times?.created ?? [], set: target, at: createdNow() } : null;
        if (!await write(proto, target, changed, sorry(target, !playing)) && choice === run.choice && gen === accountGeneration() && lastStatus === target) {
            savedStatus = old;   // it is still as it was
            lastStatus = status;
            if (had && changed) keep(id, had);   // (else the change may have got there: what is kept shows it)
            if (twoAccounts()) owed = true;   // (accountsChanged goes on)
            else again();
        }
    } catch (e) {
        if (deciding === run) again();
        logger.error("Failed to ask Discord before a status change", e);
    } finally {
        if (deciding === run) deciding = null;
    }
}

// The plugin is switched off while it holds the status: put back, unless you pick one meanwhile. Its own
// handlers no longer run then, so this listens for itself.
async function putBack(status: string, ours: string | null, id?: string, sure = false) {
    const refused = `AutoDNDWhilePlaying is off, but your status is still ${nameOf(ours ?? "")}: Cinder isn't sure yet which account this is, so it couldn't put it back to ${nameOf(status)}. Please change it yourself.`;
    if (twoAccounts()) return tellRefused("AutoDNDWhilePlaying", refused);
    const account = gen, changed = id ? kept[id] : changedHere(), whoseIs = id ?? me();
    let picked = false;
    const watch = (e: any) => { const now = updatedStatus(e); if (now && now !== ours) picked = true; };
    FluxDispatcher.subscribe("USER_SETTINGS_PROTO_UPDATE", watch);
    try {
        const proto = await current();
        const mine = id ? (await RestAPI.get({ url: "/users/@me" }))?.body?.id === id && isConnected(id) : await isMe();
        if (!mine || picked || account !== accountGeneration()) return logger.info("stopped: something changed meanwhile, nothing written");
        if (!isOurs(proto, changed, ours ?? "", sure)) {
            logger.info("stopped: you picked a status meanwhile, kept");
            return keep(whoseIs, undefined);
        }
        whose = id ?? whose;
        const back = due(status, whose) as string;
        logger.info(`stopped: ${ours} -> ${back}`);
        await write(proto, back, null, refused);
    } catch (e) {
        logger.error("Failed to ask Discord before a status change", e);
    } finally {
        FluxDispatcher.unsubscribe("USER_SETTINGS_PROTO_UPDATE", watch);
    }
}

function see(presence: any, from: string) {
    if (connecting) {
        identified = presence ?? identified;
        return;
    }
    switched();
    if (typeof presence?.status === "string") shown = presence.status;
    if (!presence || !Array.isArray(presence.activities)) return;
    games = presence.activities.filter((a: any) => a?.type === 0).map((a: any) => {
        const name = String(a.name ?? "");
        return { key: String(a.application_id || name), name };
    });
    const types = presence.activities.map((a: any) => a?.type).join(",") || "none";
    if (!seenPresence) {
        seenPresence = true;
        logger.info(`first presence (${from}): activity types ${types}`);
    }
    remember(games.filter(g => g.name));
    decide(`${from}, activity types ${types}`);
}

export default definePlugin({
    name: "AutoDNDWhilePlaying",
    description: "Automatically updates your online status (online, idle, dnd) when launching games",
    tags: ["Activity", "Utility"],
    authors: [Devs.thororen, Devs.Guliveer],
    privacy: [
        { text: "Changes the status others see while you play a game." },
        { text: "Remembers the names of the games you played, on this computer only, to list them in its settings." },
        { text: "Remembers the status you had before a game until it is put back, on this computer only." },
    ],
    security: [],
    settings,

    flux: {
        READY(e: any) {
            ready();
            void loaded?.then(pickUp);
            if (typeof e?.userSettingsProto !== "string") {
                logger.info("READY has no userSettingsProto: the status setting is fetched when needed");
                return;
            }
            seeStatus(statusOf(e.userSettingsProto) || "online", e.userSettingsProto);   // not in it: Discord's default
            logger.info(`READY: status setting ${lastStatus}`);
        },
        RESUMED: resumed,
        USER_SETTINGS_PROTO_UPDATE(e: any) {
            switched();
            const status = updatedStatus(e);
            if (!status) return;
            if (connecting) {   // whose it is isn't known: nothing of before counts any more
                choice++;
                savedStatus = lastStatus = null;
                return;
            }
            if (lastStatus === null && retry) {   // (it may be your choice, made since the last try)
                owed = false;
                calm();
            }
            seeStatus(status, e.settings.proto);
            logger.info(`status setting updated: ${lastStatus}`);
        },
    },

    // Only watched: whether Phoenix's presence has a game in it. Nothing is changed.
    gatewaySend: {
        IDENTIFY(d: any) { identify(d?.presence); },
        PRESENCE_UPDATE(d: any) { see(d, "op 3"); },
    },

    start() {
        active = true;
        gen = accountGeneration();
        unlisten = onAccountsChange(accountsChanged);
        loaded ??= DataStore.get<Record<string, Kept>>(KEY).then(saved => { kept = { ...saved, ...kept }; }, e => logger.error("Failed to read the status to put back", e));
        void loaded.then(pickUp);
    },

    stop() {
        active = false;
        switched();
        unlisten?.();
        clearTimeout(looking);
        if (left) void putBack(left.status, left.ours, left.id);
        left = looking = whose = unlisten = null;
        // The status this plugin changed goes back (as when the game stops): with savedStatus kept,
        // the next start's first status update would only forget it.
        const changed = changedHere();
        if (!connecting && !hidden()) {   // (not while it is open whose status it would be)
            if (savedStatus) void putBack(savedStatus, lastStatus);
            else if (changed && !twoAccounts()) {
                adopt(me() as string, changed);
                void putBack(changed.back, changed.set, undefined, true);
            }
        }
        calm();
        savedStatus = deciding = shown = null;
        connecting = owed = false;
        clearTimeout(timer);
        timer = null;
        playing = false;
        games = [];
        as = null;
        identified = null;
        seenPresence = false;
        lastStatus = null;   // updates are not seen while stopped: fetched again when next needed
    },
});
