// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// An activity of a plugin's own in what others see of you. Vencord's plugins hand it to Discord with
//     FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", activity, socketId: "MyPlugin" })   (activity: null takes it away)
// and Discord sends it. Phoenix has no such event: here it goes into the presence updates that Phoenix sends, as
// CustomRPC's does. Cinder sends none itself, so a change shows with the next one (your status changes, a game starts or
// ends). It stays out while you are invisible, while "Share your detected activities" is off or that isn't known, and
// where IgnoreActivities or GameActivityToggle hide it. Loaded with the first activity (cinder/commonHelpers), and it
// listens to nothing while there is none.
import { addGatewaySendInterceptor } from "@api/Gateway";
import { addHttpInterceptor } from "@api/Http";
import { FluxDispatcher } from "@webpack/common";
import { activitySharing, assetResolver, hiddenByPlugins, isLink } from "cinder/activities";

const C = globalThis.__cinder;
const MAX = 20;   // activities at once, and the longest one as text
const MAX_TEXT = 20_000;

const shown = new Map();   // socketId -> { activity, owner }
let sharing = null;
let stops = [];

function withOurs(d) {
    sharing?.ask();   // if the last question failed: known for the next update
    if (!d || typeof d !== "object" || d.status === "invisible" || !sharing?.allowed()) return;
    const running = ({ owner }) => owner === null || !!C.plugins.find(p => p.name === owner)?.started;
    const ours = [...shown.values()].filter(a => running(a) && !hiddenByPlugins(a.activity, d.status)).map(a => a.activity);
    return ours.length ? { ...d, activities: [...Array.isArray(d.activities) ? d.activities : [], ...ours] } : undefined;
}
function look() {
    if (!shown.size === !sharing) return;
    if (!shown.size) {
        for (const stop of stops) stop();
        sharing.stop();
        sharing = null;
        stops = [];
        return;
    }
    sharing = activitySharing();
    const own = fn => C.unowned((...args) => fn(...args));
    for (const [type, fn] of Object.entries(sharing.flux)) {
        const listener = own(fn);
        FluxDispatcher.subscribe(type, listener);
        stops.push(() => FluxDispatcher.unsubscribe(type, listener));
    }
    for (const [route, fn] of Object.entries(sharing.httpRequest)) stops.push(addHttpInterceptor("request", route, own(fn)));
    for (const [route, fn] of Object.entries(sharing.httpResponse)) stops.push(addHttpInterceptor("response", route, own(fn)));
    for (const [op, fn] of Object.entries(sharing.gatewaySend)) stops.push(addGatewaySendInterceptor(op, own(fn)));
    stops.push(addGatewaySendInterceptor("PRESENCE_UPDATE", own(withOurs)));
    C.runAs(null, () => sharing.start());
}
// (What a plugin passes on is its own object, which it may change later: a copy of it is kept.)
export function setLocalActivity(socketId, activity, owner) {
    const id = String(socketId ?? owner ?? "");
    if (activity == null) shown.delete(id);
    else {
        const text = JSON.stringify(activity), copy = JSON.parse(text);
        if (typeof copy?.name !== "string" || !copy.name || text.length > MAX_TEXT || !shown.has(id) && shown.size >= MAX) {
            console.warn("LOCAL_ACTIVITY_UPDATE: an activity without a name, one that is too long or too many of them: left out");
            return;
        }
        shown.set(id, { activity: { type: 0, ...copy }, owner });
    }
    look();
}
C.removed?.add(name => { for (const [id, a] of [...shown]) if (a.owner === name) shown.delete(id); look(); });

// ---- Discord's ApplicationAssetUtils ---------------------------------------------------------------
// Links that were resolved, the last 500. A link that fails isn't asked for again until Discord restarts.
const links = new Map();
const resolver = assetResolver({
    get: key => links.get(key),
    set(key, path) { if (links.size >= 500) links.delete(links.keys().next().value); links.set(key, path); },
});
// The pictures of an activity as Discord wants them: for the link to a picture, or the name of one of the application's
// own. undefined in the place of one that there isn't.
export const fetchAssetIds = (applicationId, keys) => Promise.all((keys ?? []).map(async key => {
    if (typeof key !== "string" || !key) return undefined;
    try { return await resolver.resolve(String(applicationId), key) ?? undefined; } catch (e) {
        if (isLink(key)) console.info("no picture for an activity: Discord didn't take the link", e);
        else console.info("no picture for an activity: the application's list can't be had", e);
        return undefined;
    }
}));
