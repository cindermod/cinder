// One activity on the profile, made of what the user typed in CustomRPC's settings. No other plugin can use this: only
// the one of that name is asked, by its ownActivity().
//
// What it answers isn't believed. Every text and number in it must be in the profiles that are saved in its settings,
// except when it began, which can be the time now. If one isn't, nothing is shown at all. So nothing from the phone,
// another app or another plugin can get in, also by mistake.
//
// To the client:   show(activity or null)     null: take it away, at once
const OWNER = "CustomRPC";
const TEXT = 128, LINK = 512, BUTTON = 32;   // what Discord takes
const TYPES = new Set([0, 1, 2, 3, 5]);      // not a custom status
const NO_APPLICATION = "0";

// Every value the user saved, as text.
function typed() {
    const all = new Set(), walk = v => { if (v && typeof v === "object") Object.values(v).forEach(walk); else if (v !== null && v !== undefined) all.add(String(v)); };
    walk(JSON.parse(globalThis.__native.settingGet(OWNER, "profiles") ?? "[]"));
    return all;
}
export function own(activity, saved) {
    const from = (v, most) => {
        if (v === undefined || v === null || v === "") return undefined;
        if (!["string", "number"].includes(typeof v) || !saved.has(String(v))) throw Error("not typed");
        return typeof v === "string" ? v.slice(0, most) : v;
    };
    const link = v => { const l = from(v, Infinity); return l && /^https?:\/\/\S+$/.test(l) && l.length <= LINK ? l : undefined; };
    const time = v => Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;
    const list = (v, one) => (Array.isArray(v) ? v : []).slice(0, 2).map(one).filter(x => x !== undefined);

    const out = { type: TYPES.has(activity.type) ? activity.type : 0, flags: 1, name: from(activity.name, TEXT),
        application_id: activity.application_id === NO_APPLICATION || !activity.application_id ? NO_APPLICATION : from(activity.application_id, 32),
        details: from(activity.details, TEXT), state: from(activity.state, TEXT), details_url: link(activity.details_url), state_url: link(activity.state_url), url: link(activity.url) };
    if (!out.name) return null;
    const { start, end } = activity.timestamps ?? {};
    if (time(start) || time(end)) out.timestamps = { start: time(start), end: time(end) };
    const size = list(activity.party?.size, v => from(v));
    if (size.length === 2 && size.every(n => Number.isInteger(n) && n > 0)) out.party = { size };
    // If one has no link, nobody could tell which of them the other link belongs to.
    const labels = list(activity.buttons, v => from(v, BUTTON)), urls = list(activity.metadata?.button_urls, link);
    if (labels.length && labels.length === urls.length) { out.buttons = labels; out.metadata = { button_urls: urls }; }
    return JSON.parse(JSON.stringify(out));
}

export default host => {
    let sent = "null", checked;   // checked: the last one the plugin gave that was all typed
    function tell() {
        const C = globalThis.__cinder, plugin = C?.plugins.find(p => p.name === OWNER && p.started && typeof p.ownActivity === "function");
        let activity = null;
        try {
            const made = plugin && C.runAs(OWNER, plugin.ownActivity, plugin), text = JSON.stringify(made ?? null);
            // While the user types, the settings are ahead of what is shown, until the plugin has a new one.
            if (made && text === checked) return;
            checked = undefined;
            activity = made ? own(made, typed()) : null;
            checked = text;
        } catch (e) { host.log("error", `${OWNER}: ${e?.name ?? "failed"}, so it isn't shown`); }   // never what it is
        const now = JSON.stringify(activity);
        if (now !== sent && host.send("show", activity)) sent = now;
    }
    return { connected: tell, again: tell, disconnected() { sent = "null"; checked = undefined; } };
};
