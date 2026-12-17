/*
 * Cinder port of Vencord's FakeNitro (Devs.Arjix, Devs.D3SOX, Devs.Ven, Devs.fawn, Devs.captain,
 * Devs.Nuckyz, Devs.AutumnVN, Devs.sadan).
 *
 * Vencord patches Discord's client checks. On Phoenix:
 * - READY reports your account as Nitro to Phoenix (not to Discord), so its emoji and sticker
 *   pickers let you choose anything;
 * - on the way out (send and edit), emojis and stickers your real account cannot use become
 *   links to the image, as in Vencord;
 * - on the way in, messages that are only such links are shown as the real emoji or sticker.
 * Stream quality: Phoenix picks the quality from the same Nitro flag; whether Discord's media
 * servers accept it is up to them. Animated (APNG/Lottie) stickers are left alone.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore } from "@webpack/common";

const mediaSizes = [16, 32, 48, 56, 64, 96, 128, 160, 256, 512, 1024];
const DEFAULT_EMOJI_SIZE = 48;
const DEFAULT_STICKER_SIZE = 160;

const settings = definePluginSettings({
    enableEmojiBypass: {
        description: "Allows sending fake emojis (also bypasses missing permission to use custom emojis)",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    emojiSize: {
        description: "Size of the emojis when sending",
        type: OptionType.SELECT,
        default: DEFAULT_EMOJI_SIZE,
        options: mediaSizes.map(size => ({ label: `${size}px`, value: size }))
    },
    transformEmojis: {
        description: "Whether to transform fake emojis into real ones",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    enableStickerBypass: {
        description: "Allows sending fake stickers (also bypasses missing permission to use stickers)",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    stickerSize: {
        description: "Size of the stickers when sending",
        type: OptionType.SELECT,
        default: DEFAULT_STICKER_SIZE,
        options: mediaSizes.map(size => ({ label: `${size}px`, value: size }))
    },
    transformStickers: {
        description: "Whether to transform fake stickers into real ones",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    transformCompoundSentence: {
        description: "Whether to transform fake stickers and emojis in compound sentences (sentences with more content than just the fake emoji or sticker link)",
        type: OptionType.BOOLEAN,
        default: false
    },
    enableStreamQualityBypass: {
        description: "Allow streaming in nitro quality",
        type: OptionType.BOOLEAN,
        default: true,
        restartNeeded: true
    },
    useHyperLinks: {
        description: "Whether to use hyperlinks when sending fake emojis and stickers",
        type: OptionType.BOOLEAN,
        default: true
    },
    hyperLinkText: {
        description: "What text the hyperlink should use. {{NAME}} will be replaced with the emoji/sticker name.",
        type: OptionType.STRING,
        default: "{{NAME}}"
    },
    disableEmbedPermissionCheck: {
        description: "Whether to disable the embed permission check when sending fake emojis and stickers (Cinder does not check embed permission yet)",
        type: OptionType.BOOLEAN,
        default: false
    }
});

const fakeNitroEmojiRegex = /\/emojis\/(\d+?)\.(png|webp|gif)/;
const fakeNitroStickerRegex = /\/stickers\/(\d+?)\./;
const hyperLinkRegex = /\[.+?\]\((https?:\/\/.+?)\)/;

// Your real Nitro tier (READY says what Discord thinks; Phoenix is told 2).
let realPremiumType = 0;
const emojis = new Map<string, { id: string; name: string; animated: boolean; guildId: string; available?: boolean; }>();
const stickers = new Map<string, { id: string; name: string; format_type: number; guild_id?: string; available?: boolean; }>();

function indexGuild(g: any) {
    const id = g?.id;
    for (const e of g?.emojis ?? []) emojis.set(e.id, { id: e.id, name: e.name, animated: !!e.animated, guildId: id, available: e.available });
    for (const s of g?.stickers ?? []) stickers.set(s.id, { ...s, guild_id: s.guild_id ?? id });
}

const wordBoundary = (s: string, i: number) => (!s[i] || /\s/.test(s[i])) ? "" : " ";

function linkFor(url: string, name: string) {
    const s = settings.store;
    return s.useHyperLinks ? `[${s.hyperLinkText.replaceAll("{{NAME}}", name)}](${url})` : url;
}

function emojiUrl(id: string, animated: boolean, name: string) {
    const size = settings.store.emojiSize ?? DEFAULT_EMOJI_SIZE;
    return `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "webp"}?size=${size}&name=${encodeURIComponent(name)}&lossless=true`;
}

function canUseEmote(id: string, animated: boolean, channelId: string) {
    const e = emojis.get(id);
    if (e?.available === false) return false;
    const guildId = ChannelStore.getChannel(channelId)?.guild_id;
    if (realPremiumType > 0) return true;
    return !animated && e != null && e.guildId === guildId;
}

function bypassEmojis(content: string, channelId: string) {
    if (!settings.store.enableEmojiBypass || typeof content !== "string") return content;
    return content.replace(/(?<!\\)<(a?):(\w+):(\d+)>/g, (str, a, name, id, offset, orig) => {
        const animated = a === "a";
        if (canUseEmote(id, animated, channelId)) return str;
        return wordBoundary(orig, offset - 1) + linkFor(emojiUrl(id, animated, name), name) + wordBoundary(orig, offset + str.length);
    });
}

function rewriteOutgoing(body: any, channelId: string) {
    if (!body || typeof body !== "object") return;
    const before = body.content;
    body.content = bypassEmojis(body.content ?? "", channelId);
    let changed = body.content !== before;

    if (settings.store.enableStickerBypass && Array.isArray(body.sticker_ids) && body.sticker_ids.length) {
        const guildId = ChannelStore.getChannel(channelId)?.guild_id;
        const keep: string[] = [];
        for (const id of body.sticker_ids) {
            const st = stickers.get(id);
            // Standard (Discord's own) stickers, usable ones and animated formats stay as stickers.
            const usable = !st || st.available !== false && (realPremiumType > 0 || st.guild_id === guildId);
            if (usable || st.format_type === 2 /* APNG */ || st.format_type === 3 /* LOTTIE */) { keep.push(id); continue; }
            const ext = st.format_type === 4 ? "gif" : "png";
            const url = `https://media.discordapp.net/stickers/${id}.${ext}?size=${settings.store.stickerSize ?? DEFAULT_STICKER_SIZE}&name=${encodeURIComponent(st.name)}&lossless=true`;
            body.content += wordBoundary(body.content, body.content.length - 1) + linkFor(url, st.name);
            changed = true;
        }
        body.sticker_ids = keep;
    }
    return changed ? body : undefined;
}

// Incoming: a message that is only fake emoji/sticker links shows as the real thing.
function transformIncoming(m: any) {
    const s = settings.store;
    if (!m || typeof m.content !== "string" || !m.content.includes("http")) return false;
    const items = m.content.split(/\s+/).filter(Boolean);
    let changed = false;
    const urls = new Set<string>();
    const out = items.map((item: string) => {
        const url = item.match(hyperLinkRegex)?.[1] ?? (item.startsWith("http") ? item : null);
        if (!url) return item;
        let u: URL;
        try { u = new URL(url); } catch { return item; }
        const name = u.searchParams.get("name") ?? "FakeNitroEmoji";
        const em = s.transformEmojis && u.pathname.match(fakeNitroEmojiRegex);
        if (em) { urls.add(url); changed = true; return `<${em[2] === "gif" ? "a" : ""}:${name.replace(/\W/g, "_")}:${em[1]}>`; }
        return item;
    });
    if (!changed) return false;
    const onlyLinks = items.length === urls.size;
    if (!onlyLinks && !s.transformCompoundSentence) return false;
    m.content = out.join(" ");
    if (Array.isArray(m.embeds)) m.embeds = m.embeds.filter((e: any) => !urls.has(e.url));
    return true;
}

export default definePlugin({
    name: "FakeNitro",
    authors: [Devs.Arjix, Devs.D3SOX, Devs.Ven, Devs.fawn, Devs.captain, Devs.Nuckyz, Devs.AutumnVN, Devs.sadan],
    description: "Allows you to send fake emojis/stickers, use nitro themes, and stream in nitro quality",
    tags: ["Emotes", "Appearance", "Customisation", "Chat"],
    settings,

    gateway: {
        READY(d: any) {
            realPremiumType = d?.user?.premium_type ?? 0;
            for (const g of d?.guilds ?? []) indexGuild(g);
            if (d?.user && realPremiumType !== 2) d.user.premium_type = 2;
            return d;
        },
        USER_UPDATE(d: any) {
            if (d?.id !== undefined && d.premium_type !== undefined) {
                realPremiumType = d.premium_type ?? 0;
                if (realPremiumType !== 2) { d.premium_type = 2; return d; }
            }
        },
        GUILD_CREATE(d: any) { indexGuild(d); },
        INITIAL_GUILD(d: any) { indexGuild(d); },
        GUILD_EMOJIS_UPDATE(d: any) {
            for (const [id, e] of emojis) if (e.guildId === d.guild_id) emojis.delete(id);
            indexGuild({ id: d.guild_id, emojis: d.emojis });
        },
        GUILD_STICKERS_UPDATE(d: any) {
            for (const [id, st] of stickers) if (st.guild_id === d.guild_id) stickers.delete(id);
            indexGuild({ id: d.guild_id, stickers: d.stickers });
        },
        MESSAGE_CREATE(d: any) { if (transformIncoming(d)) return d; },
        MESSAGE_UPDATE(d: any) { if (transformIncoming(d)) return d; },
    },

    httpRequest: {
        "POST /channels/:id/messages"(body, { path }) { return rewriteOutgoing(body, path.split("/")[2]); },
        "PATCH /channels/:id/messages/:id"(body, { path }) { return rewriteOutgoing(body, path.split("/")[2]); },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body) {
            if (!Array.isArray(body)) return;
            let any = false;
            for (const m of body) any = transformIncoming(m) || any;
            return any ? body : undefined;
        },
    },
});
