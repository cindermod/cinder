/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ExpressionManager (formerly ExpressionCloner / EmoteCloner;
 * Devs.Ven, Devs.Nuckyz, Devs.Kyuuhachi, Devs.Kodarru).
 *
 * Phoenix has no emoji upload or confirm dialogs Cinder can open, so the items in the emoji
 * picker's menu act directly:
 * - "Clone Emoji to <server>" uploads the emoji to the server you have open, when you may create
 *   emojis there (Vencord opens Discord's upload dialog, where you pick the server and name).
 * - "Delete Emoji" asks for a second click within a few seconds instead of a confirm dialog.
 * In the message menu (Phoenix's does not say which emoji, sticker or image was right-clicked, so
 * each one in the message gets its own item, named):
 * - "Clone :name: to <server>" for each custom emoji in the text (FakeNitro emoji links included),
 *   named as Vencord's resolveEmojiName names them; same upload as the picker's item.
 * - "Upload <file> as Emoji" for each image attachment, to the server you have open (Vencord opens
 *   Discord's emoji studio, which also crops; an image over Discord's 256 KiB limit is refused here).
 * - "Clone Sticker" for each sticker but Lottie ones ("Clone Sticker (<name>)" when there are
 *   several) opens Vencord's clone dialog: a custom name (2 to 30 characters) and the servers you
 *   can add it to (yours, or with Create Expressions, and a free sticker slot), as icon and name
 *   rows (Phoenix has no tooltips). A click clones it there with Vencord's doClone (the largest size
 *   under Discord's 512 KiB limit, sent as a multipart form). Vencord's local Flux dispatches are
 *   left out: on Phoenix they would be injected as gateway events, and Discord sends
 *   GUILD_STICKERS_UPDATE itself, which keeps the slot counts current.
 * - "Copy Sticker Link" / "Open Sticker Link" for each sticker but Lottie ones (stickerCopyAndOpen).
 * Not ported: sticker items in the picker (its menu reaches Cinder for emojis only), Edit
 * (Discord's emoji and sticker studios), "Remove From Recents" (a write to your synced settings),
 * and the image, forum tag and status emoji menus (none on Phoenix).
 */

import { migratePluginSettings, definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { copyWithToast, getGuildAcronym } from "@utils/discord";
import { ModalContent, ModalHeader, ModalRoot, ModalSize, openModalLazy } from "@utils/modal";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { EmojiStore, GuildStore, Menu, PermissionsBits, PermissionStore, RestAPI, SelectedGuildStore, showToast, TextInput, Toasts, UserStore, useState } from "@webpack/common";

const logger = new Logger("ExpressionManager");

const settings = definePluginSettings({
    editAndDelete: {
        type: OptionType.BOOLEAN,
        description: 'Add a "Delete" option to the expression picker context menu (Edit is not available in Phoenix)',
        default: true,
    },
    stickerCopyAndOpen: {
        type: OptionType.BOOLEAN,
        description: 'Add "Copy Sticker Link" and "Open Sticker Link" options to the sticker context menu',
        default: true
    },
});

interface Target {
    dataset: { type: string; id: string; name: string; animated: string; };
}

// Discord's rules for emoji names: 2 to 32 letters, digits or underscores.
function emojiName(name: string) {
    let n = (name || "emoji").replace(/~\d+$/, "").replace(/[^\w]/g, "_").slice(0, 32);
    while (n.length < 2) n += "_";
    return n;
}

function canCreate(guild) {
    if (!guild) return false;
    if (guild.owner_id === UserStore.getCurrentUser()?.id) return true;
    return PermissionStore.can(PermissionsBits.CREATE_GUILD_EXPRESSIONS, guild)
        || PermissionStore.can(PermissionsBits.MANAGE_GUILD_EXPRESSIONS, guild);
}

function canManage(guild, emoji) {
    if (!guild) return false;
    if (PermissionStore.can(PermissionsBits.MANAGE_GUILD_EXPRESSIONS, guild)) return true;
    // CREATE_GUILD_EXPRESSIONS lets you change the ones you uploaded.
    return emoji.user?.id === UserStore.getCurrentUser()?.id && PermissionStore.can(PermissionsBits.CREATE_GUILD_EXPRESSIONS, guild);
}

async function imageDataUrl(id: string, animated: boolean) {
    const ext = animated ? "gif" : "png";
    const res = await fetch(`https://cdn.discordapp.com/emojis/${id}.${ext}?size=128&quality=lossless`);
    if (!res.ok) throw new Error(`the image could not be downloaded (HTTP ${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
    return `data:image/${ext};base64,${btoa(bin)}`;
}

async function cloneEmoji(id: string, name: string, animated: boolean, guild) {
    try {
        const image = await imageDataUrl(id, animated);
        const res = await RestAPI.post({ url: `/guilds/${guild.id}/emojis`, body: { name: emojiName(name), image, roles: [] } });
        showToast(`Cloned :${res.body?.name ?? emojiName(name)}: to ${guild.name}`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        logger.error("Failed to clone emoji", e?.status ?? "", e?.body?.code ?? "", e?.message ?? e);
        showToast(`Could not clone the emoji: ${e?.body?.message ?? e?.message ?? e}`, Toasts.Type.FAILURE);
    }
}

let pendingDelete: { id: string; until: number; } | null = null;

async function deleteEmoji(emoji, guild) {
    if (pendingDelete?.id !== emoji.id || Date.now() > pendingDelete.until) {
        pendingDelete = { id: emoji.id, until: Date.now() + 6000 };
        showToast(`Delete :${emoji.name}: from ${guild.name}? Choose Delete Emoji again to confirm.`, Toasts.Type.MESSAGE);
        return;
    }
    pendingDelete = null;
    try {
        await RestAPI.del({ url: `/guilds/${guild.id}/emojis/${emoji.id}` });
        showToast("Emoji deleted successfully.", Toasts.Type.SUCCESS);
    } catch (e: any) {
        logger.error("Failed to delete emoji", e?.status ?? "", e?.body?.code ?? "", e?.message ?? e);
        showToast("Failed to delete Emoji", Toasts.Type.FAILURE);
    }
}

// ---- the message menu ------------------------------------------------------------------------------
// Vencord: resolveEmojiName (emojis.ts), for an emoji of the message.
function resolveEmojiName(id: string, message: any) {
    const emoji = EmojiStore.getCustomEmojiById(id);
    if (emoji) return emoji.name;

    const reaction = Array.isArray(message.reactions) && message.reactions.find(r => r.emoji?.id === id);
    if (reaction) return reaction.emoji.name;

    const match = String(message.content ?? "").match(RegExp(`<a?:(\\w+)(?:~\\d+)?:${id}>|https://cdn\\.discordapp\\.com/emojis/${id}\\.[\\w?&=%]*`));
    if (!match) return null;

    let linkName: string | null = null;
    if (!match[1]) try { linkName = new URL(match[0]).searchParams.get("name"); } catch { }
    return match[1] ?? linkName ?? "FakeNitroEmoji";
}

// The custom emojis in a message's text, in order, once each: <:name:id>, <a:name:id> and
// FakeNitro's emoji links.
function messageEmojis(message: any) {
    const out: { id: string; animated: boolean; }[] = [];
    const seen = new Set<string>();
    const re = /<(a?):\w+(?:~\d+)?:(\d+)>|https:\/\/cdn\.discordapp\.com\/emojis\/(\d+)\.(\w+)([\w?&=%]*)/g;
    for (const m of String(message.content ?? "").matchAll(re)) {
        const id = m[2] ?? m[3];
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({ id, animated: m[2] ? m[1] === "a" : m[4] === "gif" || /animated=true/.test(m[5] ?? "") });
    }
    return out;
}

// Vencord: formatStickerURL (stickers.tsx), on Discord's media proxy.
const StickerExt = { 1: "png", 2: "png", 3: "json", 4: "gif" };
const LOTTIE = 3;
const formatStickerURL = (sticker: any, size: number) =>
    `https://media.discordapp.net/stickers/${sticker.id}.${StickerExt[sticker.format_type]}?size=${size}&lossless=true&animated=true`;

// Vencord: fetchSticker, fetchBlob and doClone (stickers.tsx).
const MAX_STICKER_BYTES = 512 * 1024;

// Vencord's StickersStore.getStickerById: a server's stickers come with it (READY, GUILD_CREATE).
function cachedSticker(id: string) {
    for (const g of Object.values(GuildStore.getGuilds()) as any[])
        for (const s of g.stickers ?? []) if (s.id === id) return s;
}

async function fetchSticker(id: string) {
    const cached = cachedSticker(id);
    if (cached) return cached;
    const { body } = await RestAPI.get({ url: `/stickers/${id}` });
    return body;
}

async function fetchStickerBlob(sticker: any) {
    for (let size = 4096; size >= 16; size /= 2) {
        const url = formatStickerURL(sticker, size);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
        if (Number(res.headers.get("Content-Length")) > MAX_STICKER_BYTES) continue;
        const blob = await res.blob();
        if (blob.size <= MAX_STICKER_BYTES) return blob;
    }
    throw new Error(`Failed to fetch sticker within size limit of ${MAX_STICKER_BYTES / 1024}KiB`);
}

export async function doClone(guildId: string, sticker: any) {
    try {
        const data = new FormData();
        data.append("name", sticker.name);
        data.append("file", await fetchStickerBlob(sticker));
        data.append("tags", sticker.tags ?? "\u{1F47B}"); // cannot be empty
        data.append("description", sticker.description ?? "");
        await RestAPI.post({ url: `/guilds/${guildId}/stickers`, body: data });
        showToast(`Successfully cloned ${sticker.name} to ${GuildStore.getGuild(guildId)?.name ?? "your server"}!`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        let message = "Something went wrong (check console!)";
        try {
            message = JSON.parse(e.text).message;
        } catch { }
        logger.error(`Failed to clone ${sticker.name} to guild ${guildId}`, e?.status ?? "", e?.message ?? e);
        showToast(`Failed to clone: ${message}`, Toasts.Type.FAILURE);
    }
}

// Vencord's PremiumTierStickerLimitMap and getGuildMaxStickerSlots.
const PremiumTierStickerLimitMap = { 0: 5, 1: 15, 2: 30, 3: 60 };
export function getGuildMaxStickerSlots(guild: any): number {
    const tier = guild.premiumTier ?? guild.premium_tier ?? 0;
    const features = guild.features instanceof Set ? guild.features : new Set(guild.features ?? []);
    if (features.has("MORE_STICKERS") && tier === 3)
        return 120;
    return PremiumTierStickerLimitMap[tier] ?? PremiumTierStickerLimitMap[0];
}

// Vencord's getGuildCandidates: servers you own or may create expressions in, with a free slot.
export function getGuildCandidates() {
    const meId = UserStore.getCurrentUser()?.id;
    return (Object.values(GuildStore.getGuilds()) as any[]).filter(g => {
        const canCreate = (g.ownerId ?? g.owner_id) === meId ||
            (PermissionStore.getGuildPermissions({ id: g.id }) & PermissionsBits.CREATE_GUILD_EXPRESSIONS) === PermissionsBits.CREATE_GUILD_EXPRESSIONS;
        if (!canCreate) return false;
        const stickers = g.stickers;
        return !stickers || stickers.length < getGuildMaxStickerSlots(g);
    }).sort((a, b) => a.name.localeCompare(b.name));
}

const validateName = (v: string) => (v.length >= 2 && v.length <= 30) || "Name must be between 2 and 30 characters and only contain alphanumeric characters";

// Vencord's CloneModal: the name field keeps the last valid name (CheckedTextInput), and the
// servers are drawn again after each clone (the slot counts come from the stores).
function CloneModal({ sticker }: { sticker: any; }) {
    const [isCloning, setIsCloning] = useState(false);
    const [name, setName] = useState(sticker.name);
    const [error, setError] = useState<string | undefined>();
    const guilds = getGuildCandidates();

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontWeight: 600 }}>Custom Name</span>
            <TextInput id="vc-em-sticker-name" value={name} onChange={(v: string) => {
                setName(v);
                const res = validateName(v);
                if (res === true) {
                    setError(undefined);
                    sticker.name = v;
                } else {
                    setError(res);
                }
            }} />
            {error && <span style={{ color: "var(--text-danger, #f23f43)", fontSize: 12 }}>{error}</span>}
            <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 8 }}>
                {guilds.map(g => (
                    <div
                        key={g.id}
                        style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 10, padding: 6, borderRadius: 8, ...(isCloning ? { opacity: 0.5 } : {}) }}
                        onClick={() => {
                            if (isCloning) return;
                            setIsCloning(true);
                            doClone(g.id, sticker).finally(() => setIsCloning(false));
                        }}
                    >
                        {g.icon
                            ? <img src={`https://cdn.discordapp.com/icons/${g.id}/${g.icon}.webp?size=64`} width={40} height={40} style={{ borderRadius: 20 }} />
                            : <div style={{ width: 40, height: 40, borderRadius: 20, background: "var(--background-secondary, #2b2d31)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                                <span>{getGuildAcronym(g)}</span>
                            </div>}
                        <span>{g.name}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function openCloneStickerModal(stickerData: any) {
    return openModalLazy(async () => {
        const sticker = await fetchSticker(stickerData.id)
            .catch(() => stickerData)
            .then(sticker => ({ ...sticker })); // Clone so we can safely mutate it

        return modalProps => (
            <ModalRoot {...modalProps} size={ModalSize.SMALL}>
                <ModalHeader>
                    <img src={formatStickerURL(sticker, 128)} width={24} height={24} />
                    <span style={{ fontWeight: 600, fontSize: 16 }}>{`Clone ${sticker.name}`}</span>
                </ModalHeader>
                <ModalContent>
                    <CloneModal sticker={sticker} />
                </ModalContent>
            </ModalRoot>
        );
    });
}

const MAX_EMOJI_BYTES = 256 * 1024;
const isImage = (a: any) => typeof a?.content_type === "string" && a.content_type.startsWith("image/");

async function uploadAsEmoji(attachment: any, guild) {
    if (attachment.size > MAX_EMOJI_BYTES) {
        showToast(`Could not upload: ${attachment.filename} is over Discord's 256 KiB emoji limit`, Toasts.Type.FAILURE);
        return;
    }
    try {
        const res0 = await fetch(attachment.url);
        if (!res0.ok) throw new Error(`the image could not be downloaded (HTTP ${res0.status})`);
        const bytes = new Uint8Array(await res0.arrayBuffer());
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as any);
        const image = `data:${attachment.content_type.split(";")[0]};base64,${btoa(bin)}`;
        const name = emojiName(String(attachment.filename ?? "emoji").replace(/\.\w+$/, ""));
        const res = await RestAPI.post({ url: `/guilds/${guild.id}/emojis`, body: { name, image, roles: [] } });
        showToast(`Uploaded :${res.body?.name ?? name}: to ${guild.name}`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        logger.error("Failed to upload emoji", e?.status ?? "", e?.body?.code ?? "", e?.message ?? e);
        showToast(`Could not upload the emoji: ${e?.body?.message ?? e?.message ?? e}`, Toasts.Type.FAILURE);
    }
}

const MAX_ITEMS = 5;   // per kind, so a message full of emojis does not fill the menu

function patchMessageContextMenu(children, { message: msg }: { message: any; }) {
    const message = msg?.message_snapshots?.[0]?.message ?? msg;
    if (!message) return;
    const items: any[] = [];

    const selected = GuildStore.getGuild(SelectedGuildStore.getGuildId());
    const canUpload = selected && canCreate(selected);

    if (canUpload) {
        for (const { id, animated } of messageEmojis(message).slice(0, MAX_ITEMS)) {
            const name = resolveEmojiName(id, message);
            if (!name || EmojiStore.getCustomEmojiById(id)?.guildId === selected.id) continue;
            items.push(
                <Menu.MenuItem
                    id={`vc-em-clone-${items.length}`}
                    label={`Clone :${name}: to ${selected.name}`}
                    icon="PlusLarge"
                    action={() => cloneEmoji(id, name, animated, selected)}
                />
            );
        }
        for (const a of (message.attachments ?? []).filter(isImage).slice(0, MAX_ITEMS)) {
            items.push(
                <Menu.MenuItem
                    id={`vc-em-upload-${items.length}`}
                    label={`Upload ${a.filename} as Emoji`}
                    icon="PlusLarge"
                    action={() => uploadAsEmoji(a, selected)}
                />
            );
        }
    }

    // Vencord's "Clone Sticker": shown whatever server is open, the dialog lists where it can go.
    const cloneable = (message.sticker_items ?? []).filter(s => s.format_type !== LOTTIE).slice(0, MAX_ITEMS);
    for (const sticker of cloneable) {
        items.push(
            <Menu.MenuItem
                id={`vc-em-clone-sticker-${items.length}`}
                label={cloneable.length > 1 ? `Clone Sticker (${sticker.name})` : "Clone Sticker"}
                icon="PlusLarge"
                action={() => openCloneStickerModal(sticker)}
            />
        );
    }

    if (settings.store.stickerCopyAndOpen) {
        const stickers = (message.sticker_items ?? []).filter(s => s.format_type !== LOTTIE);
        for (const sticker of stickers) {
            const suffix = stickers.length > 1 ? ` (${sticker.name})` : "";
            const url = formatStickerURL(sticker, 512);
            items.push(
                <Menu.MenuItem id={`vc-copy-sticker-${items.length}`} label={`Copy Sticker Link${suffix}`} icon="Link"
                    action={() => copyWithToast(url, "Link copied!")} />,
                <Menu.MenuItem id={`vc-open-sticker-${items.length}`} label={`Open Sticker Link${suffix}`} icon="Link"
                    action={() => open(url)} />
            );
        }
    }

    if (items.length) children.push(<Menu.MenuGroup>{items}</Menu.MenuGroup>);
}

migratePluginSettings("ExpressionManager", "ExpressionCloner", "EmoteCloner");
export default definePlugin({
    name: "ExpressionManager",
    description: "Allows you to clone and delete emojis",
    requires: ["gateway.servers"],
    tags: ["Emotes", "Utility"],
    authors: [Devs.Ven, Devs.Nuckyz, Devs.Kyuuhachi],
    settings,

    contextMenus: {
        "message": patchMessageContextMenu,
        "expression-picker"(children, { target }: { target: Target; }) {
            const { type, id, name, animated } = target?.dataset ?? {} as Target["dataset"];
            if (type !== "emoji" || !id) return;

            const isAnimated = animated === "true";
            const selected = GuildStore.getGuild(SelectedGuildStore.getGuildId());
            const own = EmojiStore.getCustomEmojiById(id);

            if (selected && canCreate(selected) && own?.guildId !== selected.id) {
                children.push(
                    <Menu.MenuItem
                        id="vc-em-clone"
                        label={`Clone Emoji to ${selected.name}`}
                        icon="PlusLarge"
                        action={() => cloneEmoji(id, own?.name ?? name, isAnimated, selected)}
                    />
                );
            }

            if (settings.store.editAndDelete && own) {
                const guild = GuildStore.getGuild(own.guildId);
                if (guild && canManage(guild, own)) {
                    children.push(
                        <Menu.MenuItem
                            id="vc-em-delete"
                            label="Delete Emoji"
                            icon="Trash"
                            color="danger"
                            action={() => deleteEmoji(own, guild)}
                        />
                    );
                }
            }
        },
    },
});
