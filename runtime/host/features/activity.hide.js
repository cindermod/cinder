// Leaving activities (a game, Spotify) out of what the account shows: definePlugin's
//   hidesActivity: ({ type, application_id, name }) => true     others are not to see this one
// That is all a plugin can do here. It never gets the list that is sent and never gives one back, so it can't add an
// activity, change one or put one in the place of another. Discord's side keeps the list (react-native/activity.hide.js).
//
// To the client:   wanted(on)     whether any plugin hides something. While none does, nobody is asked. Always said
//                                 once: until then the client goes by the saved settings
//                  again()        an option changed: ask again about everything
// From the client: hides([{ type, application_id, name }, ...])   one yes or no for each, in the same order
//                  late()         Cinder took too long at the start, so Discord's own list went out
const REMEMBERED = 50;

export default host => {
    const C = () => globalThis.__cinder;
    const plugins = () => (C()?.plugins ?? []).filter(p => p.started && typeof p.hidesActivity === "function");
    const last = new Map();   // what was asked, as text -> the answer
    let sent;
    // An error isn't a yes, and its text could name what the user is doing.
    const hides = a => plugins().some(p => {
        try { return C().runAs(p.name, p.hidesActivity, p, { ...a }) === true; } catch (e) { host.log("error", `${p.name}: ${e?.name ?? "failed"}`); return false; }
    });
    function tell() {
        const on = plugins().length > 0;
        if (on !== sent) { if (host.send("wanted", on)) sent = on; if (!on) last.clear(); return; }
        if (on && [...last].some(([text, was]) => hides(JSON.parse(text)) !== was)) { last.clear(); host.send("again"); }
    }
    return {
        connected: tell,
        again: tell,
        disconnected() { sent = undefined; last.clear(); },
        from: {
            late() { host.log("warn", "Cinder wasn't ready 5 seconds after Discord started, so your activities were shown as Discord has them"); },
            hides(list) {
                return list.map(({ type, application_id, name }) => {
                    const a = { type, application_id, name }, out = hides(a);
                    if (last.size >= REMEMBERED) last.clear();
                    last.set(JSON.stringify(a), out);
                    return out;
                });
            },
        },
    };
};
