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

const enum Methods {
    Random,
    Consistent,
    Timestamp,
}

const tarExtMatcher = /\.tar\.\w+$/;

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
        default: "image"
    },
}, {
    randomisedLength: {
        disabled() { return this.store.method !== Methods.Random; },
    },
    consistent: {
        disabled() { return this.store.method !== Methods.Consistent; },
    }
});

// Each file of an upload slot request, by the name it was asked for, until Discord answers with the
// name to send it by (upload_filename, unique per upload): from then on that is what ties a message's
// attachment (uploaded_filename) to its own upload, so both name the file the same way, also when
// two waiting uploads are both called image.png, and also when the setting was switched off in
// between (the uploaded file already went out under that name).
type Slot = { channel: string; id: string; original: string; name: string; };
const asked: Slot[] = [];                       // Discord's answer not seen yet
const byUpload = new Map<string, string>();     // upload_filename -> the name its slot asked for
const channelOf = (path: string) => String(path ?? "").split("/")[2] ?? "";
const lastPart = (u: unknown) => typeof u === "string" ? u.slice(u.lastIndexOf("/") + 1) : "";
const keep = <T,>(list: T[], max: number) => { if (list.length > max) list.splice(0, list.length - max); };
const take = (i: number) => asked.splice(i, 1)[0];

// The name this slot asks for: a new anonymised one, or the original with the setting off.
function nameFor(originalFileName: string) {
    if (typeof originalFileName !== "string" || !settings.store.anonymiseByDefault) return originalFileName;
    return anonymise(originalFileName);
}

// The name a message's attachment goes by: its own upload slot's.
function sentName(channel: string, a: any) {
    const up = a.uploaded_filename;
    if (typeof up === "string" && byUpload.has(up)) {
        const name = byUpload.get(up)!;
        byUpload.delete(up);
        return name;
    }
    // Discord's answer to the slot wasn't seen (a host without response hooks): its upload_filename
    // ends with the name the slot asked for; else the oldest slot of that file in this channel.
    let i = typeof up === "string" ? asked.findIndex(s => s.channel === channel && s.name === lastPart(up)) : -1;
    if (i === -1) i = asked.findIndex(s => s.channel === channel && s.original === a.filename);
    if (i !== -1) return take(i).name;
    return nameFor(a.filename);   // no upload slot of ours
}

function anonymise(originalFileName: string) {
    const tarMatch = tarExtMatcher.exec(originalFileName);
    const extIdx = tarMatch?.index ?? originalFileName.lastIndexOf(".");
    const ext = extIdx !== -1 ? originalFileName.slice(extIdx) : "";

    const newFilename = (() => {
        switch (settings.store.method) {
            case Methods.Random:
                const chars = "0123456789bdfhjkmnpqrstvwxz";
                return Array.from(
                    { length: settings.store.randomisedLength },
                    () => chars[Math.floor(Math.random() * chars.length)]
                ).join("") + ext;
            case Methods.Consistent:
                return settings.store.consistent + ext;
            case Methods.Timestamp:
                return Date.now() + ext;
        }
    })() ?? originalFileName;

    return newFilename;
}

export default definePlugin({
    name: "AnonymiseFileNames",
    authors: [Devs.fawn],
    description: "Anonymise uploaded file names",
    tags: ["Privacy", "Utility"],
    settings,
    // Runs before slow plugins (Translate), and a message is never sent without it where the host
    // can stop it (js/cinder.js "answers that come later").
    protects: "file names",

    httpRequest: {
        "POST /channels/:id/attachments"(body, { path }) {
            if (!Array.isArray(body?.files)) return;
            const channel = channelOf(path);
            const files = body.files.map((f, i) => {
                if (typeof f?.filename !== "string") return f;
                const name = nameFor(f.filename);
                asked.push({ channel, id: String(f.id ?? i), original: f.filename, name });
                return { ...f, filename: name };
            });
            keep(asked, 200);
            return { ...body, files };
        },
        "POST /channels/:id/messages"(body, { path }) {
            if (!Array.isArray(body?.attachments) || !body.attachments.length) return;
            const channel = channelOf(path);
            const attachments = body.attachments.map(a => a?.filename ? { ...a, filename: sentName(channel, a) } : a);
            return { ...body, attachments };
        },
    },
    httpResponse: {
        // Discord's answer to a slot request: each file's upload_filename, by the id it was asked with.
        "POST /channels/:id/attachments"(body, { path }) {
            if (!Array.isArray(body?.attachments)) return;
            const channel = channelOf(path);
            body.attachments.forEach((a, i) => {
                const up = a?.upload_filename;
                if (typeof up !== "string") return;
                const id = String(a.id ?? i);
                // (two requests waiting with the same id: the one whose name the answer carries)
                let j = asked.findIndex(s => s.channel === channel && s.id === id && s.name === lastPart(up));
                if (j === -1) j = asked.findIndex(s => s.channel === channel && s.id === id);
                if (j === -1) return;
                byUpload.set(up, take(j).name);
                if (byUpload.size > 200) byUpload.delete(byUpload.keys().next().value!);
            });
        },
    },
});
