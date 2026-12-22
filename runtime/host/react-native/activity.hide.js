// Leaves activities out of what the account shows. SelfPresenceStore.getLocalPresence() is what Discord sends when it
// connects and whenever something changes, and getActivities() is what the user's own profile shows.
//
// What goes out is always Discord's own list without some of its pieces. Plugins only say yes or no for each (see
// features/activity.hide.js), the pieces here stay the very objects Discord made, and before the list is used
// it is compared with Discord's, piece by piece. If anything isn't as it should be, Discord's own goes out.
//
// When the app starts, Discord connects before Cinder is ready. If a plugin that hides activities is on in the saved
// settings (protects in plugins.json), no activity goes out until it has been asked. After LATE Discord's own does.
const STORE = "stores/SelfPresenceStore.tsx";
const CUSTOM_STATUS = 4;   // the user's own words, not something they are doing
const LIMIT = 500;         // ms to wait for an answer. Then Discord's own goes out
const LATE = 5000;         // ms from the start of the app
const REMEMBERED = 200;

// Whether every piece of less is the very same as one of all, in the same order.
export function onlyLess(all, less) {
    let i = 0;
    for (const piece of less) {
        while (i < all.length && all[i] !== piece) i++;
        if (i++ === all.length) return false;
    }
    return true;
}
// What goes out: less, if that is all it is. Otherwise Discord's own.
export const checked = (all, less) => less.length < all.length && onlyLess(all, less) ? less : all;

export default cinder => {
    let store, wanted = false, version = 0;
    // held: no activity goes out at all. answered: the runtime has said what the plugins want, or had its time.
    let held = false, answered = false;
    function decide() {
        const saved = cinder.guarded().length > 0;
        // After a crash that switched it off, the plugin can't be asked, and the user never wanted it off.
        held = saved && !wanted && (!answered || !!cinder.crashed("activities"));
    }
    // Every LATE ms while they are held. After a crash nobody says when the user switches the plugin off.
    function check() {
        if (!held) return;
        if (!answered) {
            answered = true;
            cinder.report("activity-late");
            cinder.post("late");
        }
        decide();
        if (held) setTimeout(check, LATE); else changed();
    }
    const hidden = new Map();       // what is asked about, as text -> true, false, or null: new, and not shown until it is answered
    const about = ({ type, application_id, name }) => ({ type, application_id, name });
    const textOf = a => JSON.stringify(about(a));
    const counts = a => !!a && a.type !== CUSTOM_STATUS;

    // The answers of the plugins, in the same order. Without a good one nothing is hidden.
    async function ask(texts) {
        const out = await cinder.ask(LIMIT, "hides", texts.map(t => JSON.parse(t)));
        const good = Array.isArray(out) && out.length === texts.length && out.every(x => typeof x === "boolean");
        if (!good) cinder.report("activity");
        texts.forEach((text, i) => hidden.set(text, good && out[i]));
    }
    function changed() {
        version++;
        store.emitChange();   // Discord sends what is different, as rarely as it always does
    }
    // The answers about what there is now come first, so that nothing goes away and comes back.
    async function start() {
        const texts = [...new Set((store.getUnfilteredActivities(false) || []).filter(counts).map(textOf))];
        hidden.clear();
        if (texts.length) await ask(texts);
    }

    // Discord's list without some of its pieces. Discord looks whether it gets another list, so as long as nothing
    // is different it gets the same one.
    function lister(keeps) {
        const made = new WeakMap();
        let last = [];
        return list => {
            const had = made.get(list);
            if (had && had.version === version) return had.out;
            let out = checked(list, list.filter(keeps));
            if (out !== list && out.length === last.length && out.every((a, i) => a === last[i])) out = last;
            made.set(list, { version, out });
            return last = out;
        };
    }
    function keeps(a) {
        if (!counts(a)) return true;
        if (held) return false;
        const text = textOf(a);
        if (!hidden.has(text)) {
            if (hidden.size > REMEMBERED) hidden.clear();
            hidden.set(text, null);
            ask([text]).then(changed);
        }
        return hidden.get(text) === false;
    }
    const sent = lister(keeps), seen = lister(a => !store.getUnfilteredActivities(false).includes(a) || keeps(a));
    const safe = (own, change) => { if (!wanted && !held) return own; try { return change(); } catch (e) { cinder.report("activity"); return own; } };

    return {
        module(exports, { path }) {
            if (path !== STORE) return;
            store = cinder.value(exports, "default");
            if (!store || ["getLocalPresence", "getActivities", "getUnfilteredActivities", "emitChange"].some(name => typeof store[name] !== "function")) return cinder.missing();
            const { getLocalPresence, getActivities } = store;
            cinder.replace(store, "getLocalPresence", function () {
                const own = getLocalPresence.apply(this, arguments);
                return safe(own, () => {
                    const activities = sent(own.activities);
                    return activities === own.activities ? own : Object.assign({}, own, { activities });
                });
            });
            // With those of the user's other devices, which show them whatever happens here.
            cinder.replace(store, "getActivities", function () {
                const own = getActivities.apply(this, arguments);
                return safe(own, () => seen(own));
            });
            decide();
            if (held) setTimeout(check, LATE);
            cinder.ready();
        },
        on: {
            async wanted(on) {
                if (on) await start();
                wanted = on;
                // Not yet, although the saved settings say that one is on: it is still starting.
                if (on || !cinder.guarded().length || cinder.crashed("activities")) answered = true;
                decide();
                changed();
            },
            async again() { await ask([...hidden.keys()]); changed(); },
        },
    };
};
