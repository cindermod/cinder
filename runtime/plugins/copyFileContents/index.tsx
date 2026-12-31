/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's CopyFileContents (Devs.Obsidian, Devs.Nuckyz).
 *
 * Phoenix has no button slot on text file previews, so messages with text attachments get a
 * "Copy File Contents" item in their menu (one per file, named, when there are several). The
 * file is downloaded from Discord's CDN and its text copied. Vencord copies what the preview has
 * loaded and refuses files the preview cut off ("File too large to copy"); Cinder downloads the
 * whole file and refuses files over 10 MiB the same way.
 */

import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/clipboard";
import definePlugin from "@utils/types";
import { accountCertain, currentLogin } from "cinder/stores";
import { Menu, showToast, Toasts } from "@webpack/common";

const MAX_BYTES = 10 * 1024 * 1024;

// Files Discord previews as text: text/* and common code/config formats.
const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-javascript|ecmascript|x-sh|x-shellscript|x-yaml|yaml|toml|x-toml|sql|x-httpd-php|x-python|x-ruby|x-perl|x-lua|x-tex|x-subrip|ld\+json|graphql|x-ndjson))/i;
const TEXT_EXTENSIONS = new Set(("txt md markdown log json jsonc json5 ndjson js mjs cjs jsx ts tsx py pyw rb php pl lua c h cc cpp cxx hpp hxx cs java kt kts scala go rs swift m mm dart r jl hs ml ex exs erl clj sh bash zsh fish ps1 psm1 bat cmd " +
    "html htm xhtml css scss sass less xml svg yml yaml toml ini cfg conf env properties gradle cmake mk makefile dockerfile sql graphql gql csv tsv diff patch srt vtt ass tex bib rst adoc org nfo vue svelte astro asm s v sv vhd").split(" "));

function isText(a: any) {
    if (!a?.url) return false;
    if (a.content_type && TEXT_TYPES.test(a.content_type)) return true;
    const name = String(a.filename ?? "").toLowerCase();
    const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    return TEXT_EXTENSIONS.has(ext);
}

let run = 0, selection = 0;
async function copyFile(a: any, active: () => boolean) {
    if (!active()) return;
    const chosen = ++selection;
    const current = () => chosen === selection && active();
    if (a.size > MAX_BYTES) return showToast("File too large to copy", Toasts.Type.FAILURE);
    try {
        const res = await fetch(a.url);
        if (!current()) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (current()) copyWithToast(text);
    } catch (e) {
        if (!current()) return;
        console.error("[CopyFileContents] download failed", e);
        showNotification({ title: "CopyFileContents", body: `Could not download ${a.filename}` });
    }
}

export default definePlugin({
    name: "CopyFileContents",
    description: "Copy the contents of a text attachment from the message menu.",
    tags: ["Utility"],
    authors: [Devs.Obsidian, Devs.Nuckyz],
    privacy: [],
    security: [],

    stop() { run++; },
    contextMenus: {
        message(children, { message }) {
            if (!accountCertain()) return;
            const login = currentLogin(), started = run;
            const active = () => started === run && login === currentLogin() && accountCertain();
            const files = [
                ...(message?.attachments ?? []),
                ...(message?.message_snapshots ?? []).flatMap((s: any) => s?.message?.attachments ?? []),
            ].filter(isText);
            if (!files.length) return;

            const items = files.map((a, i) => {
                const tooLarge = a.size > MAX_BYTES;
                return (
                    <Menu.MenuItem
                        id={`vc-cfc-copy-${i}`}
                        label={files.length > 1
                            ? (tooLarge ? `${a.filename} (too large to copy)` : a.filename)
                            : (tooLarge ? "File too large to copy" : "Copy File Contents")}
                        icon={tooLarge ? "Deny" : "Copy"}
                        freshMessageAction
                        action={() => copyFile(a, active)}
                    />
                );
            });
            children.push(files.length > 1
                ? <Menu.MenuItem id="vc-cfc" label="Copy File Contents">{items}</Menu.MenuItem>
                : items[0]);
        },
    },
});
