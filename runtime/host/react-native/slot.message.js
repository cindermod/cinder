// What plugins put above or below a message: Translate's translation, MessageLinkEmbeds' previews.
// lib/blocks.js makes text and embeds of it, which become part of the message's own. They are below its text,
// or above it ("top:<id>"), and embeds are after Discord's.
import { around, blocks, embedOf } from "./lib/blocks.js";
import { rows, settle } from "./lib/rows.js";
import { taps } from "./lib/taps.js";

const COLORS = "modules/messages/native/renderer/resolveMessageContentColors.tsx";
// A link whose target is an object with an action, as in Discord's own system messages: a tap on it gives the
// object to handleTapLink. Discord does nothing for an action it doesn't know.
const ACTION = "cinder";

export default cinder => {
    const list = rows(cinder), done = settle(cinder);
    const trees = new Map();        // "<id>" or "top:<id>" -> tree
    const made = new WeakMap();     // tree -> its blocks
    const ours = new Map();         // id -> how many embeds of Discord's come before the first of ours
    let colorsOf;
    const get = (name, messageId) => {
        const tree = trees.get(name);
        if (!tree) return { lines: [], cards: [] };
        if (!made.has(tree)) made.set(tree, blocks(tree, id => ({ action: ACTION, id: String(id), messageId })));
        return made.get(tree);
    };
    list.add({
        wanted: () => trees.size > 0,
        change(shown, { id, theme }) {
            ours.delete(id);
            // Discord's lines about calls, pins and new members can't have embeds, so nothing goes there.
            if (!trees.has(id) && !trees.has(`top:${id}`) || !("embeds" in shown)) return undefined;
            const top = get(`top:${id}`, id), under = get(id, id);
            const out = {}, cards = top.cards.concat(under.cards);
            if (top.lines.length || under.lines.length) out.content = around(shown.content, top.lines, under.lines);
            if (cards.length) {
                const colors = colorsOf(theme, false), before = shown.embeds || [];
                ours.set(id, before.length);
                out.embeds = before.concat(cards.map((c, i) => embedOf(c, `cinder-${id}-${i}`, colors)));
            }
            return out;
        },
    });
    const look = taps(cinder, handlers => {
        const { handleTapLink, handleTapImage } = handlers;
        if (typeof handleTapLink !== "function" || typeof handleTapImage !== "function") return false;
        handlers.handleTapLink = function (event) {
            const data = event && event.nativeEvent && event.nativeEvent.data;
            if (data && data.action === ACTION) return cinder.post("click", data.id);
            return handleTapLink.apply(this, arguments);
        };
        // Discord looks a tapped picture up in the message, which doesn't have ours.
        handlers.handleTapImage = function (event) {
            const e = event && event.nativeEvent;
            if (e && ours.has(e.id) && /^embed/.test(e.type) && e.index >= ours.get(e.id)) return undefined;
            return handleTapImage.apply(this, arguments);
        };
        return true;
    });
    return {
        late: true,
        module(exports, info) {
            if (info.path === COLORS && colorsOf === undefined) {
                const resolve = cinder.value(exports, "default");
                colorsOf = typeof resolve === "function" ? resolve : false;
            }
            done(info, list.look(exports, info), look(exports, info), colorsOf === undefined ? undefined : !!colorsOf);
        },
        on: {
            set(name, tree) {
                if (tree) trees.set(name, tree); else trees.delete(name);
                const id = name.replace(/^top:/, "");
                if (!tree) ours.delete(id);
                list.again([id]);
            },
        },
    };
};
