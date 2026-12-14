/*
 * Cinder port of Vencord's FriendInvites (Devs.afn, Devs.Dziurwa).
 *
 * Phoenix has no slash commands for Cinder to add to, so Vencord's three commands are message menu
 * items (on any message, as the commands work in any channel): "Friend Invites: Create",
 * "Friend Invites: View" and "Friend Invites: Revoke All". Each one only runs when clicked. They
 * call the same endpoints as Discord's friend invite actions that Vencord uses (POST, GET and
 * DELETE /users/@me/invites) and show the result in a notification instead of a Clyde message:
 * the new link is also copied to the clipboard, and the invite list too.
 */

import { showNotification } from "@api/Notifications";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { Clipboard, Menu, RestAPI } from "@webpack/common";

const logger = new Logger("FriendInvites");

// Vencord shows <t:...:R>, Discord's relative timestamp.
function relative(date: string | null | undefined) {
    if (!date) return "never";
    const ms = Date.parse(date) - Date.now();
    if (Number.isNaN(ms)) return "?";
    const abs = Math.abs(ms);
    const [n, unit] =
        abs >= 86400_000 ? [Math.round(abs / 86400_000), "day"] :
            abs >= 3600_000 ? [Math.round(abs / 3600_000), "hour"] :
                [Math.max(1, Math.round(abs / 60_000)), "minute"];
    const text = `${n} ${unit}${n === 1 ? "" : "s"}`;
    return ms >= 0 ? `in ${text}` : `${text} ago`;
}

function failed(what: string, e: any) {
    logger.error(`${what} failed:`, e?.message ?? e);
    showNotification({ title: "Friend Invites", body: `${what} failed${e?.body?.message ? `: ${e.body.message}` : ""}` });
}

async function createFriendInvite() {
    try {
        const { body: invite } = await RestAPI.post({ url: "/users/@me/invites", body: {} });
        if (!invite?.code) throw new Error("no invite in the response");
        Clipboard.copy(`https://discord.gg/${invite.code}`);
        showNotification({
            title: "Friend invite created (link copied)",
            body: `
                discord.gg/${invite.code} ·
                Expires: ${relative(invite.expires_at)} ·
                Max uses: ${invite.max_uses}
            `.trim().replace(/\s+/g, " ")
        });
    } catch (e) {
        failed("Creating a friend invite", e);
    }
}

async function viewFriendInvites() {
    try {
        const { body } = await RestAPI.get({ url: "/users/@me/invites" });
        const invites: any[] = Array.isArray(body) ? body : [];
        const friendInviteList = invites.map(i =>
            `
            discord.gg/${i.code} ·
            Expires: ${relative(i.expires_at)} ·
            Times used: ${i.uses}/${i.max_uses}
            `.trim().replace(/\s+/g, " ")
        );
        if (friendInviteList.length) Clipboard.copy(friendInviteList.join("\n"));
        showNotification({
            title: friendInviteList.length ? `${friendInviteList.length} friend invite(s) (list copied)` : "Friend Invites",
            body: friendInviteList.join("\n") || "You have no active friend invites!"
        });
    } catch (e) {
        failed("Loading friend invites", e);
    }
}

async function revokeFriendInvites() {
    try {
        await RestAPI.del({ url: "/users/@me/invites" });
        showNotification({ title: "Friend Invites", body: "All friend invites have been revoked." });
    } catch (e) {
        failed("Revoking friend invites", e);
    }
}

export default definePlugin({
    name: "FriendInvites",
    description: "Create and manage friend invite links via slash commands (/create friend invite, /view friend invites, /revoke friend invites).",
    tags: ["Friends", "Commands"],
    authors: [Devs.afn, Devs.Dziurwa],

    contextMenus: {
        message(children) {
            children.push(
                <Menu.MenuItem id="vc-fi" label="Friend Invites">
                    <Menu.MenuItem id="vc-fi-create" label="Create" icon="LinkPlus" action={createFriendInvite} />
                    <Menu.MenuItem id="vc-fi-view" label="View" icon="Link" action={viewFriendInvites} />
                    <Menu.MenuItem id="vc-fi-revoke" label="Revoke All" icon="Trash" color="danger" action={revokeFriendInvites} />
                </Menu.MenuItem>
            );
        },
    },
});
