// Leaves activities out of what the account shows. SelfPresenceStore.getLocalPresence() is what Discord sends when it
// connects and whenever something changes, and getActivities() is what the user's own profile shows.
//
// What goes out is always Discord's own list without some of its pieces. Plugins only say yes or no for each (see
// features/activity.hide.js), the pieces here stay the very objects Discord made, and before the list is used
// it is compared with Discord's, piece by piece. If anything isn't as it should be, Discord's own goes out.
//
// As long as nobody hides anything, nothing here changes. For somebody who does, nothing more is shown in doubt:
//   - Every change of the settings has a number, and so has every answer. One with an older number is thrown away.
//   - An answer is about an activity that is there now. One that goes and comes back is asked about again.
//   - What was on show stays until the new answer is there. Anything else waits for its answer.
//   - Discord connects before Cinder is ready. While a plugin that hides activities is on in the saved settings
//     (protects in plugins.json), no activity goes out until it has been asked.
//   - Without a good answer an activity isn't shown, for as long as it takes. After LATE the plugin's page says so.
//     The user's way out is switching the plugin off, which the saved settings say also when the runtime doesn't.
//   - A plugin that a crash switched off can't be asked, and the user never wanted it off. So no activity goes out
//     until the user has decided about it, whatever other plugins say.
import { missing } from "./lib/note.js";

const STORE = "stores/SelfPresenceStore.tsx";
const CUSTOM_STATUS = 4;   // the user's own words, not something they are doing
const LIMIT = 500;         // ms for one question, and between two
const LATE = 5000;         // ms until it is said that no answer came, and between two looks at the saved settings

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
    // The plugins that hide activities and that the user has on, by the saved settings, and whether a crash switched one off.
    const guards = () => cinder.protectors("activities"), off = () => guards().some(g => cinder.whyNot(g) === "off");
    let store, version = 0;
    let wanted = false, newest = -1;     // what the runtime said last: does any plugin hide something, and the number of the settings
    let ready = true;                    // false: a plugin is on in the saved settings, and hasn't been asked yet
    let crashed = false, slow = false;   // slow: no good answer for LATE
    let turn = 0, late, looking;         // the question that counts, and the timers of LATE
    const answers = new Map();           // an activity as text -> { number, hide }. Only of those that are there now

    const textOf = ({ type, application_id, name }) => JSON.stringify({ type, application_id, name });
    const counts = a => !!a && a.type !== CUSTOM_STATUS;
    const here = () => new Set((store.getUnfilteredActivities(false) || []).filter(counts).map(textOf));

    function changed() {
        version++;
        store.emitChange();   // Discord sends what is different, as rarely as it always does
    }
    // What has no answer yet for the settings of now.
    function open() {
        const now = here();
        for (const text of [...answers.keys()]) if (!now.has(text)) answers.delete(text);
        return [...now].filter(text => !answers.has(text) || answers.get(text).number !== newest);
    }
    function doubt(on) {
        if (on && late === undefined && !slow) late = setTimeout(() => {
            late = undefined;
            slow = true;
            cinder.report("activity-late");
            cinder.post("late", true);
            look();
        }, LATE);
        if (on) return;
        if (late !== undefined) clearTimeout(late);
        late = undefined;
        if (slow) cinder.post("late", false);
        slow = false;
    }
    const good = (out, texts) => !!out && Number.isInteger(out.number) && Array.isArray(out.hides) && out.hides.length === texts.length && out.hides.every(x => typeof x === "boolean");
    // Asks until everything has an answer. A new question takes the place of the one before, whose answer is dropped.
    async function ask() {
        const mine = ++turn;
        for (;;) {
            const texts = wanted ? open() : [];
            if (!texts.length) break;
            doubt(true);
            const out = await cinder.ask(LIMIT, "hides", texts.map(t => JSON.parse(t)));
            if (mine !== turn) return;
            if (good(out, texts) && out.number >= newest) {
                newest = out.number;
                texts.forEach((text, i) => answers.set(text, { number: newest, hide: out.hides[i] }));
            } else {
                if (out !== undefined && !good(out, texts)) cinder.report("activity");
                await new Promise(done => { setTimeout(done, slow ? LATE : LIMIT); });
                if (mine !== turn) return;
            }
        }
        if (wanted) ready = true;
        if (ready) doubt(false);
        changed();
    }

    function keeps(a) {
        if (!counts(a)) return true;
        if (crashed) return false;
        const answer = answers.get(textOf(a));
        if (answer) return !answer.hide;
        return ready && !wanted;
    }
    // Discord's list without some of its pieces. Discord looks whether it gets another list, so as long as nothing
    // is different it gets the same one.
    function lister(keeps) {
        const made = new WeakMap();
        let last = [];
        return list => {
            const had = made.get(list);
            if (had && had.version === version) return had.out;
            if (wanted && open().some(text => !answers.has(text))) ask();
            let out = checked(list, list.filter(keeps));
            if (out !== list && out.length === last.length && out.every((a, i) => a === last[i])) out = last;
            made.set(list, { version, out });
            return last = out;
        };
    }
    // One is on in the saved settings, and the runtime hasn't said so: just switched on, or the runtime doesn't answer.
    function unsaid() {
        if (!ready || wanted || crashed || !guards().length) return;
        ready = false;
        doubt(true);
        version++;
    }
    const sent = lister(keeps), seen = lister(a => !store.getUnfilteredActivities(false).includes(a) || keeps(a));
    const safe = (own, change) => { if (ready && !wanted && !crashed) return own; try { return change(); } catch (e) { cinder.report("activity"); return own; } };

    // While activities are held back: whether the user has switched the plugin off. After a crash, or when the runtime
    // doesn't answer, nobody else says so.
    function look() {
        if (looking !== undefined) clearTimeout(looking);
        looking = undefined;
        const was = crashed, on = guards().length > 0;
        crashed = off();
        const free = !on && (slow || !ready);
        if (free) {
            turn++;
            wanted = false;
            ready = true;
            answers.clear();
            doubt(false);
        }
        if (crashed || slow) looking = setTimeout(look, LATE);
        if (free || was !== crashed) changed();
    }

    return {
        module(exports, { path }) {
            if (path !== STORE) return;
            store = cinder.value(exports, "default");
            if (!store || ["getLocalPresence", "getActivities", "getUnfilteredActivities", "emitChange"].some(name => typeof store[name] !== "function")) {
                const names = guards().map(g => g.name);
                if (names.length) missing(cinder, names);
                return cinder.missing();
            }
            const { getLocalPresence, getActivities } = store;
            cinder.replace(store, "getLocalPresence", function () {
                const own = getLocalPresence.apply(this, arguments);
                unsaid();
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
            ready = !guards().length;
            crashed = off();
            if (crashed) look(); else doubt(!ready);
            cinder.ready();
        },
        on: {
            wanted(on, number) {
                if (number < newest) return undefined;
                // What is on show when the first plugin is switched on stays until its answer is there.
                if (on && !wanted && ready) for (const text of here()) answers.set(text, { number: -1, hide: false });
                newest = number;
                wanted = on;
                crashed = off();
                if (!on) {
                    answers.clear();
                    // Not yet, if the saved settings say that one is on: it is still starting.
                    if (!guards().length || crashed) ready = true;
                }
                return ask();
            },
        },
    };
};
