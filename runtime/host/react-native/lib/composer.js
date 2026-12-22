// Discord's message box, for composer.text, composer.refuse, commands and message.send.
//
// useChatInputRefs makes the object with which Discord's own code reads and changes a box: getText(),
// setText(text), insertText(text), clearText(). chatInputHandleSendText({ text, params }) is the one way a
// typed message takes; it first empties the box, its files and its reply, and then sends. So what must not be
// sent has to be known before it runs, or be put back (putBack).
import { ui } from "./ui.js";

const REFS = "modules/chat_input/native/useChatInputRefs.tsx", SEND = "modules/chat_input/native/accessories/ChatInputSendUtils.tsx";
const boxes = [];             // those on screen, the newest last: { channelId, ref }
const listeners = new Set();
const asks = {};              // see beforeSend
let boxPlaced = false, sendPlaced = false, sent;

const tell = () => { for (const f of listeners) f(); };
export const box = () => boxes[boxes.length - 1];
// A box that has gone away has no methods any more.
const read = ref => { const o = ref && ref.current, text = o && o.getText(); return typeof text === "string" ? text : ""; };
export const textIn = b => b ? read(b.ref) : "";
// f runs when another box is on screen, and when Discord has noted a new text of one.
export const onBox = f => { listeners.add(f); };

const isBox = r => !!r && !!r.current && ["getText", "setText", "insertText", "clearText"].every(k => typeof r.current[k] === "function");
const drafts = cinder => {
    const exports = cinder.find("stores/DraftStore.tsx"), type = cinder.value(exports, "DraftType");
    return { store: cinder.value(exports, "default"), type: type ? type.ChannelMessage : 0 };
};
const saveDraft = (cinder, channelId, text) => cinder.value(cinder.find("actions/DraftActionCreators.tsx"), "default").saveDraft(channelId, text, drafts(cinder).type);

// For a feature's module(): hooks the box when it comes along. True once it is there.
export function placeBox(cinder, exports, path) {
    if (path !== REFS || boxPlaced) return boxPlaced;
    const original = cinder.value(exports, "default");
    if (typeof original !== "function") return false;
    let listening = false;
    cinder.replace(exports, "default", function (options) {
        const refs = original.apply(this, arguments);
        const { React } = ui(cinder);
        if (!React) return refs;
        const channel = options && options.chatInputProps && options.chatInputProps.channel, channelId = channel && channel.id;
        React.useEffect(() => {
            const name = Object.keys(refs || {}).find(k => isBox(refs[k]));
            if (!name || !channelId) { cinder.report("box"); return undefined; }
            const { store } = drafts(cinder);
            if (!listening && store && typeof store.addChangeListener === "function") { listening = true; store.addChangeListener(tell); }
            const one = { channelId, ref: refs[name] };
            boxes.push(one);
            tell();
            return () => { boxes.splice(boxes.indexOf(one), 1); tell(); };
        }, [channelId]);
        return refs;
    });
    return boxPlaced = true;
}

// A step before a typed message is sent, "commands" or "refuse":
//   wants({ text, params })   must it be asked about this one? At once, true or false.
//   ask({ text, params })     a promise for true: it isn't sent, and the box stays as it is. DONE: it isn't
//                             sent either, and what was in the box is dealt with, so that goes.
export const DONE = "done";
export const beforeSend = (name, wants, ask) => { asks[name] = { wants, ask }; };

// For a feature's module(), as placeBox: hooks the sending.
export function placeSend(cinder, exports, path) {
    if (path !== SEND || sendPlaced) return sendPlaced;
    const original = cinder.value(exports, "chatInputHandleSendText");
    if (typeof original !== "function") return false;
    let busy = false;
    cinder.replace(exports, "chatInputHandleSendText", function (message) {
        const go = () => { sent = written(message); held.delete(message.params.channel.id); return original.call(this, message); };
        let steps = [];
        try { steps = ["commands", "refuse"].filter(n => asks[n] && asks[n].wants(message)); } catch (e) { cinder.report("send-box"); }
        if (!steps.length) return go();
        if (busy) return undefined;   // a second tap on send while the plugins decide
        busy = true;
        const before = read(message.params.chatInputRef);
        (async () => {
            try {
                for (const n of steps) {
                    const answer = await asks[n].ask(message);
                    if (answer === DONE) return emptied(cinder, message, before, () => clear(cinder, message));
                    if (answer === true) return;
                }
            } catch (e) { cinder.report("send-box"); } finally { busy = false; }
            emptied(cinder, message, before, go);
        })().catch(() => cinder.report("send-box"));
        return undefined;
    });
    return sendPlaced = true;
}

// empty() takes a text out of the box that was there some time ago (before), and with it everything else in
// the box and in the channel's draft. What the user has typed since is put back, in the box and as a draft: more
// text after it, another text, or the box of another chat they have gone to.
function emptied(cinder, { params: { chatInputRef, channel } }, before, empty) {
    const { store, type } = drafts(cinder), here = box();
    const moved = !!here && here.ref === chatInputRef && here.channelId !== channel.id;
    const since = text => text === before ? "" : text.startsWith(before) ? text.slice(before.length) : text;
    const now = read(chatInputRef), left = moved && store ? store.getDraft(channel.id, type) || "" : "";
    empty();
    const keep = (id, text) => { if (text) try { saveDraft(cinder, id, text); } catch (e) { cinder.report("put-back"); } };
    if (moved) keep(channel.id, since(left));
    const rest = moved ? now : since(now);
    if (!rest) return;
    keep(moved ? here.channelId : channel.id, rest);
    if (chatInputRef.current) chatInputRef.current.setText(rest);
}

// The message that the box is sending to this channel now. Whoever takes it can put it back.
export function takeSent(channelId) {
    const message = sent;
    sent = undefined;
    return message && message.params.channel.id === channelId ? message : undefined;
}

// Several can come back, in any order. They go into the box in the order they were written, and before what the
// user has typed since. written(message) notes that order, when the message is sent.
let count = 0;
const order = new WeakMap();   // a message or one of its files -> its number
export const written = message => { order.set(message, ++count); return message; };
// channel -> what came back and is still at the start of its box: { block: that text as the box has it,
// parts: [{ at: number, text }], reply: { at, reply } }. Sending the box ends it.
const held = new Map();

// Cuts what came back off the text of a box. What the user wrote on to the end of it stays with its last part.
function cut(was, now) {
    if (was && was.parts.length && now.startsWith(was.block)) {
        const after = now.slice(was.block.length), end = after.indexOf("\n"), more = end < 0 ? after : after.slice(0, end);
        const parts = was.parts.map((p, i) => i === was.parts.length - 1 ? { at: p.at, text: p.text + more } : p);
        return { parts, rest: end < 0 ? "" : after.slice(end + 1) };
    }
    return { parts: [], rest: now };   // changed by the user: theirs, as if just typed
}

// Puts a message that a plugin cancelled back into the box, with its files and its reply, as Discord does
// itself when it can't send one. Nothing the user has started since is lost.
export function putBack(cinder, message, files) {
    const { params, text } = message, { channel } = params, channelId = channel.id, { store, type } = drafts(cinder);
    const at = order.get(message) || ++count, was = held.get(channelId) || { block: "", parts: [] };
    held.set(channelId, was);
    const attempt = f => { try { f(); } catch (e) { cinder.report("put-back"); } };
    attempt(() => {
        const uploads = cinder.value(cinder.find("stores/UploadAttachmentStore.tsx"), "default");
        if (!files.length) return;
        // As Discord's own resetState: true, but not for the files that were added since: those may be on their way.
        for (const f of files) if (typeof f.resetState === "function") f.resetState();
        for (const f of files) order.set(f, at);
        const there = uploads.getUploads(channelId, type) || [], earlier = f => order.get(f) < at;
        cinder.value(cinder.find("actions/UploadAttachmentActionCreators.tsx"), "default")
            .setUploads({ channelId, uploads: [...there.filter(earlier), ...files, ...there.filter(f => !earlier(f))], draftType: type });
    });
    attempt(() => {
        const { pendingReply } = params;
        if (!pendingReply) return;
        // One the user has chosen since stays. Of those that came back, the one written first.
        const now = cinder.value(cinder.find("modules/replies/PendingReplyStore.tsx"), "default").getPendingReply(channelId);
        if (now && !(was.reply && was.reply.id === now.message.id && was.reply.at > at)) return;
        was.reply = { at, id: pendingReply.message.id };
        cinder.value(cinder.find("modules/replies/PendingReplyActionCreators.tsx"), "createPendingReply")(Object.assign({}, pendingReply));
    });
    attempt(() => {
        if (!text) return;
        const open = boxes.find(b => b.channelId === channelId), now = open ? textIn(open) : store.getDraft(channelId, type);
        const { parts, rest } = cut(was, now), typed = !parts.length && rest === text ? "" : rest;   // still there
        was.parts = [...parts.filter(p => p.at < at), { at, text }, ...parts.filter(p => p.at > at)];
        was.block = was.parts.map(p => p.text).join("\n");
        const all = typed ? `${was.block}\n${typed}` : was.block;
        saveDraft(cinder, channelId, all);
        if (!open) return;
        open.ref.current.setText(all);
        // The box may write it differently, a mention for example.
        const got = textIn(open), end = typed ? `\n${typed}` : "";
        if (got.endsWith(end)) was.block = got.slice(0, got.length - end.length);
    });
}

// Takes a message out of the box again that putBack has put there, because it is sent after all. False when it isn't there
// as it was: then the user has changed it, and it is theirs. What else is in the box stays.
export function takeBack(cinder, message, files) {
    const { params, text } = message, channelId = params.channel.id, { store, type } = drafts(cinder);
    const at = order.get(message), was = held.get(channelId), open = boxes.find(b => b.channelId === channelId);
    if (at === undefined || !was) return false;
    try {
        const uploads = files.length ? cinder.value(cinder.find("stores/UploadAttachmentStore.tsx"), "default").getUploads(channelId, type) || [] : [];
        if (!files.every(f => uploads.includes(f))) return false;
        if (text) {
            const { parts, rest } = cut(was, open ? textIn(open) : store.getDraft(channelId, type)), mine = parts.find(p => p.at === at);
            if (!mine || mine.text !== text) return false;
            was.parts = parts.filter(p => p !== mine);
            was.block = was.parts.map(p => p.text).join("\n");
            const all = [was.block, rest].filter(Boolean).join("\n");
            saveDraft(cinder, channelId, all);
            if (open) { if (all) open.ref.current.setText(all); else open.ref.current.clearText(); }
        }
        if (files.length) {
            cinder.value(cinder.find("actions/UploadAttachmentActionCreators.tsx"), "default")
                .setUploads({ channelId, uploads: uploads.filter(f => !files.includes(f)), draftType: type });
        }
        if (was.reply && was.reply.at === at) {
            was.reply = undefined;
            const gone = cinder.value(cinder.find("modules/replies/PendingReplyActionCreators.tsx"), "deletePendingReply");
            if (typeof gone === "function") gone(channelId);
        }
    } catch (e) { cinder.report("take-back"); return false; }
    return true;
}

// Empties the box as Discord does when it sends.
function clear(cinder, { params }) {
    saveDraft(cinder, params.channel.id, "");
    if (params.chatInputRef.current) params.chatInputRef.current.clearText();
}
