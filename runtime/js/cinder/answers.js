// What only the user sees (sendBotMessage) on a host that can't put it into the chat: a note above the message box,
// with the same text, a way to copy it and a way to close it (docs/host-contract.md, "Answers only you see").
// Only as an answer to the user's own command or tap (C.mayAnswer): a plugin can't put notes there by itself.
// The text goes to the host and nowhere else, and is never logged.
import { copyToClipboard } from "@utils/clipboard";
import { FluxDispatcher } from "@webpack/common";
import { Parser } from "cinder/markdown";
import { ChannelStore, SelectedChannelStore } from "cinder/stores";
import { addSlotRenderer, removeSlotRenderer, renderAll } from "cinder/ui";

const C = globalThis.__cinder, N = globalThis.__native;
const LIMIT = 20;            // the oldest goes first
const open = new Map();      // id -> { slot, render, text, channelId }
let count = 0, watching = false;

// All that a note can show of a message, as text.
function textOf({ content, embeds, attachments }) {
    const parts = [content];
    for (const e of Array.isArray(embeds) ? embeds : [])
        parts.push([e.author?.name, e.title && (e.url ? `[**${e.title}**](${e.url})` : `**${e.title}**`), e.description, ...(e.fields ?? []).map(f => `**${f.name}**\n${f.value}`), e.footer?.text].filter(Boolean).join("\n"));
    for (const a of Array.isArray(attachments) ? attachments : []) parts.push(a.url ? `[${a.filename ?? "file"}](${a.url})` : a.filename);
    return parts.filter(t => typeof t === "string" && t.trim()).join("\n\n");
}

// The elements of a line have one look together (cinder/markdown.js), so a link inside a text can't be tapped. The
// links of a text come below it, one to a line.
const LINKS = 5, LINK = /\[([^\]\n]+)\]\(<?(https?:\/\/[^\s()<>]+)>?\)|https?:\/\/[^\s<>()]+/g;
function linksOf(text) {
    const found = new Map();
    for (const [whole, label, url] of text.replace(/```[^]*?```/g, "").matchAll(LINK)) if (!found.has(url ?? whole)) found.set(url ?? whole, label ?? whole.replace(/^https?:\/\//, "").slice(0, 60));
    return [...found].slice(0, LINKS).map(([url, label]) => C.h("div", { key: url, onClick: () => { C.openUrl(url); }, style: { color: "var(--text-link)" } }, label));
}

function remove(id) {
    const a = open.get(id);
    if (!open.delete(id)) return;
    removeSlotRenderer(a.slot, a.render);
}
const hide = id => { remove(id); N.answerHide(id); };
// They belong to the chat that is open. Another account has none open at first.
const leave = C.unowned(() => { for (const [id, a] of [...open]) if (a.channelId !== SelectedChannelStore.getChannelId()) hide(id); });
C.answerClosed = id => remove(String(id));
C.answerCopy = id => { const a = open.get(String(id)); if (a) copyToClipboard(a.text); };

/** Shows it. False when the host can't, or when the user has gone to another chat. */
export function showAnswer(channelId, message) {
    const text = textOf(message), here = SelectedChannelStore.getChannelId();
    if (!text || here && String(here) !== String(channelId)) return false;
    if (!watching) {
        watching = true;
        FluxDispatcher.subscribe("CHANNEL_SELECT", leave);
        SelectedChannelStore.addChangeListener(leave);
    }
    const id = String(++count), slot = `answer:${id}`, name = message.author?.global_name ?? message.author?.username ?? "Cinder";
    const guildId = ChannelStore.getChannel(channelId)?.guild_id;
    // Nobody's: it stays when its plugin is switched off.
    const render = C.unowned(() => C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } }, Parser.parse(text, false, { guildId }), linksOf(text)));
    addSlotRenderer(slot, render);
    renderAll();   // the tree is there before the host draws the note
    if (!N.answerShow(id, String(channelId), name)) { removeSlotRenderer(slot, render); return false; }
    open.set(id, { slot, render, text, channelId: String(channelId) });
    while (open.size > LIMIT) hide(open.keys().next().value);
    return true;
}
