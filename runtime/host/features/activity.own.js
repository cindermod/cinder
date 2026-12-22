// One activity on the profile, made of what the user typed in CustomRPC's settings. No other plugin can use this, and
// that one isn't asked either: the activity is made here, from the saved profile that is selected, field by field. So
// nothing from the phone, another app or another plugin can get in, and neither can the profile's label or another
// profile. Only when it began can come from the clock, if the user chose that.
//
// On phones each account has its own profiles (settings: accounts), so what one typed never shows on another.
//
// From the client: account(id or null)          who is signed in, at every connection. null: nobody
// To the client:   show(activity or null, id, number)   for this account only. null: take it away, at once. The higher
//                                               number is the newer one, also after the runtime was started again
const OWNER = "CustomRPC";
const TEXT = 128, LINK = 512, BUTTON = 32;   // what Discord takes
const NONE = 0, NOW = 1, TODAY = 2, CUSTOM = 3;   // the plugin's TimestampMode
const STREAMING = 1, TYPES = new Set([0, STREAMING, 2, 3, 5]);   // never a custom status

const text = (v, most = TEXT) => typeof v === "string" && v ? v.slice(0, most) : undefined;
const link = v => typeof v === "string" && v.length <= LINK && /^https?:\/\/\S+$/.test(v) ? v : undefined;
const number = v => Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;

// profile: as the plugin saves it. since: when the app started.
export function own(profile, since) {
    const name = text(profile.appName);
    if (!name) return null;
    const type = TYPES.has(profile.type) ? profile.type : 0;
    const out = { type, flags: 1, name, application_id: /^\d{16,21}$/.test(profile.appID ?? "") ? profile.appID : "0",
        details: text(profile.details), state: text(profile.state), details_url: link(profile.detailsURL), state_url: link(profile.stateURL),
        url: type === STREAMING ? link(profile.streamLink) : undefined };
    const midnight = new Date(since);
    midnight.setHours(0, 0, 0, 0);
    const [start, end] = { [NONE]: [], [NOW]: [since], [TODAY]: [midnight.getTime()], [CUSTOM]: [number(profile.startTime), number(profile.endTime)] }[profile.timestampMode ?? NONE] ?? [];
    if (start || end) out.timestamps = { start, end };
    const size = [number(profile.partySize), number(profile.partyMaxSize)];
    if (size.every(Boolean)) out.party = { size };
    // A button is its label and its link.
    const buttons = [[profile.buttonOneText, profile.buttonOneURL], [profile.buttonTwoText, profile.buttonTwoURL]].map(([l, u]) => [text(l, BUTTON), link(u)]).filter(([l, u]) => l && u);
    if (buttons.length) { out.buttons = buttons.map(b => b[0]); out.metadata = { button_urls: buttons.map(b => b[1]) }; }
    return JSON.parse(JSON.stringify(out));
}

export default host => {
    const since = Date.now();
    let account = null, sent, number = since;
    const setting = key => { const v = globalThis.__native.settingGet(OWNER, key); return v === undefined ? undefined : JSON.parse(v); };
    function made() {
        if (!account || !globalThis.__cinder?.plugins.some(p => p.name === OWNER && p.started) || setting("enablePresence") === false) return null;
        const { profiles = [], selectedProfileId } = setting("accounts")?.[account] ?? {};
        const profile = profiles.find(p => p.id === selectedProfileId) ?? profiles[0];
        return profile ? own(profile, since) : null;
    }
    function tell() {
        let activity = null;
        try { activity = made(); } catch (e) { host.log("error", `${OWNER}: ${e?.name ?? "failed"}, so nothing is shown`); }   // never what it is
        const now = JSON.stringify([activity, activity && account]);
        if (now !== sent && host.send("show", activity, activity && account, ++number)) sent = now;
    }
    return {
        connected: tell,
        again: tell,
        disconnected() { sent = undefined; account = null; },
        from: {
            // Discord's side has forgotten what was there before, so it is said again.
            account(id) { account = typeof id === "string" && id ? id : null; sent = undefined; tell(); },
        },
    };
};
