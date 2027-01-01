/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterSessions (Devs.amia).
 *
 * The new-session notifications work from the session list Phoenix loads itself (Settings >
 * Devices): every session Cinder has not seen before raises a notification, and the list is kept
 * in the same DataStore key as Vencord's. Cinder cannot draw into Discord's Devices page yet, so the
 * names, the exact timestamps and the NEW marks are in a list of the devices in the plugin's
 * settings. It is loaded when it is opened. NEW goes away when it is closed, as with Vencord when
 * Discord's settings close. As in Vencord, the list is checked
 * once at startup and, with the background check on, every few minutes (GET /auth/sessions,
 * through Phoenix's client).
 *
 * Deliberately not like Vencord: on the very first run (no saved session list yet) the sessions
 * found are saved without a notification each; Vencord notifies for every one of them, a flood at
 * install time. Every later start notifies about sessions new since the saved list, as Vencord does.
 */

import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Modal, openModal, RestAPI, showToast, TextInput, Timestamp, Toasts, useEffect, useState, UserStore } from "@webpack/common";
import { onAccountsChange, requestTracker } from "cinder/accounts";
import { accountCertain, accountGeneration, currentAuthSession } from "cinder/stores";
import { clickRevision } from "cinder/ui";

const settings = definePluginSettings({
    backgroundCheck: {
        type: OptionType.BOOLEAN,
        description: "Check for new sessions in the background, and display notifications when they are detected",
        default: false,
        onChange: checkInBackground
    },
    checkInterval: {
        description: "How often to check for new sessions in the background (if enabled), in minutes",
        type: OptionType.NUMBER,
        default: 20,
        onChange: checkInBackground
    },
    devices: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => <DeviceList />
    }
});

type SavedSessions = Map<string, { name: string; isNew: boolean; }>;
// One account's saved sessions. gen: which login they are for; after an account switch they are loaded anew.
interface Saved { gen: number; key: string; sessions: SavedSessions; firstRun: boolean; seen: Set<string>; applied: number; devices?: Session[]; }
interface Session { id_hash: string; client_info?: { os?: string; platform?: string; location?: string; }; approx_last_used_time?: string; }
let saved: Saved | null = null;
let ownSession = "";   // the session an account switch signed in with: not news
let gen = accountGeneration();   // the last login seen (READY)
const requests = requestTracker();
let issued = 0, pendingDevices = 0, deviceOrder = 0;
let run = 0;   // counts the starts and stops: an answer to a check from before one is dropped
let running = false;
let interval: any;

// The timer of the background check, as the settings are now.
function checkInBackground() {
    clearInterval(interval);
    interval = undefined;
    if (running && settings.store.backgroundCheck)
        interval = setInterval(check, Math.max(1, Number(settings.store.checkInterval) || 20) * 60_000);
}

// Drawn again when one of these is called: the lists of devices that are open.
const views = new Set<() => void>();
const redraw = () => views.forEach(draw => draw());

// True if the answer was a list that counted.
async function check(): Promise<boolean> {
    // While Cinder isn't sure whose answers Discord gives, the list could be another account's.
    if (!accountCertain()) { checkSoon(); return false; }
    const asked = accountGeneration(), askedIn = run, order = ++issued;
    try {
        const { body, status } = await RestAPI.get({ url: "/auth/sessions" });
        return current(asked, askedIn) && await checkSessions(body, status, order);
    } catch { return false; }
}

// Vencord checks once on start (backgroundCheck or not); here after Phoenix's own startup requests,
// and again after an account switch.
let timeout: any;
function checkSoon() {
    clearTimeout(timeout);
    if (running) timeout = setTimeout(check, 30_000);
}

// Still the same login and the same run of the plugin, and certain whose answers these are.
function current(login: number, started: number) {
    return login === accountGeneration() && started === run && accountCertain();
}

// null: nobody is signed in, or another account signed in (or the plugin stopped) meanwhile.
async function load(started: number): Promise<Saved | null> {
    const now = accountGeneration(), id = UserStore.getCurrentUser()?.id;
    if (!id) return null;
    if (saved?.gen === now) return saved;
    const key = `BetterSessions_savedSessions_${id}`;
    const stored = await DataStore.get(key) as SavedSessions | undefined;
    if (!current(now, started)) return null;
    if (saved?.gen !== now) saved = {
        gen: now, key, sessions: new Map(stored ?? []), firstRun: stored == null,
        seen: new Set(stored?.keys()), applied: 0,
    };
    return saved;
}

const valid = (s: any) => typeof s?.id_hash === "string" && s.id_hash.length > 0;
async function checkSessions(body: any, status: number, order: number): Promise<boolean> {
    const sessions = body?.user_sessions;
    if (!Array.isArray(sessions) || (status !== 200 && status !== 206)) return false;
    const complete = status === 200 && !body.partial && sessions.every(valid);
    const started = run;
    const mine = await load(started);
    if (!mine || !current(mine.gen, started) || (mine.firstRun && !complete)) return false;

    // Only an unambiguous, newer reply can retire sessions. An older one can still
    // tell us about a device we have not seen during this login.
    const replace = complete && order > mine.applied;
    const next = new Map(mine.sessions);
    const listed = new Set<string>();
    for (const session of sessions) {
        if (!valid(session)) continue;
        const id = session.id_hash;
        listed.add(id);
        if (next.has(id) || (!replace && mine.seen.has(id))) continue;
        const known = mine.firstRun || id === ownSession || mine.seen.has(id);
        next.set(id, { name: "", isNew: !known });
        if (known) continue;
        if (!current(mine.gen, started)) return false;
        const ci = session.client_info ?? {};
        showNotification({
            title: "BetterSessions",
            body: `New session:\n${ci.os} · ${ci.platform} · ${ci.location}`,
            permanent: true,
        });
    }

    // Announce first. A stop during notification leaves the old list available on restart.
    if (!current(mine.gen, started)) return false;
    if (replace) {
        for (const id of next.keys()) if (!listed.has(id)) next.delete(id);
        mine.applied = order;
    }
    for (const id of listed) mine.seen.add(id);
    mine.firstRun = false;
    mine.sessions = next;
    // For the list in the settings. An incomplete or older answer only adds to it.
    const has = new Set(sessions.filter(valid).map((d: Session) => d.id_hash));
    mine.devices = replace ? sessions : [...(mine.devices ?? []).filter(d => !has.has(d.id_hash)), ...sessions.filter(valid)];
    redraw();
    try { await DataStore.set(mine.key, next); }
    catch { console.warn("[BetterSessions] The device list could not be saved."); }
    return true;
}

// As Vencord's getDefaultName.
const defaultName = ({ client_info: ci }: Session) => `${ci?.os ?? "Unknown"} · ${ci?.platform ?? "Unknown"}`;

// Changes what is saved about the devices. False: another account signed in meanwhile, or it couldn't be saved.
async function change(mine: Saved, edit: (sessions: SavedSessions) => void) {
    if (saved !== mine || mine.gen !== accountGeneration() || !accountCertain()) return false;
    const before = mine.sessions, next: SavedSessions = new Map(before);
    edit(next);
    mine.sessions = next;
    redraw();
    try {
        await DataStore.set(mine.key, next);
        return true;
    } catch {
        if (mine.sessions === next) mine.sessions = before;
        redraw();
        return false;
    }
}

function RenameModal({ mine, session, modalProps }: { mine: Saved; session: Session; modalProps: any; }) {
    const [name, setName] = useState(mine.sessions.get(session.id_hash)?.name ?? "");
    const [resets, setResets] = useState(0);
    async function save() {
        modalProps.onClose();
        if (!await change(mine, all => { if (all.has(session.id_hash)) all.set(session.id_hash, { name, isNew: false }); }))
            showToast("The name could not be saved.", Toasts.Type.FAILURE);
    }
    return (
        <Modal
            {...modalProps}
            size="sm"
            title="Rename"
            actions={[
                { text: "Cancel", variant: "secondary", onClick: () => modalProps.onClose() },
                { text: "Save", variant: "primary", onClick: save },
            ]}
        >
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <span style={{ fontWeight: 600 }}>New device name</span>
                <TextInput id="vc-bs-name" inputRevision={resets} value={name} placeholder={defaultName(session)} onChange={setName} />
                <Button size="small" variant="secondary" onClick={() => { setName(""); setResets(n => n + 1); }}>Reset Name</Button>
            </div>
        </Modal>
    );
}

const muted = { fontSize: 12, color: "var(--text-muted)" };

function DeviceList() {
    const [, setTick] = useState(0);
    const [loading, setLoading] = useState(false);
    const login = accountGeneration(), certain = accountCertain();
    const mine = certain && saved?.gen === login ? saved : null;
    async function reload() {
        setLoading(true);
        if (!await check() && running) showToast("Discord didn't send the list of devices.", Toasts.Type.FAILURE);
        setLoading(false);
    }
    useEffect(() => {
        const draw = () => setTick(n => n + 1);
        views.add(draw);
        const stop = onAccountsChange(draw);
        return () => { views.delete(draw); stop(); };
    }, []);
    useEffect(() => {
        if (!certain || !running) return;
        void reload();
        return () => {   // closed: what was shown is no longer new
            if (saved?.gen === login && saved.devices && [...saved.sessions.values()].some(x => x.isNew))
                void change(saved, all => all.forEach((x, id) => all.set(id, { ...x, isNew: false })));
        };
    }, [login, certain, running]);

    if (!running) return <span style={muted}>Turn the plugin on to see and name your devices here.</span>;
    if (!certain) return <span style={muted}>Waiting for Discord to confirm the active account.</span>;
    const devices = mine?.devices ?? [];
    const own = currentAuthSession();
    const isThisOne = (session: Session) => !!own && session.id_hash === own;   // first and without a time, as on Discord's page
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>Your devices</span>
            {[...devices.filter(isThisOne), ...devices.filter(s => !isThisOne(s))].map(session => {
                const known = mine!.sessions.get(session.id_hash);
                const used = new Date(session.approx_last_used_time ?? NaN);
                return (
                    <div key={session.id_hash} style={{ display: "flex", flexDirection: "column" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontWeight: 600, fontSize: 14 }}>{known?.name ? `${known.name}*` : defaultName(session)}</span>
                            {known?.isNew && <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-danger, #f23f42)" }}>NEW</span>}
                            <Button
                                data-click-revision={clickRevision(session)}
                                size="small"
                                variant="secondary"
                                onClick={() => openModal(props => <RenameModal mine={mine!} session={session} modalProps={props} />)}
                            >Rename</Button>
                        </div>
                        <span style={muted}>
                            {session.client_info?.location ?? "Unknown location"}
                            {isThisOne(session) ? " · This device" : !isNaN(+used) && " · "}
                            {!isThisOne(session) && !isNaN(+used) && <Timestamp timestamp={used} />}
                        </span>
                    </div>
                );
            })}
            {!mine?.devices && <span style={muted}>{loading ? "Loading your devices..." : "The list of devices isn't loaded."}</span>}
            <Button size="small" variant="secondary" disabled={loading} onClick={loading ? undefined : reload}>Refresh</Button>
        </div>
    );
}

export default definePlugin({
    name: "BetterSessions",
    description: "Name your signed-in devices, see when each was last used, and get notified about new ones.",
    authors: [Devs.amia],
    privacy: [
        { text: "Keeps a list of your signed-in devices on this computer." },
    ],
    security: [],
    requires: ["signin"],
    tags: ["Notifications", "Customisation", "Utility"],
    settings,

    start() {
        run++;
        running = true;
        gen = accountGeneration();
        checkSoon();
        checkInBackground();
    },

    stop() {
        run++;
        running = false;
        clearTimeout(timeout);
        clearInterval(interval);
    },

    flux: {
        READY({ authSessionIdHash }: any) {
            if (gen === accountGeneration()) return;
            gen = accountGeneration();
            ownSession = authSessionIdHash ?? "";
            checkSoon();
        },
    },

    httpRequest: {
        "GET /auth/sessions"(_body, { path }) {
            requests.sent(path);
            // Phoenix supplies the path but no request id. Overlapping replies are all ambiguous.
            deviceOrder = ++pendingDevices === 1 ? ++issued : 0;
        },
    },

    httpResponse: {
        "GET /auth/sessions"(body, { status, path }) {
            const order = pendingDevices ? deviceOrder : 0;
            if (pendingDevices) pendingDevices--;
            if (!requests.answered(path) || !accountCertain()) return;
            void checkSessions(body, status, order);
        },
    },
});
