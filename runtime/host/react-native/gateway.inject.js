// Shows something on this device only: a message that nobody else has, or a change to one that Discord shows.
//
// It goes straight into Discord's list of messages, and not through Discord's dispatcher: there, two dozen
// other places would take it for real, among them the one that saves messages on the phone and the one that tells
// Discord what has been read. So it is gone when Discord loads the messages again, and nothing is sent.
//
// A message of Cinder's looks like Discord's own "only you can see this" messages (the same mark), which can't be
// answered, forwarded or reacted to. Cinder adds that it can't be edited or reported, and stops every request
// about one, because the server has never heard of it. Nothing is hooked before the first such message.
import list from "../gateway.json";
import { allowed, LOCAL, MEDIA, media, SENT, SHOWN, snapshots } from "../changes.mjs";
import { makeFilter } from "../gateway.mjs";
import { answerSome } from "./lib/http.js";
import { keep, keptOf } from "./lib/kept.js";
import { marks } from "./lib/marks.js";
import { stopped, routeOf } from "../routes.mjs";

const LISTS = "lib/ChannelMessages.tsx", STORE = "stores/MessageStore.tsx", RECORDS = "modules/messages/MessageRecordUtils.tsx";
// What decides whether Discord offers something for a message: path -> functions that get the message.
const OFFERS = {
    "modules/messages/canEditMessage.tsx": ["default"],
    "utils/ReportUtils.tsx": ["canReportMessage", "canDeleteAndReportMessage"],
    "modules/report_to_mod/ReportToModUtils.tsx": ["canReportMessageToMods"],
};
const ID = /^\d{17,20}$/;
const CINDER = "1";   // Discord's own number for a bot that exists only in the app

export default cinder => {
    const pick = makeFilter(list);
    const ours = new Set();    // the ids of the messages made here
    const shownSo = marks(cinder, "inject-shown", [1, 10, 100]), changedSo = marks(cinder, "inject-changed", [1, 10, 100]);
    let changes = 0;
    const text = (v, or) => typeof v === "string" ? v : or;
    const store = path => { const e = cinder.find(path); return e && e.default; };
    const method = (o, name) => !!o && typeof o[name] === "function";

    function ready() {
        const M = store(LISTS), R = cinder.find(RECORDS);
        if (!M || !store(STORE) || !R) return;
        if (method(M, "get") && method(M, "commit") && method(store(STORE), "emitChange") && method(R, "createMessageRecord") && method(R, "updateMessageRecord")) cinder.ready();
        else cinder.missing();
    }
    function commit(messages) {
        store(LISTS).commit(messages);
        store(STORE).emitChange();
    }

    // ---- a message that only you can see ----
    function show({ id, channel_id, content, author }) {
        const messages = store(LISTS).get(channel_id);
        // Discord doesn't add a message to a channel that isn't loaded either.
        if (!ID.test(id) || !messages || !messages.ready || messages.has(id)) return cinder.report("inject-lost");
        const now = store("stores/UserStore.tsx"), me = method(now, "getCurrentUser") && now.getCurrentUser();
        // Only from you, or from a bot that isn't there.
        const own = !!author && !!me && author.id === me.id;
        const name = text(author && author.username, "Cinder");
        const at = store("stores/DimensionStore.tsx");
        protect(id);
        shownSo(ours.size);
        commit(messages.receiveMessage({
            id, channel_id, type: 0, flags: LOCAL, content: text(content, ""), timestamp: new Date().toISOString(), edited_timestamp: null,
            author: {
                id: own ? me.id : CINDER, username: name, global_name: text(author && author.global_name, own ? null : name),
                discriminator: text(author && author.discriminator, "0"), avatar: own ? text(author.avatar, null) : null, bot: !own,
            },
            attachments: [], embeds: [], mentions: [], mention_roles: [], mention_everyone: false, pinned: false, tts: false,
        }, !method(at, "isAtBottom") || at.isAtBottom(channel_id) !== false));
    }
    let guarded = false;
    function protect(id) {
        ours.add(id);
        if (guarded) return;
        guarded = true;
        for (const path of Object.keys(OFFERS)) if (cinder.find(path)) refuse(cinder.find(path), path);
        // Without this a tap on Delete would ask the server to delete something it doesn't have.
        if (!answerSome(cinder, request)) cinder.report("inject-open");
    }
    function refuse(exports, path) {
        for (const name of OFFERS[path]) {
            const can = cinder.value(exports, name);
            if (typeof can === "function") cinder.replace(exports, name, function (...args) {
                return args.some(a => a && ours.has(a.id)) ? false : can.apply(this, args);
            });
        }
    }
    // Whether some data names one of them. Text that somebody wrote doesn't count.
    function names(v, depth = 0) {
        if (typeof v === "string") return ours.has(v);
        if (!v || typeof v !== "object" || depth > 6) return false;
        return Object.keys(v).some(k => k !== "content" && names(v[k], depth + 1));
    }
    function request(verb, { url, body } = {}) {
        // In the query of a GET it is only a point in time: what came before or after it.
        if (typeof url !== "string") return undefined;
        const parts = url.split("?")[0].split("/"), id = parts.find(p => ours.has(p));
        if (id === undefined && !names(body)) return undefined;
        const at = parts.indexOf("channels");
        if (verb === "DELETE" && parts[at + 2] === "messages" && parts[at + 3] === id && parts.length === at + 4) {
            const messages = store(LISTS).get(parts[at + 1]);
            if (messages && messages.has(id)) commit(messages.remove(id));
            return { status: 204, body: {} };
        }
        cinder.report("inject-stopped");
        return stopped(`${verb} ${routeOf(url)}`);
    }

    // ---- a change to a message that is there ----
    function update({ id, channel_id, changes: fields }) {
        const messages = store(LISTS).get(channel_id);
        if (!messages || !messages.has(id)) return;
        const now = allowed("inject", "MESSAGE_UPDATE", fields);
        changedSo(++changes);
        commit(messages.update(id, message => changed(message, now)));
    }
    function changed(message, now) {
        const { createMessageRecord, updateMessageRecord } = cinder.find(RECORDS);
        const { sent, shown } = keptOf(message.id);
        const set = {}, raw = {}, before = {};
        for (const f of [...MEDIA, "message_snapshots"]) if (now[f] !== undefined && SHOWN[f] in message) {
            const name = SHOWN[f];
            const how = (own, names) => f === "message_snapshots" ? snapshots(now[f], own, names) : media(f, now[f], own, names);
            // From what is on screen, else from what plugins hid: before Discord made anything of it, or after.
            const own = [[message[name], SHOWN], [sent[f], SENT], [shown[f], SHOWN]].map(([v, names]) => ({ value: how(v, names), names })).find(x => whole(f, now[f], x));
            // After a restart nothing is left of it here, only the copy that plugins have.
            const value = own ? own.value : f === "components" ? undefined : pick("MESSAGE_UPDATE", { [f]: now[f] })[f];
            if (!value || !own && f === "message_snapshots" && !alike(message[name], value)) continue;
            if (own && own.names === SHOWN || f === "attachments" || f === "sticker_items") set[name] = value; else raw[f] = value;
            before[f] = message[name];
        }
        keep(message.id, "shown", before);
        if (now.mentions) mention(message, now.mentions, set);
        if (now.referenced_message !== undefined) reply(message, now.referenced_message, createMessageRecord);
        // Discord's own way to change a message leaves out what isn't given, but not whether it is pinned.
        if (Object.keys(raw).length) message = updateMessageRecord(message, { ...raw, id: message.id, channel_id: message.channel_id, pinned: message.pinned });
        return Object.assign(Object.create(Object.getPrototypeOf(message)), message, set);
    }
    // Whether nothing is missing of what the plugins want to show.
    const count = v => Array.isArray(v) ? v.length : 0;
    const whole = (f, now, { value, names }) => !!value && (f === "components" || count(value) === count(now)
        && (f !== "message_snapshots" || value.every((s, i) => MEDIA.every(m => count(now[i] && now[i].message && now[i].message[m]) <= count(s.message && s.message[names[m]])))));
    // A forwarded message gets its pictures back, never another text.
    const alike = (own, again) => Array.isArray(own) && own.length === again.length && own.every((s, i) => s.message && again[i].message && (s.message.content || "") === (again[i].message.content || ""));

    // People that Discord hasn't heard of, so that a mention has a name. Never one that Discord knows.
    const people = new Map();
    let known;   // Discord's own answer
    function mention(message, users, set) {
        const S = store("stores/UserStore.tsx"), User = store("records/UserRecord.tsx");
        if (!Array.isArray(users) || !method(S, "getUser") || typeof User !== "function" || !Array.isArray(message.mentions)) return;
        if (!known) known = S.getUser;
        const more = [];
        for (const u of pick("MESSAGE_UPDATE", { mentions: users }).mentions) {
            if (!u || !ID.test(u.id) || known.call(S, u.id)) continue;
            people.set(u.id, new User(u));
            more.push(u.id);
        }
        if (!more.length) return;
        if (S.getUser === known) cinder.replace(S, "getUser", function (id) { return known.apply(this, arguments) || people.get(id); });
        set.mentions = message.mentions.concat(more.filter(id => !message.mentions.includes(id)));
    }

    // The message that a reply answers, where Discord didn't get it.
    const replies = new Map();   // "channel/message" -> what Discord's store would say
    function reply(message, answered, createMessageRecord) {
        const all = cinder.find("modules/replies/ReferencedMessageStore.tsx"), S = all && all.default, state = all && all.ReferencedMessageState;
        const ref = message.messageReference;
        if (!method(S, "getMessageByReference") || !state || !ref || !ref.message_id) return;
        let found;
        if (answered === null) found = { state: state.DELETED };
        else {
            const m = pick("MESSAGE_UPDATE", answered);
            if (!m || m.id !== ref.message_id || !m.author) return;
            found = { state: state.LOADED, message: createMessageRecord(m) };
        }
        const { getMessageByReference } = S;
        if (!replies.size) cinder.replace(S, "getMessageByReference", function (r) {
            const own = getMessageByReference.apply(this, arguments);
            return own && own.state !== state.NOT_LOADED ? own : r && replies.get(`${r.channel_id}/${r.message_id}`) || own;
        });
        replies.set(`${ref.channel_id}/${ref.message_id}`, found);
        S.emitChange();
    }

    return {
        several: true,
        module(exports, { path }) {
            if (path === LISTS || path === STORE || path === RECORDS) ready();
            else if (guarded && OFFERS[path]) refuse(exports, path);
        },
        on: { show, update },
    };
};
