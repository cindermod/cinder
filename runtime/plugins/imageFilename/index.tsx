/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ImageFilename (Devs.Ven).
 * Vencord sets the image's tooltip. Phoenix's images have none that a plugin can set, so the names are
 * small lines under the message, one for each image or GIF, as Vencord would name them.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { hideSpoilers, isSpoilerAttachment } from "cinder/markdown";

const ImageExtensionRe = /\.(png|jpg|jpeg|gif|webp|avif)$/i;
const GifHostRegex = /^(.+?\.)?(tenor|giphy|imgur)\.com$/i;
const DiscordCdnRegex = /^(cdn|media)\.discordapp\.(com|net)$/i;

const settings = definePluginSettings({
    showFullUrl: {
        description: "Show image links instead of file names. Tenor, Giphy and Imgur always show links.",
        type: OptionType.BOOLEAN,
        default: false,
    },
});

function getTitle(src: string): string | undefined {
    try {
        const url = new URL(src);
        if (DiscordCdnRegex.test(url.hostname) && url.pathname.split("/").pop()?.startsWith("SPOILER_")) return undefined;
        const isGif = GifHostRegex.test(url.hostname);
        if (!isGif && !ImageExtensionRe.test(url.pathname)) return undefined;

        // The rest of a Discord link is its signature: longer than the link, and it runs out.
        if (isGif || settings.store.showFullUrl)
            return DiscordCdnRegex.test(url.hostname) ? url.origin + url.pathname : src;
        const name = url.pathname.split("/").pop()!;
        try { return decodeURIComponent(name); } catch { return name; }
    } catch {
        return undefined;
    }
}

// The links of a message's images, as Discord shows them: its files, then its embeds.
function imageLinks(message: any): string[] {
    const text = String(message.content ?? "");
    const visible = hideSpoilers(text, " ");
    const hidden = (url?: string) => !!url && text.includes(url) && !visible.includes(url);
    const files = (message.attachments ?? [])
        .filter((a: any) => !isSpoilerAttachment(a) && !hidden(a?.url))
        .map((a: any) => a?.url);
    const embeds = (message.embeds ?? []).flatMap((e: any) => {
        if (hidden(e?.url) || hidden(e?.image?.url) || hidden(e?.thumbnail?.url)) return [];
        if (e?.type === "image" || e?.type === "gifv") return [e.url];
        return [e?.image?.url];
    });
    return [...files, ...embeds].filter(url => typeof url === "string");
}

export default definePlugin({
    name: "ImageFilename",
    authors: [Devs.Ven],
    privacy: [],
    security: [],
    description: "Show image and GIF file names or links below messages.",
    tags: ["Media", "Utility"],
    settings,

    renderMessageAccessory({ message }: any) {
        const forwarded = (message?.message_snapshots ?? []).map((s: any) => s?.message).filter(Boolean);
        const titles = [message, ...forwarded].filter(Boolean).flatMap(imageLinks).map(getTitle).filter(Boolean);
        if (!titles.length) return null;
        return (
            <div style={{ display: "flex", flexDirection: "column" }}>
                {titles.map(title => (
                    <span style={{ color: "var(--text-muted)", fontSize: 12, fontWeight: 400 }}>{title}</span>
                ))}
            </div>
        );
    },
});
