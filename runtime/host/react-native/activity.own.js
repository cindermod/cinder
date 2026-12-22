// Shows one activity on the profile (features/activity.own.js says which), the way Discord's client takes one from an
// app: the event LOCAL_ACTIVITY_UPDATE. So Discord treats it as any other: it leaves it out while the user is invisible
// or doesn't share activities, and sends it as rarely as it sends everything.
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
    if (texts(buttons) && m && texts(m.button_urls)) { out.buttons = buttons.slice(); out.metadata = { button_urls: m.button_urls.slice() }; }
    return out;
}

export default cinder => {
    const value = path => cinder.value(cinder.find(path), "default");
    const me = () => { const store = value("stores/UserStore.tsx"), user = store && store.getCurrentUser && store.getCurrentUser(); return user && user.id; };
    let dispatcher, want = null, shown = false, at = -Infinity, owner, timer, ready = false;

    function put(activity) {
        shown = !!activity;
        dispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", socketId: SOCKET, activity });
    }
    function show() {
        timer = undefined;
        const user = me();
        if (!want || !user) return;   // signed out: resume() comes with the next sign-in
        owner = user;
        at = Date.now();
        put(want);
    }
    const stop = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
    // Discord forgets the activities of apps when it starts a new session. Another account doesn't get this one's.
    function resume() {
        if (want && timer === undefined && (owner === undefined || owner === me())) show();
    }
    function signedOut() {
        stop();
        if (shown) put(null);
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
            // Not in the middle of what Discord is doing.
            dispatcher.subscribe("CONNECTION_OPEN", () => { setTimeout(resume, 0); });
            dispatcher.subscribe("LOGOUT", () => { setTimeout(signedOut, 0); });
            cinder.ready();
        },
        on: {
            show(activity) {
                want = clean(activity);
                stop();
                if (!want) { owner = undefined; if (shown) put(null); return; }
                timer = setTimeout(show, Math.max(SETTLE, at + BETWEEN - Date.now()));
            },
        },
    };
};
