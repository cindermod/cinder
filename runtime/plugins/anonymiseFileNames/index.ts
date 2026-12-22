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

// original name -> anonymised name, so the message names a file the same way its upload slot did
const renamed = new Map<string, string>();

function anonymise(originalFileName: string) {
    if (typeof originalFileName !== "string") return originalFileName;
    // Named in its upload slot already: the message names it the same way, also when the setting
    // was switched off in between (the uploaded file already went out under that name).
    if (renamed.has(originalFileName)) return renamed.get(originalFileName)!;
    if (!settings.store.anonymiseByDefault) return originalFileName;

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

    renamed.set(originalFileName, newFilename);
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
    protects: "file names",

    httpRequest: {
        "POST /channels/:id/attachments"(body) {
            if (!Array.isArray(body?.files)) return;
            return { ...body, files: body.files.map(f => ({ ...f, filename: anonymise(f.filename) })) };
        },
        "POST /channels/:id/messages"(body) {
            if (!Array.isArray(body?.attachments) || !body.attachments.length) return;
            const attachments = body.attachments.map(a => a?.filename ? { ...a, filename: anonymise(a.filename) } : a);
            renamed.clear();
            return { ...body, attachments };
        },
    },
});
