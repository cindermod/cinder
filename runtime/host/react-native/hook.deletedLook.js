// MessageLogger: a deleted message stays in the chat, in red, and an edited one shows its old versions above its
// text. All of it is kept here, in Discord's own memory, where the messages are anyway. Nothing is written to the
// phone, nothing is sent, and no text goes to the plugins but the one the user taps "(edited)" of.
//
// Dispatcher.addInterceptor lets this look at a deletion or an edit just before Discord handles it. Every other
// part of Discord handles it as always (what is unread, replies, what it saves). Only the list of the chat doesn't
// let go of a kept message: ChannelMessages.remove(). When Discord loads the chat again, which a phone does whenever
// it was away, the server doesn't have it any more, and it is put back: each new list goes through commit().
import { around } from "./lib/blocks.js";
import { logged } from "./lib/logged.js";
import { rows, settle } from "./lib/rows.js";
import { taps } from "./lib/taps.js";
import { ui } from "./lib/ui.js";

const LISTS = "lib/ChannelMessages.tsx", STORE = "stores/MessageStore.tsx", DISPATCHER = "Dispatcher.tsx";
const MOST = 500, VERSIONS = 20, CHARACTERS = 1000000;   // the oldest go first
const EPHEMERAL = 1 << 6;                                // "only you can see this": dismissed, not deleted
const ACTION = "cinder-history";
const RED = "#da3e44", RED_BEHIND = "#da3e441a";
// What may stand in small text. Anything else (code blocks, lists, quotes) ends its line by itself and stays as it is.
const INLINE = new Set(["text", "strong", "em", "u", "s", "inlineCode", "link", "mention", "channelMention", "channel", "emoji", "customEmoji", "timestamp", "spoiler"]);

const text = content => ({ type: "text", content });
const inline = nodes => nodes.every(n => n && INLINE.has(n.type) && (!Array.isArray(n.content) || inline(n.content)));
const when = v => v && typeof v.toISOString === "function" ? v.toISOString() : typeof v === "string" ? v : undefined;
const SOON = 30;   // ms. Many deletions at once make one list of ids
const newer = (a, b) => a.length !== b.length ? a.length > b.length : a > b;   // ids are numbers too long for one

export default cinder => {
    const list = rows(cinder), done = settle(cinder);
    const log = new Map();        // id -> { id, channel, record, deleted, quiet, edits: [{ record, content, at, theme, nodes }], first }
    const channels = new Map();   // channel -> Set of ids in log
    let rules = null, characters = 0, tappable = false, watching = false;
    let lists, store, dispatcher;

    const find = path => cinder.value(cinder.find(path), "default");
    const due = new Set();   // channels whose ids the plugin's menus don't know yet
    function tell(channel) {
        if (!due.size) setTimeout(() => { for (const c of due) cinder.post("ids", c, [...channels.get(c) || []]); due.clear(); }, SOON);
        due.add(channel);
    }
    const size = e => (e.deleted ? e.record.content.length : 0) + e.edits.reduce((n, v) => n + v.content.length, 0);

    // ---- keeping ------------------------------------------------------------------------------
    function ignored(record, channelId) {
        const { author } = record, channel = find("stores/ChannelStore.tsx")?.getChannel(channelId), me = find("stores/UserStore.tsx")?.getCurrentUser();
        if (record.flags & EPHEMERAL || record.state && record.state !== "SENT" || typeof record.content !== "string") return true;
        return rules.bots && author.bot || rules.self && me && author.id === me.id || rules.users.includes(author.id)
            || rules.channels.includes(channelId) || channel && (rules.channels.includes(channel.parent_id) || rules.guilds.includes(channel.guild_id));
    }
    const shown = (channelId, id) => { const messages = lists.get(channelId); return messages && messages.get(id); };
    function entry(record, channelId) {
        let e = log.get(record.id);
        if (!e) {
            log.set(record.id, e = { id: record.id, channel: channelId, record, deleted: false, quiet: false, edits: [], first: when(record.editedTimestamp) || when(record.timestamp) });
            if (!channels.has(channelId)) channels.set(channelId, new Set());
            channels.get(channelId).add(record.id);
        }
        return e;
    }
    // Changes an entry, and keeps count of what all of them hold.
    function change(e, how) {
        characters -= size(e);
        how(e);
        characters += size(e);
        list.again([e.id]);
        for (const [id] of log) {
            if (log.size <= MOST && characters <= CHARACTERS || id === e.id) break;
            forget(id);
        }
        tell(e.channel);
    }
    function removed(channelId, id) {
        const record = shown(channelId, id);
        if (!record || ignored(record, channelId)) return;
        change(entry(record, channelId), e => { e.record = record; e.deleted = true; });
    }
    function edited(message) {
        const record = shown(message.channel_id, message.id);
        if (!record || typeof message.content !== "string" || !message.edited_timestamp || message.content === record.content || ignored(record, message.channel_id)) return;
        // Only its text: the pictures and embeds are still on the message itself.
        const old = Object.assign(Object.create(Object.getPrototypeOf(record)), record, { embeds: [], attachments: [], reactions: [], messageReference: null, poll: undefined, components: [] });
        change(entry(record, message.channel_id), e => {
            e.edits.push({ record: old, content: record.content, at: message.edited_timestamp });
            if (e.edits.length > VERSIONS) e.first = e.edits.shift().at;
        });
    }
    function before(action) {
        if (action.type === "LOGOUT") return forgetAll();
        if (action.type === "CHANNEL_DELETE" || action.type === "THREAD_DELETE") { for (const id of [...channels.get(action.channel && action.channel.id) || []]) forget(id); return undefined; }
        if (!rules) return undefined;
        // local: one that was never sent, or that only you could see.
        if (rules.deletes && action.type === "MESSAGE_DELETE" && !action.local) removed(action.channelId, action.id);
        else if (rules.deletes && action.type === "MESSAGE_DELETE_BULK") for (const id of action.ids) removed(action.channelId, id);
        else if (rules.edits && action.type === "MESSAGE_UPDATE" && action.message) edited(action.message);
        return undefined;
    }
    // It can't be taken away again, so it is only added once somebody wants it. false: Discord goes on.
    function watch() {
        if (watching) return;
        watching = true;
        dispatcher.addInterceptor(action => {
            if (log.size || rules) try { before(action); } catch (e) { cinder.report("message-log"); }
            return false;
        });
    }

    // ---- the list of a chat -------------------------------------------------------------------
    function restore(messages) {
        const ids = messages && messages.ready && channels.get(messages.channelId);
        if (!ids || !messages.length && messages.hasMoreBefore) return messages;
        for (const id of ids) {
            const e = log.get(id), last = messages.last();
            // What is after the part that is loaded comes back with its part. insertInOrder looks at what is before it.
            if (!e.deleted || messages.has(id) || messages.hasMoreAfter && (!last || newer(id, last.id))) continue;
            messages = messages.insertInOrder(e.record);
        }
        return messages;
    }
    function hookLists() {
        lists = find(LISTS);
        const made = cinder.value(lists, "prototype");
        if (typeof lists?.commit !== "function" || typeof lists.get !== "function" || ["get", "has", "last", "remove", "removeMany", "insertInOrder"].some(name => typeof made?.[name] !== "function")) return false;
        const { commit } = lists, { remove, removeMany } = made;
        const kept = id => { const e = log.get(id); return !!e && e.deleted; };
        cinder.replace(made, "remove", function (id) { return kept(id) ? this : remove.apply(this, arguments); });
        cinder.replace(made, "removeMany", function (ids) {
            const gone = log.size ? ids.filter(id => !kept(id)) : ids;
            return gone.length ? removeMany.call(this, gone) : this;
        });
        cinder.replace(lists, "commit", function (messages) {
            if (log.size) try { messages = restore(messages); } catch (e) { cinder.report("message-log"); }
            return commit.call(this, messages);
        });
        return true;
    }

    // ---- letting go ---------------------------------------------------------------------------
    function drop(id) {
        const e = log.get(id), ids = channels.get(e.channel);
        characters -= size(e);
        log.delete(id);
        ids.delete(id);
        if (!ids.size) channels.delete(e.channel);
        tell(e.channel);
        return e;
    }
    // A deleted message without its mark would look like one that is still there, so it leaves the chat too.
    function forget(id) {
        const e = log.get(id);
        if (!e) return;
        drop(id);
        const messages = e.deleted && lists.get(e.channel);
        if (messages && messages.has(id)) { lists.commit(messages.remove(id)); store.emitChange(); } else list.again([id]);
    }
    function forgetAll() { for (const id of [...log.keys()]) forget(id); }

    // ---- drawing ------------------------------------------------------------------------------
    // An old version as Discord writes a message, small, with "(edited)" behind it as on desktop.
    function version(v, id, theme) {
        if (!v.nodes || v.theme !== theme) { v.nodes = list.contentOf(v.record) || [text(v.content)]; v.theme = theme; }
        const label = [text("(edited)")];
        const mark = tappable ? { type: "link", content: label, target: { action: ACTION, id, messageId: id } } : label[0];
        return inline(v.nodes) ? [{ nodes: [...v.nodes, text(" "), mark], small: true }] : [{ nodes: v.nodes, small: false }, { nodes: [mark], small: true }];
    }
    list.add({
        wanted: () => log.size > 0,
        change(now, { id, theme }) {
            const e = log.get(id), out = {};
            if (!e) return undefined;
            if (e.edits.length && rules && rules.inline) out.content = around(now.content, e.edits.flatMap(v => version(v, id, theme)), []);
            if (e.deleted) {
                // For VoiceOver, also when the red is switched off.
                out.timestampAccessibilityLabel = `${now.timestampAccessibilityLabel || ""}, deleted`;
                if (!e.quiet) {
                    const { processColor } = ui(cinder).RN;
                    out.textColor = processColor(RED);
                    out.backgroundHighlight = { backgroundColor: processColor(RED_BEHIND), gutterColor: processColor(RED) };
                }
            }
            return out;
        },
    });
    const look = taps(cinder, handlers => {
        const { handleTapLink } = handlers;
        if (typeof handleTapLink !== "function") return;
        tappable = true;
        handlers.handleTapLink = function (event) {
            const data = event && event.nativeEvent && event.nativeEvent.data;
            if (!data || data.action !== ACTION) return handleTapLink.apply(this, arguments);
            const e = log.get(data.id), now = e && (shown(e.channel, e.id) || e.record);
            if (!e || !e.edits.length) return undefined;
            const channel = find("stores/ChannelStore.tsx")?.getChannel(e.channel);
            return cinder.post("open", { id: e.id, channel_id: e.channel, guild_id: channel && channel.guild_id || undefined }, {
                edits: e.edits.map(v => ({ content: v.content, timestamp: v.at })), content: now.content,
                timestamp: when(now.timestamp), firstEditTimestamp: e.first, deleted: e.deleted,
            });
        };
    });
    logged.of = id => {
        const e = log.get(id);
        return e && { deleted: e.deleted, editHistory: e.edits.map(v => ({ timestamp: v.at })) };
    };

    let kept;
    return {
        late: true,
        module(exports, info) {
            if (kept === undefined && [LISTS, STORE, DISPATCHER].every(path => find(path))) {
                store = find(STORE);
                dispatcher = find(DISPATCHER);
                kept = typeof store.emitChange === "function" && typeof dispatcher.addInterceptor === "function" && hookLists();
            }
            look(exports, info);
            done(info, kept, list.look(exports, info));
        },
        on: {
            rules(now) {
                const inlineBefore = rules && rules.inline;
                rules = now;
                if (!rules) return forgetAll();
                watch();
                for (const channel of channels.keys()) tell(channel);
                if (rules.inline !== inlineBefore) list.again([...log.keys()]);
            },
            toggle(id) { const e = log.get(id); if (e) { e.quiet = !e.quiet; list.again([id]); } },
            clear: forget,
        },
    };
};
