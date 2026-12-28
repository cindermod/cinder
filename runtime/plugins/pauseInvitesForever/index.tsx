/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's PauseInvitesForever (Devs.Dolfies, Devs.amia).
 *
 * Phoenix has no Security Actions modal for Cinder to add the "Pause Indefinitely." link to, so it
 * is an item in the server's menu, "Pause Invites Indefinitely", shown when Vencord shows the link:
 * invites are not paused yet and you can manage roles there. (On macOS, where Cinder can't add to that
 * menu yet, it is in the message menu.) It asks first and names the server: nobody can join any more
 * until someone turns invites on again. Then, like Vencord, it adds INVITES_DISABLED to the server's
 * features (PATCH /guilds/:id), but it reads the current feature list from Discord first
 * (GET /guilds/:id) rather than from the gateway cache, so a stale list can never turn other features
 * off. The result is shown in a notification. Invites are resumed from Discord's own invite settings,
 * as with Vencord.
 */

import { hasServerMenus } from "@api/ContextMenu";
import { showNotification } from "@api/Notifications";
import { ConfirmModal } from "@components/ConfirmModal";
import { Devs } from "@utils/constants";
import { hasGuildFeature } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { closeModal, hasModalOpen, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { ChannelStore, GuildStore, Menu, PermissionsBits, PermissionStore, RestAPI } from "@webpack/common";

const logger = new Logger("PauseInvitesForever");

function showDisableInvites(guildId: string) {
    const guild = GuildStore.getGuild(guildId);
    if (!guild) return false;

    return (
        !hasGuildFeature(guild, "INVITES_DISABLED") &&
        PermissionStore.can(PermissionsBits.MANAGE_ROLES, guild)
    );
}

const nameOf = (guildId: string) => GuildStore.getGuild(guildId)?.name ?? "this server";

// One question is about one server, and there is only one at a time. A yes counts for the question it was given
// to: cancelling, closing the window, switching the plugin off or asking anew replaces it, and then nothing is
// sent any more, however far it had got.
interface Question { guildId: string, key?: string, at: number, yes?: boolean; }   // key: its window
let question: Question | undefined, asked = 0;
const now = (): number => (globalThis as any).__native.now();
const holds = (q: Question) => question === q && showDisableInvites(q.guildId);
function drop(q = question) {
    if (!q || question !== q) return;
    question = undefined;
    if (q.key) closeModal(q.key);
}

async function disableInvites(q: Question) {
    const { guildId } = q, name = nameOf(guildId);
    if (!holds(q) || q.yes) return;
    q.yes = true;
    q.at = now();
    try {
        const { body: guild } = await RestAPI.get({ url: `/guilds/${guildId}` });
        if (!holds(q)) return;
        if (!Array.isArray(guild?.features) || guild.features.some((f: any) => typeof f !== "string"))
            throw new Error("Discord did not return the server's features");
        if (guild.features.includes("INVITES_DISABLED")) {
            showNotification({ title: name, body: "Invites are already paused" });
            return;
        }
        const features = [...guild.features, "INVITES_DISABLED"];
        await RestAPI.patch({
            url: `/guilds/${guildId}`,
            body: { features },
        });
        showNotification({ title: name, body: "Invites paused indefinitely" });
    } catch (e: any) {
        logger.error("Pausing invites failed:", e);
        showNotification({ title: name, body: `Could not pause invites${e?.body?.message ? `: ${e.body.message}` : ""}` });
    }
}

// Where Cinder can't open a window (macOS for now), the item has to be chosen twice for the same server: the
// first time only says so. A double click counts as one, and choosing it for another server starts over.
const DOUBLE_CLICK = 1000, AGAIN = 30_000;   // ms

function ask(guildId: string) {
    const name = nameOf(guildId), before = question;
    if (before?.guildId === guildId && before.key && hasModalOpen(before.key)) return;   // it is being asked
    const q: Question = { guildId, key: `pause-invites-${++asked}`, at: now() };
    openModal(({ onClose, ...props }) => (
        <ConfirmModal
            {...props}
            onClose={() => { drop(q); onClose(); }}
            title="Pause invites"
            subtitle={`Pause all invites to "${name}"? Nobody can join with an invite until they are turned on again in Discord's own server settings.`}
            confirmText="Pause Invites"
            cancelWhileConfirming   // disableInvites asks Discord first, and stops when the question is gone
            onConfirm={() => disableInvites(q)}
        />
    ), { modalKey: q.key, onCloseCallback: () => drop(q) });
    if (hasModalOpen(q.key!)) {
        drop();
        question = q;
        return;
    }
    if (before?.guildId === guildId && !before.key) {
        const ago = now() - before.at;
        if (ago < DOUBLE_CLICK) return;
        if (ago < AGAIN && !before.yes) return void disableInvites(before);
    }
    drop();
    question = { guildId, at: now() };
    showNotification({ title: name, body: "Choose \"Pause Invites Indefinitely\" again within 30 seconds to pause all invites to this server." });
}

function addItem(children: any[], guildId?: string) {
    if (!guildId || !showDisableInvites(guildId)) return;
    children.push(
        <Menu.MenuItem
            id="vc-pause-invites"
            label="Pause Invites Indefinitely"
            icon="Pause"
            color="danger"
            freshMessageAction
            freshNavAction action={() => ask(guildId)}
        />
    );
}

export default definePlugin({
    name: "PauseInvitesForever",
    searchTerms: ["DisableInvitesForever"],
    description: "Brings back the option to pause invites indefinitely that stupit Discord removed.",
    tags: ["Servers"],
    authors: [Devs.Dolfies, Devs.amia],
    privacy: [],
    security: [],

    contextMenus: {
        "guild-context"(children, { guild }) { addItem(children, guild?.id); },
        message(children, { message }) {
            if (!hasServerMenus()) addItem(children, message?.channel_id && ChannelStore.getChannel(message.channel_id)?.guild_id);
        },
    },

    stop() {
        drop();
    },
});
