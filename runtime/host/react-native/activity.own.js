// Shows one activity on the profile (features/activity.own.js makes it), the way Discord's client takes one from an
// app: the event LOCAL_ACTIVITY_UPDATE. So Discord treats it as any other: it leaves it out while the user is invisible
// or doesn't share activities, and sends it as rarely as it sends everything.
//
// Each belongs to one account. Whether that is the one signed in is looked at when it arrives, again when it is shown,
// and at every connection. Signing out takes it away and forgets it, with all that was still waiting.
//
// It is kept in memory only, so after a restart nothing is shown until the plugin runs and says so again.
const DISPATCHER = "Dispatcher.tsx", LOCAL = "stores/LocalActivityStore.tsx";
const SOCKET = "cinder";          // Discord's name for the app it comes from. Nothing else uses it
const SETTLE = 3000;              // ms without a change, so not one for every letter
const BETWEEN = 15000;            // ms between two that are shown. Taking it away never waits
const FIELDS = { type: "number", flags: "number", name: "string", application_id: "string", details: "string", state: "string", details_url: "string", state_url: "string", url: "string" };

// Only what an activity of ours can have, whatever comes from the other side.
function clean(a) {
    if (!a || typeof a !== "object" || typeof a.name !== "string" || !a.name) return null;
    const out = {}, texts = v => Array.isArray(v) && v.length > 0 && v.length <= 2 && v.every(s => typeof s === "string");
    for (const f of Object.keys(FIELDS)) if (typeof a[f] === FIELDS[f]) out[f] = a[f];
    const { timestamps: t, party: p, buttons, metadata: m } = a;
    if (t) { out.timestamps = {}; for (const f of ["start", "end"]) if (typeof t[f] === "number") out.timestamps[f] = t[f]; }
    if (p && Array.isArray(p.size) && p.size.length === 2 && p.size.every(n => typeof n === "number")) out.party = { size: p.size.slice() };
    if (texts(buttons) && m && texts(m.button_urls) && buttons.length === m.button_urls.length) { out.buttons = buttons.slice(); out.metadata = { button_urls: m.button_urls.slice() }; }
    return out;
}

export default cinder => {
    const value = path => cinder.value(cinder.find(path), "default");
    const me = () => { const store = value("stores/UserStore.tsx"), user = store && store.getCurrentUser && store.getCurrentUser(); return user && user.id || null; };
    let dispatcher, want = null, whose = null, shown = false, at = -Infinity, timer, ready = false, said, newest = 0;

    function put(activity) {
        shown = !!activity;
        dispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", socketId: SOCKET, activity });
    }
    function forget() {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        want = whose = null;
        if (shown) put(null);
    }
    function show() {
        timer = undefined;
        if (!want) return;
        if (whose !== me()) return forget();
        at = Date.now();
        put(want);
    }
    // Discord forgets the activities of apps when it starts a new session.
    function connected() {
        const now = me();
        if (whose !== now) forget(); else if (shown) put(want);
        // Discord can say this twice for one connection.
        if (now !== said || !want) cinder.post("account", said = now);
    }
    function signedOut() {
        forget();
        cinder.post("account", said = null);
    }
    return {
        late: true,
        several: true,
        module(exports, { path }) {
            if (ready || path !== DISPATCHER && path !== LOCAL) return;
            dispatcher = value(DISPATCHER);
            const local = value(LOCAL);
            if (!dispatcher || !local) return;
            if (["dispatch", "subscribe"].some(name => typeof dispatcher[name] !== "function") || typeof local.getActivities !== "function") return cinder.missing();
            ready = true;
            // What is dispatched in here waits until Discord is done with this event.
            const on = (type, f) => dispatcher.subscribe(type, () => { try { f(); } catch (e) { cinder.report("own-activity"); } });
            on("CONNECTION_OPEN", connected);
            on("LOGOUT", signedOut);
            cinder.ready();
            if (me()) cinder.post("account", said = me());
        },
        on: {
            show(activity, account, number) {
                if (!(number > newest)) return;
                newest = number;
                const next = clean(activity);
                if (!next || !account || account !== me()) return forget();
                // Another account's goes before this one's comes.
                if (whose !== account) forget();
                want = next;
                whose = account;
                if (timer !== undefined) clearTimeout(timer);
                timer = setTimeout(show, Math.max(SETTLE, at + BETWEEN - Date.now()));
            },
        },
    };
};
