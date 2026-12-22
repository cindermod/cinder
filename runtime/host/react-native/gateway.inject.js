// Shows a message on this device only, that nobody else has.
//
// It goes straight into Discord's list of messages, and not through Discord's dispatcher: there, two dozen
// other places would take it for real, among them the one that saves messages on the phone and the one that tells
// Discord what has been read. So it is gone when Discord loads the messages again, and nothing is sent.
//
// A message of Cinder's looks like Discord's own "only you can see this" messages (the same mark), which can't be
// answered, forwarded or reacted to. Cinder adds that it can't be edited or reported, and stops every request
// about one, because the server has never heard of it. Nothing is hooked before the first such message.
import { LOCAL } from "../changes.mjs";
import { answerSome } from "./lib/http.js";
import { marks } from "./lib/marks.js";
import { stopped, routeOf } from "../routes.mjs";

const LISTS = "lib/ChannelMessages.tsx", STORE = "stores/MessageStore.tsx";
// What decides whether Discord offers something for a message: path -> functions that get the message.
const OFFERS = {
    "modules/messages/canEditMessage.tsx": ["default"],
    "utils/ReportUtils.tsx": ["canReportMessage", "canDeleteAndReportMessage"],
    "modules/report_to_mod/ReportToModUtils.tsx": ["canReportMessageToMods"],
};
const ID = /^\d{17,20}$/;
const CINDER = "1";   // Discord's own number for a bot that exists only in the app

export default cinder => {
    const ours = new Set();    // the ids of the messages made here
    const shownSo = marks(cinder, "inject-shown", [1, 10, 100]);
    const text = (v, or) => typeof v === "string" ? v : or;
    const store = path => { const e = cinder.find(path); return e && e.default; };
    const method = (o, name) => !!o && typeof o[name] === "function";

    function ready() {
        const M = store(LISTS);
        if (!M || !store(STORE)) return;
        if (method(M, "get") && method(M, "commit") && method(store(STORE), "emitChange")) cinder.ready();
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

    return {
        several: true,
        module(exports, { path }) {
            if (path === LISTS || path === STORE) ready();
            else if (guarded && OFFERS[path]) refuse(exports, path);
        },
        on: { show },
    };
};
