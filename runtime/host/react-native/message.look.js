// Messages that plugins draw differently: BlurNSFW, HideMedia, Dearrow, ValidUser, ValidReply. Discord makes a row
// from its record of a message (lib/rows.js). Here it gets another record for that, and only for that: its list of
// messages, its stores and the gateway never see it. So there is nothing to put back.
//
// What is drawn is known before (features/message.look.js), so a row costs a look into a map, and once per version of
// a message a copy of it. Nothing is asked, and nothing waits.
//
// A plugin that is on and protects pictures may not have said yet which: the runtime is starting, or
// doesn't work. Until then pictures are blurred, and what can't be blurred is left out, with a link that shows it.
// The saved settings say which plugins are on, so it is right from the first moment, and over when the user switches
// the plugin off, with or without the runtime.
import list from "../gateway.json";
import { makeFilter } from "../gateway.mjs";
import { bare, leftOut, looked, together } from "../looks.mjs";
import { around } from "./lib/blocks.js";
import { marks } from "./lib/marks.js";
import { missing } from "./lib/note.js";
import { ROW, rows, settle } from "./lib/rows.js";
import { taps } from "./lib/taps.js";

const CHANNELS = "stores/ChannelStore.tsx", USERS = "stores/UserStore.tsx", USER = "records/UserRecord.tsx";
const RECORDS = "modules/messages/MessageRecordUtils.tsx", REPLIES = "modules/replies/ReferencedMessageStore.tsx";
const ACTION = "cinder-look";
const FRESH = 500;      // ms that an answer of the saved settings counts for, while rows are drawn
const AGAIN = 2000;     // ms between two looks at them while something is held back
// A row is made while the user scrolls. What takes longer than this is counted, and after a few of them everything
// that hides nothing is left out for a while.
const SLOW = 4, TIMES = 5, PAUSE = 60000;
const MOST = 2000;      // messages whose looks are put together ahead. More, and it starts over

export default cinder => {
    const rowsOf = rows(cinder), done = settle(cinder), pick = makeFilter(list);
    const layers = new Map();     // plugin -> { looks: Map(id -> look), rule }
    const merged = new Map();     // id -> the looks of all plugins that are on as one
    const made = new WeakMap();   // Discord's record -> { look, held, record }: what is drawn instead
    const held = new Set();       // ids of messages that are held back and have a link
    const opened = new Set();     // ids the user has tapped that link of
    let spoken = [], slow = 0, paused = false;
    const slowly = marks(cinder, "look-ms", [4, 16, 50]);
    const store = path => cinder.value(cinder.find(path), "default");

    // ---- what the saved settings say ------------------------------------------------------------------
    let at = 0, on = new Set(), holds = "", timer;   // holds: "", "nsfw" or "all"
    function settings(now = Date.now()) {
        if (at && now - at < FRESH && now >= at) return;
        at = now;
        const before = `${[...on]} ${holds}`;
        on = new Set([...layers.keys()].filter(name => cinder.isOn(name)));
        const silent = what => cinder.protectors(what).some(g => !spoken.includes(g.name));
        holds = silent("pictures") ? "all" : silent("nsfw pictures") ? "nsfw" : "";
        if (holds && timer === undefined) timer = setTimeout(() => { timer = undefined; at = 0; settings(); }, AGAIN);
        if (before === `${[...on]} ${holds}`) return;
        merged.clear();
        rowsOf.remake();
    }
    const changed = ids => { at = 0; if (ids) for (const id of ids) merged.delete(id); else merged.clear(); settings(); rowsOf.remake(ids); };
    const lookOf = id => {
        if (!layers.size) return undefined;
        if (merged.size > MOST) merged.clear();
        if (!merged.has(id)) merged.set(id, together([...layers].filter(([name]) => on.has(name)).map(([, l]) => l.looks.get(id))));
        return merged.get(id);
    };

    // ---- channels ---------------------------------------------------------------------------------------
    const saysNsfw = c => { const v = [c.nsfw, c.nsfw_].find(x => typeof x === "boolean"); return v !== undefined ? v : typeof c.isNSFW === "function" ? c.isNSFW() : undefined; };
    // A thread is as its channel is. A channel of a server that doesn't say so counts as NSFW: in doubt it is blurred.
    function nsfw(id, except) {
        const S = store(CHANNELS), c = S && S.getChannel(id);
        if (!c) return true;
        const parent = c.parent_id && S.getChannel(c.parent_id);
        if (except && (except.includes(c.id) || c.parent_id && except.includes(c.parent_id))) return false;
        if (!c.guild_id) return false;
        const says = [c, parent].filter(Boolean).map(saysNsfw);
        return says.includes(true) || !says.some(v => v === false);
    }

    // ---- a row ----------------------------------------------------------------------------------------------
    function recordFor(record) {
        settings();
        const start = Date.now();
        let look = lookOf(record.id);
        const hiding = look && (look.hide || look.blur);
        if (look && paused) look = hiding ? { hide: look.hide, blur: look.blur } : undefined;
        for (const [name, l] of layers) if (l.rule && on.has(name) && !(look && look.blur) && nsfw(record.channel_id, l.rule.except)) look = together([look, { blur: true }]);
        const hold = !holds || opened.has(record.id) ? undefined : holds === "all" ? "hide" : nsfw(record.channel_id) ? "blur" : undefined;
        if (!look && !hold) { held.delete(record.id); return record; }
        const known = made.get(record), key = `${!!(look && look.hide)} ${!!(look && look.blur)} ${paused}`;
        if (known && known.look === merged.get(record.id) && known.key === key && known.held === hold) return known.record;
        const out = looked(record, look, hold);
        if (hold && leftOut(record, out) && !(look && look.hide)) held.add(record.id); else held.delete(record.id);
        made.set(record, { look: merged.get(record.id), key, held: hold, record: out });
        const took = Date.now() - start;
        if (took >= SLOW) {
            slowly(took);
            if (!paused && ++slow >= TIMES) {
                paused = true;
                slow = 0;
                cinder.report("look-paused");
                setTimeout(() => { paused = false; changed(); }, PAUSE);
            }
        }
        return out;
    }

    // ---- people, and messages that are answered, that Discord doesn't have ---------------------------------------
    // Discord asks its stores for them while it makes the row. They answer differently for that moment only.
    const people = new WeakMap(), answers = new WeakMap();   // look -> Map(id -> UserRecord), and what the store would say
    function peopleOf(look) {
        const User = store(USER), users = look.users;
        if (!people.has(look)) people.set(look, new Map(typeof User === "function" ? pick("MESSAGE_UPDATE", { mentions: users }).mentions.filter(Boolean).map(u => [u.id, new User(u)]) : []));
        return people.get(look);
    }
    function answerOf(look) {
        const { ReferencedMessageState: state } = cinder.find(REPLIES) || {}, create = cinder.value(cinder.find(RECORDS), "createMessageRecord");
        if (!state || typeof create !== "function") return undefined;
        if (!answers.has(look)) {
            const m = look.reply && pick("MESSAGE_UPDATE", look.reply);
            answers.set(look, look.reply === null ? { state: state.DELETED } : m && m.author ? { state: state.LOADED, message: create(m) } : undefined);
        }
        return answers.get(look);
    }
    function instead(object, name, fn, then) {
        if (!object || typeof object[name] !== "function") return then();
        const own = Object.getOwnPropertyDescriptor(object, name), real = object[name];
        try {
            Object.defineProperty(object, name, { value: function () { return fn(real, this, arguments); }, configurable: true, writable: true, enumerable: true });
        } catch (e) { return then(); }
        try { return then(); } finally { if (own) Object.defineProperty(object, name, own); else delete object[name]; }
    }
    function during(record, make) {
        const look = !paused && merged.get(record.id);
        if (!look || !look.users && look.reply === undefined) return make();
        const ref = record.messageReference;
        let known, answer;
        try {
            known = look.users && peopleOf(look);
            answer = look.reply !== undefined && ref && answerOf(look);
        } catch (e) { cinder.report("look"); }
        const { NOT_LOADED } = (cinder.find(REPLIES) || {}).ReferencedMessageState || {};
        const withPeople = () => known ? instead(store(USERS), "getUser", (real, self, args) => real.apply(self, args) || known.get(args[0]), make) : make();
        if (!answer || look.reply && look.reply.id !== ref.message_id) return withPeople();
        return instead(store(REPLIES), "getMessageByReference", (real, self, args) => {
            const own = real.apply(self, args), r = args[0];
            return own && own.state !== NOT_LOADED || !r || r.message_id !== ref.message_id ? own : answer;
        }, withPeople);
    }
    rowsOf.record({
        change(record) {
            try { return recordFor(record); } catch (e) {
                cinder.report("look");
                // A plugin that hides something is on: nothing of the kind is drawn by mistake.
                return holds || [...layers].some(([name, l]) => on.has(name) && (l.rule || (l.looks.get(record.id) || {}).hide)) ? bare(record) : record;
            }
        },
        during,
    });

    // ---- the link of a message that is held back --------------------------------------------------------------------
    const text = content => ({ type: "text", content });
    rowsOf.add({
        wanted: () => held.size > 0,
        change(shown, { id }) {
            if (!held.has(id)) return undefined;
            const nodes = [text("Hidden until Cinder answers. "), { type: "link", content: [text("Show")], target: { action: ACTION, id, messageId: id } }];
            return { content: around(shown.content, [], [{ nodes, small: true }]) };
        },
    });
    const look = taps(cinder, handlers => {
        const { handleTapLink } = handlers;
        if (typeof handleTapLink !== "function") return false;
        handlers.handleTapLink = function (event) {
            const data = event && event.nativeEvent && event.nativeEvent.data;
            if (!data || data.action !== ACTION) return handleTapLink.apply(this, arguments);
            opened.add(data.id);
            return rowsOf.remake([data.id]);
        };
    });

    settings();
    const layer = name => { if (!layers.has(name)) layers.set(name, { looks: new Map(), rule: null }); return layers.get(name); };
    return {
        late: true,
        module(exports, info) {
            // Then nothing can be held back. Whoever counts on it is told.
            if (info.path === ROW && typeof cinder.value(exports, "generateMessageRowData") !== "function") {
                const names = [...new Set(["pictures", "nsfw pictures"].flatMap(what => cinder.protectors(what)).map(g => g.name))];
                if (names.length) missing(cinder, names, "Cinder can't change what it shows. Update Cinder, or don't count on it until then.");
            }
            done(info, rowsOf.look(exports, info), look(exports, info));
        },
        on: {
            looks(name, entries, all) {
                const { looks } = layer(name), ids = new Set(entries.map(([id]) => id));
                if (all) { for (const id of looks.keys()) ids.add(id); looks.clear(); }
                for (const [id, l] of entries) if (l) looks.set(id, l); else looks.delete(id);
                changed([...ids]);
            },
            rule(name, rule) { layer(name).rule = rule; changed(); },
            spoken(names) { spoken = names; changed(); },
            gone(name) { layers.delete(name); spoken = spoken.filter(n => n !== name); changed(); },
        },
    };
};
