/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's FakeNitro (Devs.Arjix, Devs.D3SOX, Devs.Ven, Devs.fawn, Devs.captain,
 * Devs.Nuckyz, Devs.AutumnVN, Devs.sadan).
 *
 * Vencord patches Discord's client checks. On Phoenix:
 * - READY reports your account as Nitro to Phoenix (not to Discord), with the perks its picker asks for,
 *   so other servers' emojis and stickers can be chosen there;
 * - on the way out (send and edit), emojis and stickers your real account cannot use here become
 *   links to the image, with Vencord's checks (Nitro tier, external emoji/sticker permissions,
 *   subscription and Twitch emojis) and Vencord's links;
 * - on the way in, fake emoji and sticker links are shown as the real emoji or sticker, with
 *   Vencord's rules (one link, or any with transformCompoundSentence) on the message as it arrives.
 * Stream quality: Phoenix picks the quality from the same Nitro flag, so Vencord's own switch for it
 * (enableStreamQualityBypass) isn't here; whether Discord's media
 * servers accept it is up to them. Not yet: animated (APNG) stickers, which Vencord sends as a GIF
 * upload, are left as stickers. The "can't embed links here" question comes for the emojis of a message
 * typed in the message box, where Cinder can keep it there. An edit, a sticker and a message that
 * doesn't go through Enter go out without a question.
 */

import { onlyChanged } from "@api/Gateway";
import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { closeModal, hasModalOpen } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, EmojiStore, GuildMemberStore, GuildStore, PermissionsBits, PermissionStore, showToast, UserStore } from "@webpack/common";
import { hostHas } from "cinder/host";
import { accountGeneration, StickersStore } from "cinder/stores";

import { openCannotEmbedModal } from "./CannotEmbedModal";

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
        description: "Whether to disable the embed permission check when sending fake emojis and stickers (Cinder checks it for emojis, where it can keep a message in the message box)",
        type: OptionType.BOOLEAN,
        default: false
    }
});

const fakeNitroEmojiRegex = /\/emojis\/(\d+?)\.(png|webp|gif)/;
const fakeNitroStickerRegex = /\/stickers\/(\d+?)\./;
const fakeNitroGifStickerRegex = /\/attachments\/\d+?\/\d+?\/(\d+?)\.gif/;
// Cinder: each looks at a text once, from its first [ to the end. The text of a link can have [ and ] in it.
const hyperLinkRegex = /^[^[\n]*\[.+?\]\((https?:\/\/[^\s[\])]+)\)/;
const hyperLinkOnlyRegex = /^\[.+?\]\((https?:\/\/[^\s[\])]+)\)$/;

type Sticker = { id: string; name: string; format_type: number; guild_id?: string; available?: boolean; };

// Your real Nitro tier (READY says what Discord thinks; Phoenix is told 2).
let realPremiumType = 0;
// Cinder's stores get an event as this plugin changed it. They get the real tier back, so that start()
// can read it there when the plugin is switched on long after READY.
function keepRealTier() {
    const me: any = UserStore.getCurrentUser();
    if (me) me.premium_type = realPremiumType;
}
// The expression picker goes by the account's perks, not by its tier: bytes, the lowest bit first. Only what this
// plugin sends as a link is added: 2 is animated emojis, 4 emojis and 8 stickers of other servers. Upload size,
// streams and everything else stay as Discord sent them.
const PICKER_PERKS = 2 | 4 | 8;
function openPicker(user: any) {
    const bits = user.perks?.active_perks_bitmask;
    if (!Array.isArray(bits) || (bits[0] & PICKER_PERKS) === PICKER_PERKS) return false;
    bits[0] = (bits[0] ?? 0) | PICKER_PERKS;
    return true;
}
const getSticker = (id: string): Sticker | undefined => StickersStore.getStickerById(id);

const parseUrl = (url: string) => { try { return new URL(url); } catch { return null; } };
const getWordBoundary = (s: string, i: number) => (!s[i] || /\s/.test(s[i])) ? "" : " ";

function hasPermission(channelId: string, permission: bigint) {
    const channel = ChannelStore.getChannel(channelId);
    if (!channel || channel.isPrivate()) return true;
    return PermissionStore.can(permission, channel);
}

function linkFor(url: URL, name: string) {
    const s = settings.store;
    return s.useHyperLinks ? `[${s.hyperLinkText.replaceAll("{{NAME}}", name)}](${url})` : String(url);
}

// Discord's (an emoji locked to a server subscription role you could buy but don't have is
// unusable, unless you are an admin of the server you are in).
function isUnusableRoleSubscriptionEmoji(e: any, guildId: string | undefined) {
    if (!e.roles?.length || e.guildId == null) return false;
    const roles = GuildStore.getRoles(e.guildId);
    const subscription = (r: string) => roles[r]?.tags?.subscription_listing_id != null;
    if (!e.roles.some((r: string) => subscription(r) && roles[r].tags.available_for_purchase !== undefined)) return false;
    const mine: string[] = GuildMemberStore.getMember(e.guildId, UserStore.getCurrentUser()?.id)?.roles ?? [];
    if (e.roles.some((r: string) => subscription(r) && mine.includes(r))) return false;
    return !(guildId === e.guildId && PermissionStore.can(PermissionsBits.ADMINISTRATOR, GuildStore.getGuild(e.guildId)));
}

function canUseEmote(e: any, channelId: string) {
    if (e.available === false) return false;
    const guildId = ChannelStore.getChannel(channelId)?.guild_id;
    if (isUnusableRoleSubscriptionEmoji(e, guildId)) return false;

    let isUsableTwitchSubEmote = false;
    if (e.managed && e.guildId) {
        const myRoles: string[] = GuildMemberStore.getMember(e.guildId, UserStore.getCurrentUser()?.id)?.roles ?? [];
        isUsableTwitchSubEmote = (e.roles ?? []).some((r: string) => myRoles.includes(r));
    }

    if (realPremiumType > 0 || isUsableTwitchSubEmote)
        return e.guildId === guildId || hasPermission(channelId, PermissionsBits.USE_EXTERNAL_EMOJIS);
    return !e.animated && e.guildId === guildId;
}

// The link Vencord sends: Discord's IconUtils.getEmojiURL (desktop: webp, "animated=true" for
// animated ones) with Vencord's size, name and lossless params.
function emojiLink(e: any) {
    const size = settings.store.emojiSize ?? DEFAULT_EMOJI_SIZE;
    const url = new URL(`https://cdn.discordapp.com/emojis/${e.id}.webp?size=${size}${e.animated ? "&animated=true" : ""}`);
    url.searchParams.set("name", e.name);
    url.searchParams.set("lossless", "true");
    return linkFor(url, e.name);
}

// Server emojis you can't use here become links. Emojis Discord doesn't know stay as they are.
// Editing (Vencord's pre-edit listener): every <:name:id> by id.
function bypassEditEmojis(content: string, channelId: string) {
    return content.replace(/(?<!\\)<a?:(?:\w+):(\d+)>/ig, (emojiStr, id, offset, origStr) => {
        const e = EmojiStore.getCustomEmojiById(id);
        if (e == null || canUseEmote(e, channelId)) return emojiStr;
        return `${getWordBoundary(origStr, offset - 1)}${emojiLink(e)}${getWordBoundary(origStr, offset + emojiStr.length)}`;
    });
}
// Sending (Vencord's pre-send listener): each emoji Discord's parser found in the message, in order,
// replaces the first "<:name:id>" written the way Discord writes that emoji.
function bypassSendEmojis(content: string, channelId: string) {
    const found = [...content.matchAll(/(?<!\\)<a?:\w+:(\d+)>/g)].map(m => EmojiStore.getCustomEmojiById(m[1])).filter(e => e != null);
    for (const e of found) {
        if (canUseEmote(e, channelId)) continue;
        const emojiString = `<${e.animated ? "a" : ""}:${e.name}:${e.id}>`;
        content = content.replace(emojiString, (match, offset, origStr) =>
            `${getWordBoundary(origStr, offset - 1)}${emojiLink(e)}${getWordBoundary(origStr, offset + match.length)}`);
    }
    return content;
}

function rewriteOutgoing(body: any, channelId: string, send: boolean) {
    const s = settings.store;
    if (!body || typeof body !== "object" || typeof body.content !== "string" && !body.sticker_ids?.length) return;
    // The yes was for one message, and this is it.
    if (send && asked?.yes && asked.channelId === channelId) forgetQuestion();
    const before = body.content ?? "";
    let content = before, changed = false;

    // The first sticker, as in Vencord. Discord's own stickers are free; animated (APNG) ones are
    // turned into a GIF upload by Vencord, which Cinder can't do yet, so they are left as stickers.
    const sticker = send && s.enableStickerBypass ? getSticker(body.sticker_ids?.[0]) : undefined;
    if (sticker && sticker.format_type !== 2) {
        const guildId = ChannelStore.getChannel(channelId)?.guild_id;
        const canUseStickers = realPremiumType > 1 && hasPermission(channelId, PermissionsBits.USE_EXTERNAL_STICKERS);
        if (!(sticker.available !== false && (canUseStickers || sticker.guild_id === guildId))) {
            const url = new URL(`https://media.discordapp.net/stickers/${sticker.id}.${sticker.format_type === 4 ? "gif" : "png"}?size=${s.stickerSize}`);
            url.searchParams.set("name", sticker.name);
            url.searchParams.set("lossless", "true");
            content += `${getWordBoundary(content, content.length - 1)}${linkFor(url, sticker.name)}`;
            body.sticker_ids = [];
            changed = true;
        }
    }

    if (s.enableEmojiBypass) content = send ? bypassSendEmojis(content, channelId) : bypassEditEmojis(content, channelId);
    if (content === before && !changed) return;
    body.content = content;
    return body;
}

// ---- asking before a fake emoji goes where links aren't shown ----

// The message the question is about. yes: when it was let through (0: not yet). at: when Enter was last
// pressed for it. gen: the account it was asked for. A yes is for this message, now: not for another
// account, not after another channel was opened, and not for long. It isn't used up by Enter alone, as
// another plugin may stop the message then.
let asked: { channelId: string; text: string; gen: number; yes: number; at: number; modal?: string; } | null = null;
const YES_MS = 30_000;
// Enter held down repeats faster than this, and must not count as an answer.
const REPEAT_MS = 1000;

function forgetQuestion() {
    const modal = asked?.modal;
    asked = null;
    if (modal !== undefined) closeModal(modal);
}

function needsQuestion(channelId: string, text: string) {
    const s = settings.store;
    // Without a way to keep the message in the box, holding it back would lose it.
    if (!s.enableEmojiBypass || s.disableEmbedPermissionCheck || !hostHas("message.cancel")) return false;
    return !hasPermission(channelId, PermissionsBits.EMBED_LINKS) && bypassSendEmojis(text, channelId) !== text;
}

// Whether to keep the typed message in the box for now.
function askFirst(channelId: string, text: string) {
    if (!needsQuestion(channelId, text)) {
        forgetQuestion();   // its window would say that the message is still in the box
        return false;
    }

    const now = Date.now();
    if (asked && asked.gen === accountGeneration() && asked.channelId === channelId && asked.text === text && !(asked.yes && now - asked.yes > YES_MS)) {
        if (asked.yes) return false;
        // The question is open and Enter is pressed again: that is a yes. So a window that nobody
        // sees never keeps a message from being sent.
        const held = now - asked.at < REPEAT_MS;
        asked.at = now;
        if (held) return true;
        asked.yes = now;
        if (asked.modal !== undefined) closeModal(asked.modal);
        return false;
    }

    forgetQuestion();
    const question: NonNullable<typeof asked> = asked = { channelId, text, gen: accountGeneration(), yes: 0, at: now };
    question.modal = openCannotEmbedModal(settings, () => {
        question.yes = Date.now();
        showToast("Press Enter to send it");
    }, () => {
        question.modal = undefined;
        if (asked === question && !question.yes) asked = null;
    });
    if (hasModalOpen(question.modal)) return true;
    asked = null;
    return false;
}

// ---- incoming: fake emoji and sticker links shown as the real thing ----
// Vencord changes the message as Discord draws it; Cinder changes the message as it arrives, with
// the same rules.

function getGifSticker(url: string) {
    const match = url.match(fakeNitroGifStickerRegex);
    return match && getSticker(match[1]);
}
const getStickerId = (url: string) => url.match(fakeNitroStickerRegex)?.[1] ?? getGifSticker(url)?.id;
const isStickerLink = (url: string) => fakeNitroStickerRegex.test(url) || !!getGifSticker(url);

function getFakeSticker(item: string) {
    const imgMatch = item.match(fakeNitroStickerRegex);
    if (imgMatch) {
        const name = getSticker(imgMatch[1])?.name ?? parseUrl(item)?.searchParams.get("name") ?? "FakeNitroSticker";
        return { id: imgMatch[1], name, format_type: 1 };
    }
    const sticker = getGifSticker(item);
    return sticker ? { id: sticker.id, name: sticker.name, format_type: 2 } : null;
}

// The parts of the message that are shown as fake stickers.
function getStickerContentItems(content: string) {
    const s = settings.store;
    const contentItems = content.split(/\s/);
    let items: string[] = [];
    if (s.transformCompoundSentence || contentItems.length === 1) items = contentItems;
    else if (hyperLinkOnlyRegex.test(content)) items = [content];
    // Links in <> have their embed suppressed, so they stay plain links.
    return items.filter(item => !item.includes("<http") && (s.transformCompoundSentence || item.startsWith("http") || hyperLinkRegex.test(item)));
}

function shouldIgnoreEmbed(embed: any, content: string) {
    const s = settings.store;
    const contentItems = content.split(/\s/);
    if (contentItems.length > 1 && !s.transformCompoundSentence && !hyperLinkOnlyRegex.test(content)) return false;
    if (embed?.type !== "image") return false;
    const url = embed.url ?? embed.image?.url;
    if (!url) return false;
    if (!s.transformCompoundSentence && !contentItems.some(item => item === url || item.match(hyperLinkRegex)?.[1] === url) && !hyperLinkOnlyRegex.test(content)) return false;
    if (s.transformEmojis && fakeNitroEmojiRegex.test(url)) return true;
    return !!(s.transformStickers && isStickerLink(url));
}

// Discord's markdown as far as this goes: the message's top-level parts, links ([text](url), <url>,
// bare urls) and the text between them. The text of a link can have [...] in it once, as in Discord.
const LINK = /\[(?:[^[\]\n]|\[[^[\]\n]*\])+\]\((https?:\/\/[^\s[\])]+)\)|<(https?:\/\/[^\s<>]+)>|(https?:\/\/[^\s<]+[^<.,:;"')\]\s])/g;
function parseParts(content: string) {
    const parts: { raw: string; target?: string; }[] = [];
    let last = 0;
    for (const m of content.matchAll(LINK)) {
        if (m.index! > last) parts.push({ raw: content.slice(last, m.index) });
        parts.push({ raw: m[0], target: m[1] ?? m[2] ?? m[3] });
        last = m.index! + m[0].length;
    }
    if (last < content.length) parts.push({ raw: content.slice(last) });
    return parts;
}

// A link part as Vencord draws it: removed (shown as a sticker), an emoji, or left alone.
function transformLink(target: string, stickerItems: string[]) {
    const s = settings.store;
    if (s.transformStickers) {
        const stickerId = getStickerId(target);
        if (stickerId && stickerItems.some(item => getStickerId(item) === stickerId)) return "";
    }
    const match = s.transformEmojis && target.match(fakeNitroEmojiRegex);
    if (!match) return null;
    const [, id, extension] = match;
    const params = parseUrl(target)?.searchParams;
    const name = EmojiStore.getCustomEmojiById(id)?.name ?? params?.get("name") ?? "FakeNitroEmoji";
    const animated = extension === "gif" || params?.get("animated") === "true";
    // Message text needs a word-character name; Vencord's emoji node takes any.
    return `<${animated ? "a" : ""}:${name.replace(/\W/g, "_") || "_"}:${id}>`;
}

function transformIncoming(m: any) {
    const s = settings.store;
    if (!m || typeof m.content !== "string" || !(s.transformEmojis || s.transformStickers)) return false;
    const { content } = m;
    // Nothing to show differently without a link, an embed or an attachment.
    if (!m.embeds?.length && !m.attachments?.length && !/http|\/stickers\//.test(content)) return false;
    let changed = false;

    const stickerItems = getStickerContentItems(content);
    if (s.transformStickers) {
        const gifUrls = (m.attachments ?? []).filter((a: any) => a.content_type === "image/gif").map((a: any) => a.url);
        const fake = [...stickerItems, ...gifUrls].map(getFakeSticker).filter(Boolean);
        if (fake.length) { m.sticker_items = [...(m.sticker_items ?? []), ...fake]; changed = true; }
        if (Array.isArray(m.attachments)) {
            const kept = m.attachments.filter((a: any) => a.content_type !== "image/gif" || !getGifSticker(a.url));
            if (kept.length !== m.attachments.length) { m.attachments = kept; changed = true; }
        }
    }

    if (Array.isArray(m.embeds)) {
        const kept = m.embeds.filter((e: any) => !shouldIgnoreEmbed(e, content));
        if (kept.length !== m.embeds.length) { m.embeds = kept; changed = true; }
    }

    const parts = parseParts(content);
    if (s.transformCompoundSentence || parts.length <= 1) {
        const out = parts.map(p => p.target === undefined ? p.raw : transformLink(p.target, stickerItems) ?? p.raw).join("");
        if (out !== content) { m.content = out; changed = true; }
    }
    return changed;
}

export default definePlugin({
    name: "FakeNitro",
    authors: [Devs.Arjix, Devs.D3SOX, Devs.Ven, Devs.fawn, Devs.captain, Devs.Nuckyz, Devs.AutumnVN, Devs.sadan],
    uses: ["message.cancel"],   // to ask before it sends
    privacy: [],
    security: [
        { text: "Works around Nitro limits, which is against Discord's rules." },
    ],
    description: "Change how custom emoji and sticker links appear. This plugin does not grant a subscription or guarantee stream quality.",
    tags: ["Emotes", "Appearance", "Customisation", "Chat"],
    settings,

    start() {
        const me: any = UserStore.getCurrentUser();
        if (me) realPremiumType = me.premium_type ?? 0;
    },

    stop: forgetQuestion,

    refuseSend: askFirst,

    gateway: {
        READY(d: any) {
            realPremiumType = d?.user?.premium_type ?? 0;
            if (!d?.user || realPremiumType === 2) return;
            d.user.premium_type = 2;
            openPicker(d.user);
            return onlyChanged([["user"]]);
        },
        USER_UPDATE(d: any) {
            if (d?.id === undefined) return;
            const tier = d.premium_type !== undefined;
            if (tier) realPremiumType = d.premium_type ?? 0;
            if (realPremiumType === 2) return;
            if (tier) d.premium_type = 2;
            if (openPicker(d) || tier) return d;
        },
        MESSAGE_CREATE(d: any) { if (transformIncoming(d)) return d; },
        MESSAGE_UPDATE(d: any) { if (transformIncoming(d)) return d; },
    },

    flux: {
        READY() {
            keepRealTier();
            if (asked && asked.gen !== accountGeneration()) forgetQuestion();
        },
        USER_UPDATE: keepRealTier,
        CHANNEL_SELECT({ channelId }: any) { if (asked && asked.channelId !== channelId) forgetQuestion(); },
    },

    httpRequest: {
        "POST /channels/:id/messages"(body, { path }) { return rewriteOutgoing(body, path.split("/")[2], true); },
        "PATCH /channels/:id/messages/:id"(body, { path }) { return rewriteOutgoing(body, path.split("/")[2], false); },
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
