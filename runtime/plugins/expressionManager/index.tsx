/*
 * Cinder port of Vencord's ExpressionManager (formerly ExpressionCloner / EmoteCloner;
 * Devs.Ven, Devs.Nuckyz, Devs.Kyuuhachi, Devs.Kodarru).
 *
 * Phoenix has no emoji upload or confirm dialogs Cinder can open, so the items in the emoji
 * picker's menu act directly:
 * - "Clone Emoji to <server>" uploads the emoji to the server you have open, when you may create
 *   emojis there (Vencord opens Discord's upload dialog, where you pick the server and name).
 * - "Delete Emoji" asks for a second click within a few seconds instead of a confirm dialog.
 * Not ported: Edit Emoji (Discord's emoji studio), stickers, "Remove From Recents", and the clone
 * items in the message and image menus (Phoenix's message menu does not say which emoji or
 * sticker was clicked).
 */

import { migratePluginSettings, definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { EmojiStore, GuildStore, Menu, PermissionsBits, PermissionStore, RestAPI, SelectedGuildStore, showToast, Toasts, UserStore } from "@webpack/common";

const logger = new Logger("ExpressionManager");

const settings = definePluginSettings({
    editAndDelete: {
        type: OptionType.BOOLEAN,
        description: 'Add a "Delete" option to the expression picker context menu (Edit is not available in Phoenix)',
        default: true,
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

migratePluginSettings("ExpressionManager", "ExpressionCloner", "EmoteCloner");
export default definePlugin({
    name: "ExpressionManager",
    description: "Allows you to clone and delete emojis",
    tags: ["Emotes", "Utility"],
    authors: [Devs.Ven, Devs.Nuckyz, Devs.Kyuuhachi],
    settings,

    contextMenus: {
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
