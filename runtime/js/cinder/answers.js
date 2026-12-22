// What only the user sees (sendBotMessage) on a host that can't put it into the chat: a note above the message box,
// with the same text, a way to copy it and a way to close it (docs/host-contract.md, "Answers only you see").
// Only as an answer to the user's own command or tap (js/cinder.js takeAnswer): a plugin can't put notes there by itself.
// It is for the chat it was asked in. When the user is in another one by then, a short "/petpet is done" says so, with
// a way back, and the answer waits there.
// The text goes to the host and nowhere else, and is never logged.
import { copyToClipboard } from "@utils/clipboard";
import { FluxDispatcher } from "@webpack/common";
import { Parser } from "cinder/markdown";
import { accountGeneration, SelectedChannelStore } from "cinder/stores";
import { addSlotRenderer, removeSlotRenderer, renderAll } from "cinder/ui";

const C = globalThis.__cinder, N = globalThis.__native;
const LIMIT = 20;            // the oldest goes first
const open = new Map();      // id -> { slot, render, text, channelId }. channelId "": it says that an answer waits
const waiting = new Map();   // channel -> { note: id, messages }
let account;                 // whose they are
let count = 0;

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
// The user is in another chat, or has another account.
const moved = C.unowned(() => {
    const here = C.openChat(), other = account !== accountGeneration();
    if (other) waiting.clear();
    if (other || here !== undefined) for (const [id, a] of [...open]) if (other || a.channelId && a.channelId !== here) hide(id);
    const w = waiting.get(here);
    if (!w) return;
    waiting.delete(here);
    hide(w.note);
    for (const m of w.messages) put(here, m);
});
C.answerClosed = id => {
    remove(String(id));
    for (const [channelId, w] of waiting) if (w.note === String(id)) waiting.delete(channelId);
};
C.answerCopy = id => { const a = open.get(String(id)); if (a) copyToClipboard(a.text); };

// One note. false when the host can't.
function show(channelId, name, text, content) {
    const id = String(++count), slot = `answer:${id}`;
    const render = C.unowned(() => C.h("div", { style: { display: "flex", flexDirection: "column", gap: 4 } }, content()));   // nobody's: it stays when its plugin goes off
    addSlotRenderer(slot, render);
    renderAll();   // the tree is there before the host draws the note
    if (!N.answerShow(id, channelId, name)) { removeSlotRenderer(slot, render); return false; }
    open.set(id, { slot, render, text, channelId });
    while (open.size > LIMIT) { const oldest = open.keys().next().value; N.answerHide(oldest); C.answerClosed(oldest); }
    return id;
}
function put(channelId, message) {
    const text = textOf(message), guildId = C.channelGuild(channelId);
    return !!text && !!show(channelId, message.author?.global_name ?? message.author?.username ?? "Cinder", text, () => [Parser.parse(text, false, { guildId }), linksOf(text)]);
}
const back = channelId => C.openUrl(`https://discord.com/channels/${C.channelGuild(channelId) ?? "@me"}/${channelId}`);

/** Shows it, or keeps it for when the user is back in that chat. about: what is answered, such as "/petpet". */
export function showAnswer(channelId, message, about) {
    channelId = String(channelId);
    if (!account && account !== 0) {
        FluxDispatcher.subscribe("CHANNEL_SELECT", moved);
        SelectedChannelStore.addChangeListener(moved);
    }
    if (account !== accountGeneration()) { moved(); account = accountGeneration(); }
    const here = C.openChat();
    if (here === undefined || here === channelId) return put(channelId, message);
    const w = waiting.get(channelId);
    if (w) { w.messages = [...w.messages, message].slice(-LIMIT); return true; }
    const note = show("", `${about} is done`, "", () => C.h("div", { onClick: () => { back(channelId); }, style: { color: "var(--text-link)" } }, "Go back to its answer"));
    if (note) waiting.set(channelId, { note, messages: [message] });
    return !!note;
}
