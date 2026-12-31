/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ExpressionManager (formerly ExpressionCloner / EmoteCloner;
 * Devs.Ven, Devs.Nuckyz, Devs.Kyuuhachi, Devs.Kodarru).
 *
 * Phoenix has no emoji studio or upload dialog Cinder can open. In the emoji picker's menu:
 * - "Clone Emoji to <server>" uploads the emoji to the server you have open, when you may create
 *   emojis there (Vencord opens Discord's upload dialog, where you pick the server and name).
 * - "Edit Emoji" opens a dialog of Cinder's with the name, the one thing Discord lets you change
 *   on an emoji that is already there.
 * - "Delete Emoji" asks first, as Vencord does. Where Cinder can't open a window (macOS for now)
 *   it asks in Discord's notice bar, whose button deletes. Where that isn't there either, nothing is
 *   deleted.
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
 * - "Edit Sticker" (name, description, related emoji) and "Delete Sticker" for stickers of servers
 *   where you may do that. Vencord has them in the picker, whose menu reaches Cinder for emojis only.
 * Not ported: sticker items in the picker, "Remove From Recents" (a write to your synced settings),
 * and the image, forum tag and status emoji menus (none on Phoenix).
 */

import { currentNotice, showNotice } from "@api/Notices";
import { migratePluginSettings, definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { copyWithToast, getGuildAcronym } from "@utils/discord";
import { ConfirmModal } from "@components/ConfirmModal";
import { hasModalOpen, ModalContent, ModalHeader, ModalRoot, ModalSize, openModal, openModalLazy } from "@utils/modal";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { EmojiStore, GuildStore, Menu, Modal, PermissionsBits, PermissionStore, RestAPI, SelectedGuildStore, showToast, TextInput, Toasts, UserStore, useRef, useState } from "@webpack/common";
import { accountGeneration } from "cinder/stores";
import { clickRevision } from "cinder/ui";

const logger = new Logger("ExpressionManager");

const settings = definePluginSettings({
    editAndDelete: {
        type: OptionType.BOOLEAN,
        description: 'Add "Edit" and "Delete" options to the expression picker context menu, and to messages with your servers\' stickers',
        default: true,
    },
    stickerCopyAndOpen: {
        type: OptionType.BOOLEAN,
        description: 'Add "Copy Sticker Link" and "Open Sticker Link" to the message menu for supported stickers',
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

function canManage(guild, expression) {
    if (!guild) return false;
    if (PermissionStore.can(PermissionsBits.MANAGE_GUILD_EXPRESSIONS, guild)) return true;
    // CREATE_GUILD_EXPRESSIONS lets you change the ones you uploaded.
    return expression.user?.id === UserStore.getCurrentUser()?.id && PermissionStore.can(PermissionsBits.CREATE_GUILD_EXPRESSIONS, guild);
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

// Which login something was asked for in, and since when the plugin is on. A download, a dialog or a question can outlast
// both: then nothing is written, as it would be done by another account, and nothing is said about what was.
let run = 0;
const asker = () => ({ run, gen: accountGeneration() });
type Asker = ReturnType<typeof asker>;
const same = (who: Asker) => who.run === run && who.gen === accountGeneration();

async function cloneEmoji(id: string, name: string, animated: boolean, guild) {
    const who = asker();
    try {
        const image = await imageDataUrl(id, animated);
        if (!same(who)) return;
        const res = await RestAPI.post({ url: `/guilds/${guild.id}/emojis`, body: { name: emojiName(name), image, roles: [] } });
        if (same(who)) showToast(`Cloned :${res.body?.name ?? emojiName(name)}: to ${guild.name}`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        if (!same(who)) return;
        logger.error("Failed to clone emoji", e);
        showToast(`Could not clone the emoji: ${e?.body?.message ?? e?.message ?? e}`, Toasts.Type.FAILURE);
    }
}

type Kind = "Emoji" | "Sticker";
const urlOf = (kind: Kind, expression, guild) => `/guilds/${guild.id}/${kind === "Emoji" ? "emojis" : "stickers"}/${expression.id}`;

// Asked again right before anything is written: while a question or dialog was open, the plugin or its
// setting may have been switched off, the account changed, your rights gone, or the thing itself.
let running = false;
function mayWrite(kind: Kind, expression, guild, who: Asker) {
    if (!same(who)) return false;
    const now = GuildStore.getGuild(guild.id);
    const list = (kind === "Emoji" ? now?.emojis : now?.stickers) ?? [];
    const it = list.find(e => e.id === expression.id);
    return running && !!settings.store.editAndDelete && !!it && canManage(now, it);
}

// ---- delete -----------------------------------------------------------------------------------------
async function deleteExpression(kind: Kind, expression, guild, who: Asker) {
    if (!mayWrite(kind, expression, guild, who)) {
        showToast(`Nothing was deleted: you can't delete this ${kind.toLowerCase()} now`, Toasts.Type.FAILURE);
        return;
    }
    try {
        await RestAPI.del({ url: urlOf(kind, expression, guild) });
        if (same(who)) showToast(`${kind} deleted successfully.`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        if (!same(who)) return;
        logger.error(`Failed to delete ${kind}`, e);
        showToast(`Failed to delete ${kind}`, Toasts.Type.FAILURE);
    }
}

// The question in the notice bar that still counts. Any later question, a stop and the answer itself
// end it: the button of an older notice then deletes nothing.
let asked: { id: string; } | null = null;

function askDelete(kind: Kind, expression, guild) {
    const key = `vc-em-delete-${expression.id}`;
    const who = asker();
    let answered = false;   // the first click counts: the next can come before the window is drawn again
    openModal(props => (
        <ConfirmModal
            {...props}
            title={`Delete ${expression.name}`}
            subtitle={`Are you sure you want to delete this ${kind.toLowerCase()} from ${guild.name}?`}
            confirmText="Delete"
            onCancel={() => { answered = true; }}
            onConfirm={() => {
                if (answered) return;
                answered = true;
                return deleteExpression(kind, expression, guild, who);
            }}
        />
    ), { modalKey: key });
    if (hasModalOpen(key)) {
        asked = null;
        return;
    }

    if (asked?.id === expression.id && (currentNotice as any)?.question === asked) return;   // it is on screen
    const question = asked = { id: expression.id };
    showNotice({
        message: `Delete ${expression.name} from ${guild.name}?`,
        buttonText: "Delete",
        question,
        callback({ dismiss }) {
            const counts = asked === question;
            if (counts) asked = null;
            dismiss();
            if (counts) return deleteExpression(kind, expression, guild, who);
        },
        // No notice bar: the question comes as a system notification, and a click on one is no yes.
        onNotificationClick() {
            showToast(`Nothing was deleted: Cinder can't ask in Discord here`, Toasts.Type.FAILURE);
        }
    } as any);
}

// ---- edit -------------------------------------------------------------------------------------------
// The fields Discord's API takes for an emoji or sticker that exists, and its rules for them.
interface Field { key: string; label: string; check(v: string): true | string; }
const FIELDS: Record<Kind, Field[]> = {
    Emoji: [
        { key: "name", label: "Name", check: v => /^\w{2,32}$/.test(v) || "The name takes 2 to 32 letters, digits and underscores" }
    ],
    Sticker: [
        { key: "name", label: "Name", check: v => (v.length >= 2 && v.length <= 30) || "The name takes 2 to 30 characters" },
        { key: "description", label: "Description (can be empty)", check: v => !v || (v.length >= 2 && v.length <= 100) || "The description takes 2 to 100 characters, or none" },
        { key: "tags", label: "Related emoji, by name (like wave)", check: v => (v.length >= 1 && v.length <= 200) || "A sticker needs a related emoji" }
    ]
};

function EditModal({ kind, expression, guild, who, ...modalProps }: any) {
    const fields = FIELDS[kind as Kind];
    const before = Object.fromEntries(fields.map(f => [f.key, String(expression[f.key] ?? "")]));
    const [values, setValues] = useState<Record<string, string>>(before);
    const [saving, setSaving] = useState(false);
    const busy = useRef(false);   // from the first click on, `saving` only from the next drawing
    const [error, setError] = useState<string | undefined>();

    // Only what you changed is checked and sent: a field left alone keeps its spaces, and an old
    // sticker may break a rule of today.
    const changed = fields.filter(f => values[f.key] !== before[f.key] && values[f.key].trim() !== before[f.key]);
    const wrong = changed.map(f => f.check(values[f.key].trim())).find(r => r !== true);

    async function save() {
        if (busy.current || wrong) return;
        if (!changed.length) return modalProps.onClose();
        if (!mayWrite(kind, expression, guild, who)) return setError(`Nothing was saved: you can't edit this ${kind.toLowerCase()} now`);
        busy.current = true;
        setSaving(true);
        setError(undefined);
        try {
            await RestAPI.patch({ url: urlOf(kind, expression, guild), body: Object.fromEntries(changed.map(f => [f.key, values[f.key].trim()])) });
            if (same(who)) showToast(`${kind} saved.`, Toasts.Type.SUCCESS);
            modalProps.onClose();
        } catch (e: any) {
            logger.error(`Failed to edit ${kind}`, e);
            setError(e?.body?.message ?? "Something went wrong.");
            busy.current = false;
            setSaving(false);
        }
    }

    const message = wrong ?? error;
    return (
        <Modal
            {...modalProps}
            size="sm"
            title={`Edit ${expression.name}`}
            subtitle={guild.name}
            notice={message ? { message, type: "critical" } : undefined}
            actions={[
                { text: "Cancel", variant: "secondary", onClick: () => { if (!busy.current) { busy.current = true; modalProps.onClose(); } }, disabled: saving },
                { text: "Save", variant: "primary", onClick: save, disabled: saving || !!wrong }
            ]}
        >
            {fields.map(f => (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontWeight: 600 }}>{f.label}</span>
                    <TextInput id={`vc-em-edit-${f.key}`} value={values[f.key]} onChange={(v: string) => setValues(old => ({ ...old, [f.key]: v }))} />
                </div>
            ))}
        </Modal>
    );
}

function openEdit(kind: Kind, expression, guild) {
    const key = `vc-em-edit-${expression.id}`;
    const who = asker();
    openModal(props => <EditModal {...props} kind={kind} expression={expression} guild={guild} who={who} />, { modalKey: key });
    if (!hasModalOpen(key)) showToast("Cinder can't open a window here yet", Toasts.Type.FAILURE);
}

// "Edit" and "Delete" for an emoji or sticker of a server where you may do that.
function manageItems(kind: Kind, expression, guild, suffix = "", n = "") {
    if (!settings.store.editAndDelete || !canManage(guild, expression)) return [];
    return [
        <Menu.MenuItem
            id={`vc-em-edit${n}`}
            label={`Edit ${kind}${suffix}`}
            icon="Pencil"
            freshMessageAction
            freshNavAction action={() => openEdit(kind, expression, guild)}
        />,
        <Menu.MenuItem
            id={`vc-em-delete${n}`}
            label={`Delete ${kind}${suffix}`}
            icon="Trash"
            color="danger"
            freshMessageAction
            freshNavAction action={() => askDelete(kind, expression, guild)}
        />
    ];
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
        if (!res.ok) throw new Error(`Failed to fetch the sticker: ${res.status}`);
        if (Number(res.headers.get("Content-Length")) > MAX_STICKER_BYTES) continue;
        const blob = await res.blob();
        if (blob.size <= MAX_STICKER_BYTES) return blob;
    }
    throw new Error(`Failed to fetch sticker within size limit of ${MAX_STICKER_BYTES / 1024}KiB`);
}

export async function doClone(guildId: string, sticker: any, who = asker()) {
    if (!same(who)) {
        showToast("Nothing was cloned: open Clone Sticker again", Toasts.Type.FAILURE);
        return;
    }
    try {
        const data = new FormData();
        data.append("name", sticker.name);
        data.append("file", await fetchStickerBlob(sticker));
        data.append("tags", sticker.tags ?? "\u{1F47B}"); // cannot be empty
        data.append("description", sticker.description ?? "");
        if (!same(who)) return;
        await RestAPI.post({ url: `/guilds/${guildId}/stickers`, body: data });
        if (same(who)) showToast(`Successfully cloned ${sticker.name} to ${GuildStore.getGuild(guildId)?.name ?? "your server"}!`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        if (!same(who)) return;
        let message = "Something went wrong (check console!)";
        try {
            message = JSON.parse(e.text).message;
        } catch { }
        logger.error("Failed to clone a sticker", e);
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

function canCloneTo(guild: any) {
    const meId = UserStore.getCurrentUser()?.id;
    if (!guild || !meId) return false;
    const canCreate = (guild.ownerId ?? guild.owner_id) === meId ||
        (PermissionStore.getGuildPermissions({ id: guild.id }) & PermissionsBits.CREATE_GUILD_EXPRESSIONS) === PermissionsBits.CREATE_GUILD_EXPRESSIONS;
    return canCreate && (!guild.stickers || guild.stickers.length < getGuildMaxStickerSlots(guild));
}

// Vencord's getGuildCandidates: servers you own or may create expressions in, with a free slot.
export function getGuildCandidates() {
    return (Object.values(GuildStore.getGuilds()) as any[]).filter(canCloneTo).sort((a, b) => a.name.localeCompare(b.name));
}

const validateName = (v: string) => (v.length >= 2 && v.length <= 30) || "Name must be between 2 and 30 characters and only contain alphanumeric characters";

// Vencord's CloneModal: the name field keeps the last valid name (CheckedTextInput), and the
// servers are drawn again after each clone (the slot counts come from the stores).
function CloneModal({ sticker, who }: { sticker: any; who: Asker; }) {
    const [isCloning, setIsCloning] = useState(false);
    const cloning = useRef(false);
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
                        data-click-revision={clickRevision(g)}
                        style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 10, padding: 6, borderRadius: 8, ...(isCloning ? { opacity: 0.5 } : {}) }}
                        onClick={() => {
                            if (cloning.current || !canCloneTo(GuildStore.getGuild(g.id))) return;
                            cloning.current = true;
                            setIsCloning(true);
                            doClone(g.id, sticker, who).finally(() => { cloning.current = false; setIsCloning(false); });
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
    const who = asker();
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
                    <CloneModal sticker={sticker} who={who} />
                </ModalContent>
            </ModalRoot>
        );
    });
}

const MAX_EMOJI_BYTES = 256 * 1024;
const isImage = (a: any) => typeof a?.content_type === "string" && a.content_type.startsWith("image/");

async function uploadAsEmoji(attachment: any, guild) {
    const who = asker();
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
        if (!same(who)) return;
        const res = await RestAPI.post({ url: `/guilds/${guild.id}/emojis`, body: { name, image, roles: [] } });
        if (same(who)) showToast(`Uploaded :${res.body?.name ?? name}: to ${guild.name}`, Toasts.Type.SUCCESS);
    } catch (e: any) {
        if (!same(who)) return;
        logger.error("Failed to upload emoji", e);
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
        // Count the choices we actually show. Local emojis must not use up the menu.
        for (const { id, animated } of messageEmojis(message)) {
            if (items.length >= MAX_ITEMS) break;
            if (EmojiStore.getCustomEmojiById(id)?.guildId === selected.id) continue;
            const name = resolveEmojiName(id, message);
            if (!name) continue;
            items.push(
                <Menu.MenuItem
                    id={`vc-em-clone-${items.length}`}
                    label={`Clone :${name}: to ${selected.name}`}
                    icon="PlusLarge"
                    freshMessageAction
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
                    freshMessageAction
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
                freshMessageAction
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
                    freshMessageAction
                    action={() => copyWithToast(url, "Link copied!")} />,
                <Menu.MenuItem id={`vc-open-sticker-${items.length}`} label={`Open Sticker Link${suffix}`} icon="Link"
                    freshMessageAction
                    action={() => open(url)} />
            );
        }
    }

    for (const [i, { id }] of cloneable.entries()) {
        const sticker = cachedSticker(id);
        const guild = sticker && (Object.values(GuildStore.getGuilds()) as any[]).find(g => g.stickers?.includes(sticker));
        if (guild) items.push(...manageItems("Sticker", sticker, guild, cloneable.length > 1 ? ` (${sticker.name})` : "", `-sticker-${i}`));
    }

    if (items.length) children.push(<Menu.MenuGroup>{items}</Menu.MenuGroup>);
}

migratePluginSettings("ExpressionManager", "ExpressionCloner", "EmoteCloner");
export default definePlugin({
    name: "ExpressionManager",
    description: "Manage emojis and stickers. Cloning an emoji uploads it to the selected server immediately. Cloning a sticker opens a server picker.",
    tags: ["Emotes", "Utility"],
    authors: [Devs.Ven, Devs.Nuckyz, Devs.scattagain, Devs.sadan, Devs.Kyuuhachi],
    uses: ["image.paint"],
    privacy: [],
    security: [],
    settings,

    start() { run++; running = true; },
    stop() { run++; running = false; asked = null; },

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
                        freshNavAction action={() => cloneEmoji(id, own?.name ?? name, isAnimated, selected)}
                    />
                );
            }

            if (own) children.push(...manageItems("Emoji", own, GuildStore.getGuild(own.guildId)));
        },
    },
});
