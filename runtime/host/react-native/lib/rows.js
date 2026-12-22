// The rows of messages in a chat, for everything plugins add to them. Used by text.messageHeader.js,
// text.authorName.js, text.replyName.js and slot.message.js, which share one hook and one update for a row.
//
// A row is a native view. React Native gives it data, as JSON, that generateMessageRowData makes for each
// message, and nothing else: so plugins can only change what is in that data. Discord makes the data of every
// message in the chat again at each change, but sends only the rows that changed (its ChatManager compares).
// To draw a row again without a change of Discord's, this goes the way Discord itself goes to keep
// "5 minutes ago" right: useRelativeTimestampUpdates has the rows on screen, and a function that sends some.
//
//   const list = rows(cinder);
//   list.look(exports, info)   for module(): true once both are hooked, false when they aren't as expected
//   list.add({ wanted(), change(shown, { id, message, record, theme }) })
//        wanted()   whether there is anything to add at all. While no part wants to, rows aren't touched.
//        change()   shown: the fields in FIELDS, as Discord made them and the parts before this one changed them.
//                   Returns the ones that are to be different. backgroundHighlight belongs to the row, not to the
//                   message, and is never in shown: { backgroundColor, gutterColor }.
//   list.record({ change(record), during(record, make) })
//        change()   the record Discord is to make the row from: another object, or the same one for no change. The
//                   data that comes out is Discord's own, so nothing has to know what a row consists of. Called for
//                   every row, so it has to be quick
//        during()   calls make() and gives back its answer: for what must be different only while Discord makes the row
//   list.remake(ids)           make the rows of these messages (none given: of all) again where change() now gives
//                              another record, and send those
//   list.contentOf(record)     the text of a message as Discord makes nodes of it, for a row
//   list.again(ids)            draw the rows of these messages again
//   list.ask()                 a part has begun to want something: change() runs for every row there is
import { messageOf } from "./message.js";

export const ROW = "modules/messages/native/renderer/MessageWithContent.tsx";
const AGAIN = "modules/messages/native/hooks/useRelativeTimestampUpdates.tsx";
const CONSTANTS = "modules/messages/native/renderer/RowGeneratorConstants.tsx";
const FIELDS = ["timestamp", "timestampAccessibilityLabel", "username", "content", "textColor", "embeds", "referencedMessage"];
const NAVIGATION = "modules/main_tabs_v2/RootNavigationRef.native.tsx";
const BACK = 500;                  // ms after another screen came on top, until the chat is there again
const SOON = 30, BLOCKED = 1000;   // ms. Several answers make one update; Discord also tries again after a second

let shared;
export const rows = cinder => shared || (shared = create(cinder));

function create(cinder) {
    const parts = [];
    const drawn = new WeakMap();       // the data of a message -> { id, record, message, theme, before }
    const messages = new WeakMap();    // Discord's record -> the message as plugins get it. A changed one is a new record.
    const lists = new Map();           // a chat's ChatManager -> { send, active, screen, due: ids, sent: ids, look: ids or true }
    const makers = [];                 // see list.record
    const items = new WeakMap();       // the data of a message -> { item, options, record: what it was made from }
    const latest = new Map();          // message id -> { from: Discord's record, to: the one its row was made from last }
    let rowHook, againHook, theme, timer, generate, last;   // last: what Discord made a row of
    const ready = () => !!(rowHook && againHook);
    const wanted = () => parts.some(p => p.wanted());

    function asPlugin(record, guildId) {
        const all = !!cinder.contents(), known = messages.get(record);
        if (!known || !known.bare !== all) {
            const message = messageOf(cinder, record, { guild_id: guildId });
            for (const e of message.embeds || []) delete e.content_scan_version;
            // When it was written: MessageLatency compares it with the id.
            if (/^\d+$/.test(record.nonce)) message.nonce = String(record.nonce);
            messages.set(record, message);
        }
        return messages.get(record);
    }

    const recordOfRow = record => makers.reduce((r, m) => { try { return m.change(r) || r; } catch (e) { cinder.report("row"); return r; } }, record);
    const make = (item, options, look, self) => makers.reduce((next, m) => () => m.during(item.message, next), () => generate.call(self, item, options, look))();
    // The row of a message again, where it is made from another record now. false: nothing has changed.
    // Everything of the message is Discord's new data, in the object that Discord keeps.
    function remade(whole, record) {
        const data = whole.message, last = items.get(data);
        if (!last || !record || record.id !== data.id) return false;
        const now = recordOfRow(record);
        if (now === last.record) return false;
        const { message } = make(Object.assign({}, last.item, { message: now }), last.options, theme) || {};
        if (!message || message.id !== data.id) return false;
        for (const f of Object.keys(data)) if (!(f in message)) delete data[f];
        Object.assign(data, message);
        items.set(data, Object.assign(last, { record: now }));
        latest.set(data.id, { from: record, to: now });
        drawn.delete(data);
        return true;
    }

    // Sets the fields of a message to Discord's own with what the plugins add. Any number of times: it
    // always starts from Discord's. If a part fails, what it would have changed stays as Discord made it.
    function draw(whole, record, look) {
        const data = whole.message;
        let row = drawn.get(data);
        if (!row) {
            if (!data || !record || !record.author || data.id !== record.id) return false;
            const before = {};
            for (const f of FIELDS) if (f in data) before[f] = data[f];
            row = { id: data.id, record, theme: look, before, behind: whole.backgroundHighlight };
            drawn.set(data, row);
        }
        row.message = asPlugin(row.record, data.guildId);   // whether a plugin reads messages can have changed
        const next = Object.assign({}, row.before);
        for (const part of parts) {
            if (!part.wanted()) continue;
            try { Object.assign(next, part.change(next, row)); } catch (e) { cinder.report("row"); }
        }
        const { backgroundHighlight = row.behind, ...fields } = next;
        Object.assign(data, fields);
        whole.backgroundHighlight = backgroundHighlight;
        return true;
    }

    // Discord sends only rows whose message changed. When it makes one again whose look has changed, it doesn't send
    // that, and the row on screen would stay as it was.
    const MOST = 1000;
    function noted(from, to) {
        const before = latest.get(from.id);
        latest.delete(from.id);
        latest.set(from.id, { from, to });
        if (latest.size > MOST) latest.delete(latest.keys().next().value);
        if (!before || before.from !== from || before.to === to) return;
        for (const list of lists.values()) list.due.add(from.id);
        soon();
    }

    function hookRow(exports) {
        generate = cinder.value(exports, "generateMessageRowData");
        if (typeof generate !== "function") return false;
        cinder.replace(exports, "generateMessageRowData", function (item, options, look) {
            const record = makers.length && item && item.message ? recordOfRow(item.message) : undefined;
            const row = record ? make(record === item.message ? item : Object.assign({}, item, { message: record }), options, look, this) : generate.apply(this, arguments);
            theme = look;
            if (record && row && row.message) {
                items.set(row.message, { item, options, record });
                noted(item.message, record);
            }
            last = { item, options };
            if (!wanted() || !ready()) return row;
            try { draw(row, item.message, look); } catch (e) { cinder.report("row"); }
            return row;
        });
        return true;
    }

    // Called by each chat whenever React draws it. A chat that is gone, or empties itself to show another
    // channel, has no rows; one that is still there comes here again.
    function remember({ chatManager, onRefresh, isActive }) {
        if (!chatManager || typeof chatManager.getPreviousRows !== "function" || typeof onRefresh !== "function") return cinder.report("chat");
        const list = lists.get(chatManager);
        if (list) {
            list.send = onRefresh;
            if (isActive) list.screen = screen() || list.screen;
            if (isActive && !list.active) back(list);   // a sheet was over it
            list.active = isActive;
            return;
        }
        for (const other of [...lists.keys()]) if (!shown(other).length) lists.delete(other);
        lists.set(chatManager, { send: onRefresh, active: isActive, screen: isActive ? screen() : undefined, due: new Set(), sent: new Set(), look: new Set() });
    }
    const soon = () => { if (timer === undefined) timer = setTimeout(update, SOON); };

    // What is sent to a chat below another screen gets lost, and Discord doesn't say so. Plugins are switched on
    // and off on such a screen. So what was sent is sent once more when the chat's own screen is on top again.
    let navigation;
    function back(list) {
        for (const id of list.sent) list.due.add(id);
        list.again = list.due.size > 0;
        list.sent.clear();
        if (list.again) soon();
    }
    // The key of the screen on top. undefined when Discord doesn't say.
    function screen() {
        follow();
        try { const route = navigation && navigation.getCurrentRoute(); return route ? route.key : undefined; } catch (e) { return undefined; }
    }
    function follow() {
        if (navigation) return;
        const get = cinder.value(cinder.find(NAVIGATION), "getRootNavigationRef");
        navigation = typeof get === "function" && get();
        if (!navigation || typeof navigation.addListener !== "function") return;
        try {
            navigation.addListener("state", () => setTimeout(() => {
                const now = screen();
                for (const list of lists.values()) if (!list.screen || list.screen === now) back(list);
            }, BACK));
        } catch (e) { cinder.report("chat"); }
    }
    const shown = manager => manager.getPreviousRows() || [];

    function hookAgain(exports) {
        const use = cinder.value(exports, "default");
        if (typeof use !== "function") return false;
        cinder.replace(exports, "default", function (options) {
            try { remember(options); } catch (e) { cinder.report("chat"); }
            return use.apply(this, arguments);
        });
        return true;
    }

    // The message of a row that was made while nobody wanted anything.
    function recordOf(manager, id) {
        const held = manager.getPreviousMessages && manager.getPreviousMessages();
        return held && held._map ? held._map[id] : undefined;
    }

    function update() {
        timer = undefined;
        follow();
        const { Changeset } = cinder.find(CONSTANTS) || {};
        const changeType = Changeset && Changeset.UPDATE;
        let waiting = false;
        for (const [manager, list] of [...lists]) try {
            const looked = list.look;
            if (!list.due.size && looked !== true && !looked.size) continue;
            const all = shown(manager), out = [];
            if (!all.length) { lists.delete(manager); continue; }
            all.forEach((row, index) => {
                const data = row && row.message;
                if (!data) return;
                const record = recordOf(manager, data.id), again = (looked === true || looked.has(data.id)) && remade(row, record);
                if (again) list.due.add(data.id);   // also when Discord holds this update back
                if (!list.due.has(data.id) || !draw(row, record, theme)) return;
                out.push(Object.assign({}, row, { index, changeType }));
            });
            // False: Discord holds back changes at the moment, for example while the list moves.
            if (typeof changeType === "number" && out.length && list.send(out) === false) waiting = true;
            else {
                if (!list.again) for (const id of list.due) list.sent.add(id);
                list.again = false;
                list.due.clear();
                list.look = new Set();
            }
        } catch (e) { list.due.clear(); list.look = new Set(); cinder.report("chat"); }
        if (waiting) timer = setTimeout(update, BLOCKED);
    }

    return {
        contentOf(record) {
            if (!last) return undefined;
            const { content } = generate(Object.assign({}, last.item, { message: record, isEditing: false }), last.options, theme).message;
            return Array.isArray(content) ? content : typeof content === "string" && content ? [{ type: "text", content }] : undefined;
        },
        add(part) { parts.push(part); },
        record(maker) { makers.push(maker); },
        remake(ids) {
            for (const list of lists.values()) if (!ids) list.look = true; else if (list.look !== true) for (const id of ids) list.look.add(id);
            soon();
        },
        look(exports, { path }) {
            if (path === ROW && rowHook === undefined) rowHook = hookRow(exports);
            else if (path === AGAIN && againHook === undefined) againHook = hookAgain(exports);
            return rowHook === false || againHook === false ? false : ready() || undefined;
        },
        again(ids) {
            for (const list of lists.values()) for (const id of ids) list.due.add(id);
            soon();
        },
        ask() {
            for (const manager of lists.keys()) try {
                for (const row of shown(manager)) if (row && row.message) draw(row, recordOf(manager, row.message.id), theme);
            } catch (e) { cinder.report("chat"); }
        },
    };
}

// Discord loads the parts of a chat when one is first opened, so they are never missing before that. A minute
// after it, what hasn't come isn't in this Discord.
const CHAT = "modules/messages/native/MessagesRenderer.tsx", LATEST = 60000;
export function settle(cinder) {
    let found;
    // states: true, false or undefined for each part the feature needs
    return ({ path }, ...states) => {
        found = states.includes(false) ? false : states.every(Boolean);
        if (states.includes(false)) cinder.missing(); else if (found) cinder.ready();
        else if (path === CHAT) setTimeout(() => { if (!found) cinder.missing(); }, LATEST);
    };
}

// A text of plugins in words: { parts: ["12 ms ", { icon }] }. A row has no place for pictures in a line.
export const words = answer => answer ? answer.parts.filter(p => typeof p === "string").join("").trim() : "";
