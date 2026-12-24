/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's AnonymiseFileNames (Devs.fawn).
 * Vencord renames the upload objects; Cinder renames the files in the requests that upload them:
 * the upload-slot request (POST /channels/:id/attachments) and the message that sends them.
 * There is no per-file toggle button in Phoenix's upload preview, so anonymiseByDefault decides.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { endingOf } from "cinder/fileTypes";

const enum Methods {
    Random,
    Consistent,
    Timestamp,
}

const settings = definePluginSettings({
    anonymiseByDefault: {
        description: "Whether to anonymise file names by default",
        type: OptionType.BOOLEAN,
        default: true,
    },
    method: {
        description: "Anonymising method",
        type: OptionType.SELECT,
        options: [
            { label: "Random Characters", value: Methods.Random, default: true },
            { label: "Consistent", value: Methods.Consistent },
            { label: "Timestamp", value: Methods.Timestamp },
        ],
    },
    randomisedLength: {
        description: "Random characters length",
        type: OptionType.NUMBER,
        default: 7,
        min: 1
    },
    consistent: {
        description: "Consistent filename",
        type: OptionType.STRING,
        default: "image",
        ifUnreadable: null,   // a random name
    },
}, {
    randomisedLength: {
        disabled() { return this.store.method !== Methods.Random; },
    },
    consistent: {
        disabled() { return this.store.method !== Methods.Consistent; },
    }
});

// Each file of an upload slot request: its channel, its id in the request, its original name and the
// name it was asked for; upload: the name Discord answered to send it by (upload_filename, one per
// upload), once seen. A message's attachment takes the name of its own upload slot, so both name the
// file the same way, also when two uploads are both called image.png, and also when the setting was
// switched off in between (the file already went out under that name):
// - by upload_filename (desktop: the message's uploaded_filename), Discord's answer seen or not
//   (it ends with the name the slot asked for);
// - else (a phone host sends no uploaded_filename) by channel, id and original name: the newest
//   such slot, since a retried upload asks again and the older one was abandoned.
// A slot stays after its message (marked sent); one not sent yet is chosen first, but never a slot
// that kept the original name (made with the setting off) when a newer one of the same file has a
// made-up name: that older upload was abandoned for the newer one.
// A message tried again (the same nonce) names each file as its first try did, once that was a
// made-up name, whatever happened to the uploads since (retried). A new nonce is a new message.
// A spoiler is marked by this prefix of the file name, in the upload and in the message (Discord's
// own spelling): a made-up name keeps it, and the message's own name decides (marked or unmarked
// after the upload began).
const SPOILER = "SPOILER_";
const spoilerOf = (n: string) => n.startsWith(SPOILER) ? SPOILER : "";
const unmarked = (n: string) => n.startsWith(SPOILER) ? n.slice(SPOILER.length) : n;
// An answer that names none of the uploads still waiting for one (an upload name with no ending),
// while several of that id wait, could be any of theirs: it is kept with each (maybe). A message
// with that upload name looks among those of its own file (the same id and original name, the
// spoiler mark aside) and takes a made-up name there if there is one (the protected one wins: a
// plain name never goes to a message whose upload was made-up); with none, its name stays as it is.
// A file's name is only ever replaced by a made-up name of its own: a slot of another file is
// never taken, however the answers were matched.
type Slot = { channel: string; id: string; original: string; name: string; upload?: string; sent?: boolean; maybe?: string[]; };
const slots: Slot[] = [];
const channelOf = (path: string) => String(path ?? "").split("/")[2] ?? "";
const lastPart = (u: unknown) => typeof u === "string" ? u.slice(u.lastIndexOf("/") + 1) : "";

// Off only when it is switched off: a value that is neither (settings.json can hold anything) counts as on.
const on = () => settings.store.anonymiseByDefault !== false;

// The name this slot asks for: a new anonymised one, or the original with the setting off.
function nameFor(originalFileName: string) {
    if (typeof originalFileName !== "string" || !on()) return originalFileName;
    return anonymise(originalFileName);
}

// The newest slot that fits, one not sent yet first; after a slot with a made-up name, none older
// that kept the original one.
function newest(fits: (s: Slot) => boolean) {
    let pick: Slot | undefined, madeUp = false;
    for (let i = slots.length - 1; i >= 0; i--) {
        const s = slots[i];
        if (!fits(s)) continue;
        const plain = s.name === s.original;
        if (plain && madeUp) continue;
        madeUp ||= !plain;
        if (!s.sent) return s;
        pick ??= s;
    }
    return pick;
}

// "<channel>/<nonce>/<attachment id>/<file name>" -> the made-up name its message's first try used.
const tried = new Map<string, string>();

// The name a message's attachment goes by: its first try's (the same message again), else its own
// upload slot's.
function sentName(channel: string, a: any, nonce: unknown) {
    const name = sentNameAsSlot(channel, a, nonce);
    return name === a.filename ? name : spoilerOf(a.filename) + unmarked(name);
}
const renamed = (channel: string, list: any[], nonce: unknown) =>
    list.map(a => a?.filename ? { ...a, filename: sentName(channel, a, nonce) } : a);
function sentNameAsSlot(channel: string, a: any, nonce: unknown) {
    const key = nonce !== undefined && nonce !== null && nonce !== "" ? `${channel}/${nonce}/${a.id}/${a.filename}` : "";
    if (key && tried.has(key)) return tried.get(key)!;
    const name = slotName(channel, a);
    if (key && name !== a.filename) {
        tried.set(key, name);
        if (tried.size > 500) tried.delete(tried.keys().next().value!);
    }
    return name;
}
function slotName(channel: string, a: any) {
    const up = a.uploaded_filename;
    const here = (s: Slot) => s.channel === channel && unmarked(s.original) === unmarked(a.filename);   // this file's
    let slot = typeof up === "string" && up
        ? newest(s => here(s) && s.upload === up) ?? newest(s => here(s) && !s.upload && s.name === lastPart(up))
        : undefined;
    if (!slot && typeof up === "string" && up) {
        const e = either(here, a, up);
        if (e === null) return a.filename;   // only plain ones of its own it could be
        slot = e;
    }
    if (!slot && a.id !== undefined) slot = newest(s => here(s) && s.id === String(a.id));
    if (!slot) return nameFor(a.filename);   // no upload slot of ours
    slot.sent = true;
    return slot.name;
}

// The slot of this file (here) for an upload name one answer could have meant for several (see
// Slot): a made-up one (one not sent yet before one sent, then the newest); null when it could be
// only plain ones; undefined when it is none of this file's.
function either(here: (s: Slot) => boolean, a: any, up: string) {
    const all = slots.filter(s => here(s) && (a.id === undefined || s.id === String(a.id)) && !s.upload && s.maybe?.includes(up));
    if (!all.length) return undefined;
    const madeUp = all.filter(s => s.name !== s.original);
    if (!madeUp.length) return null;
    return madeUp.filter(s => !s.sent).pop() ?? madeUp.pop();
}

function anonymise(fileName: string) {
    const spoiler = spoilerOf(fileName), originalFileName = unmarked(fileName);
    const ext = endingOf(originalFileName);   // only what says which kind of file it is

    // Never the original: a method that isn't known, or a consistent name that is no text or empty, is Random.
    const { method, consistent } = settings.store;
    if (method === Methods.Timestamp) return spoiler + Date.now() + ext;
    if (method === Methods.Consistent && typeof consistent === "string" && consistent) return spoiler + consistent + ext;
    const chars = "0123456789bdfhjkmnpqrstvwxz";
    const length = Math.floor(Number(settings.store.randomisedLength));
    return spoiler + Array.from(
        { length: length >= 1 ? Math.min(length, 200) : 7 },
        () => chars[Math.floor(Math.random() * chars.length)]
    ).join("") + ext;
}

export default definePlugin({
    name: "AnonymiseFileNames",
    authors: [Devs.fawn],
    privacy: [],
    security: [],
    description: "Anonymise uploaded file names",
    tags: ["Privacy", "Utility"],
    settings,
    // Runs before slow plugins (Translate), and a message is never sent without it where the host
    // can stop it (js/cinder.js "answers that come later").
    protects: "file names",
    // What it has to protect in a body (js/cinder.js light()): a request without a file name it
    // would change is never held back for it, failing or cut off (a message without files, an
    // upload with the setting off).
    httpGuards: {
        "POST /channels/:id/attachments": body => on() && Array.isArray(body?.files) && body.files.some(f => typeof f?.filename === "string"),
        "POST /channels/:id/messages": body => Array.isArray(body?.attachments) && body.attachments.some(a => a?.filename),
        "POST /channels/:id/threads": body => Array.isArray(body?.message?.attachments) && body.message.attachments.some(a => a?.filename),
        "POST /interactions": body => Array.isArray(body?.data?.attachments) && body.data.attachments.some(a => a?.filename),
    },

    httpRequest: {
        "POST /channels/:id/attachments"(body, { path }) {
            if (!Array.isArray(body?.files)) return;
            const channel = channelOf(path);
            const files = body.files.map((f, i) => {
                if (typeof f?.filename !== "string") return f;
                const name = nameFor(f.filename);
                slots.push({ channel, id: String(f.id ?? i), original: f.filename, name });
                return { ...f, filename: name };
            });
            if (slots.length > 200) slots.splice(0, slots.length - 200);
            return { ...body, files };
        },
        "POST /channels/:id/messages"(body, { path }) {
            if (!Array.isArray(body?.attachments) || !body.attachments.length) return;
            const channel = channelOf(path);
            return { ...body, attachments: renamed(channel, body.attachments, body.nonce) };
        },
        // A forum post: its first message comes with it (the files were uploaded to the forum).
        "POST /channels/:id/threads"(body, { path }) {
            const m = body?.message;
            if (!m || typeof m !== "object" || !Array.isArray(m.attachments) || !m.attachments.length) return;
            return { ...body, message: { ...m, attachments: renamed(channelOf(path), m.attachments, m.nonce ?? body.nonce) } };
        },
        // A slash command's file options (uploaded to the channel it is used in, first).
        "POST /interactions"(body) {
            const d = body?.data;
            if (!d || typeof d !== "object" || !Array.isArray(d.attachments) || !d.attachments.length) return;
            return { ...body, data: { ...d, attachments: renamed(String(body.channel_id ?? ""), d.attachments, body.nonce) } };
        },
    },
    httpResponse: {
        // Discord's answer to a slot request: each file's upload_filename, by the id it was asked
        // with: for the newest slot of that id still without one whose name it ends with, else the
        // only slot of that id still without one; with several, it is kept with each (see Slot).
        "POST /channels/:id/attachments"(body, { path }) {
            if (!Array.isArray(body?.attachments)) return;
            const channel = channelOf(path);
            body.attachments.forEach((a, i) => {
                const up = a?.upload_filename;
                if (typeof up !== "string" || !up) return;
                const id = String(a.id ?? i);
                const open = (s: Slot) => s.channel === channel && s.id === id && !s.upload;
                const slot = newest(s => open(s) && s.name === lastPart(up));
                if (slot) { slot.upload = up; return; }
                const waiting = slots.filter(open);
                if (waiting.length === 1) waiting[0].upload = up;
                else for (const s of waiting) (s.maybe ??= []).push(up);
            });
        },
    },
});
