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

// What stays of a name is its ending, and only what looks like one: "Contract v1.2 Anna Svensson" has none, and
// what comes after its last dot says who it is about.
const extMatcher = /(\.tar)?\.[a-z0-9]{1,5}$/i;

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

// "<channel>/<original name>" -> anonymised name, so the message names a file the same way its own
// upload slot did. Per channel and per file: uploads waiting in other channels keep theirs.
const renamed = new Map<string, string>();
// The names made here. A phone changes the message first and uploads afterwards, with the new name: that one stays.
// Without the ending, which can be another one after a conversion.
const made = new Set<string>();
const plain = (name: string) => name.replace(extMatcher, "");
const channelOf = (path: string) => String(path ?? "").split("/")[2] ?? "";

// Discord hides a picture until it is tapped when its name starts with this. The mark stays, whatever the name becomes.
const SPOILER = "SPOILER_";

function anonymise(channelId: string, fileName: string): string {
    if (typeof fileName !== "string") return fileName;
    const spoiler = fileName.startsWith(SPOILER) ? SPOILER : "";
    return spoiler + nameFor(channelId, fileName.slice(spoiler.length));
}
function nameFor(channelId: string, originalFileName: string) {
    if (made.has(plain(originalFileName))) return originalFileName;
    const key = `${channelId}/${originalFileName}`;
    // Named in its upload slot already: the message names it the same way, also when the setting
    // was switched off in between (the uploaded file already went out under that name).
    if (renamed.has(key)) return renamed.get(key)!;
    if (!settings.store.anonymiseByDefault) return originalFileName;

    const found = extMatcher.exec(originalFileName);
    const ext = found?.index ? found[0] : "";   // ".name" is all name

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

    if (newFilename !== originalFileName) made.add(plain(newFilename));
    if (made.size > 200) made.delete(made.values().next().value!);
    renamed.set(key, newFilename);
    if (renamed.size > 200) renamed.delete(renamed.keys().next().value);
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
    protects: ["file names"],

    httpRequest: {
        "POST /channels/:id/attachments"(body, { path }) {
            if (!Array.isArray(body?.files)) return;
            const ch = channelOf(path);
            return { ...body, files: body.files.map(f => ({ ...f, filename: anonymise(ch, f.filename) })) };
        },
        "POST /channels/:id/messages"(body, { path }) {
            if (!Array.isArray(body?.attachments) || !body.attachments.length) return;
            const ch = channelOf(path);
            const attachments = body.attachments.map(a => a?.filename ? { ...a, filename: anonymise(ch, a.filename) } : a);
            // this message's files are sent: only their names go, other uploads keep theirs
            for (const a of body.attachments) if (a?.filename) renamed.delete(`${ch}/${a.filename}`);
            return { ...body, attachments };
        },
    },
});
