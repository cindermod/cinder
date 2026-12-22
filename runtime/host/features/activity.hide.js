// Leaving activities (a game, Spotify) out of what the account shows: definePlugin's
//   hidesActivity: ({ type, application_id, name }) => true     others are not to see this one
// That is all a plugin can do here. It never gets the list that is sent and never gives one back, so it can't add an
// activity, change one or put one in the place of another. Discord's side keeps the list (react-native/activity.hide.js).
//
// To the client:   wanted(on, number)   whether any plugin hides something, and the number of the settings this is about.
//                                       Always said once, and again whenever a setting changes while one does
// From the client: hides([{ type, application_id, name }, ...])   -> { number, hides: [true, false, ...] or null } in the same order
//                  late(true or false)  no good answer for 5 seconds, so activities are held back; or there is one again
//
// Each change of the settings, and each plugin that starts or stops, makes the number one higher. It begins with the
// time, so that it is also higher after the runtime was started again.
export default host => {
    const C = () => globalThis.__cinder;
    const plugins = () => (C()?.plugins ?? []).filter(p => p.started && typeof p.hidesActivity === "function");
    let number = Date.now(), about, sent, slow = false;
    function now() {
        const on = plugins(), text = JSON.stringify([globalThis.__native.settingsGen(), on.map(p => p.name)]);
        if (text !== about) { about = text; number++; }
        return on;
    }
    // An error is no answer, so nothing more is shown. Its text could name what the user is doing.
    const hides = (on, a) => on.some(p => {
        try { return C().runAs(p.name, p.hidesActivity, p, { ...a }) === true; } catch (e) { host.log("error", `${p.name}: ${e?.name ?? "failed"}, so an activity isn't shown`); return true; }
    });
    function tell() {
        const on = now().length > 0, text = on ? `on ${number}` : "off";
        if (text !== sent && host.send("wanted", on, number)) sent = text;
    }
    return {
        connected: tell,
        again: tell,
        disconnected() { sent = undefined; slow = false; },
        // For the plugin's page.
        notes: name => slow && plugins().some(p => p.name === name) ? ["Cinder isn't answering, activities are held back"] : [],
        from: {
            late(on) {
                slow = on === true;
                if (slow) host.log("warn", "no answer about activities for 5 seconds, so they are held back");
            },
            hides(list) {
                const on = now();
                // Nobody to ask: they are starting or stopping. wanted() follows.
                return { number, hides: on.length ? list.map(({ type, application_id, name }) => hides(on, { type, application_id, name })) : null };
            },
        },
    };
};
