/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's BetterRoleContext (Devs.Ven, Devs.goodbee, Devs.Nuckyz).
 * Items go in Phoenix's role menu (right-click a role in a profile), which Cinder exposes as
 * "dev-context" with { id }, as Vencord does. "View Role Members" opens a window of Cinder's with
 * the ids Discord answers for the role (GET /guilds/:id/roles/:id/member-ids, what the popout Vencord
 * shows asks for too); a click on a member opens their profile. Names Cinder hasn't seen are looked up
 * over REST for the rows shown, 25 at a time (Discord's popout asks the gateway, which a plugin can't).
 * Not ported: "Edit Role" (Cinder cannot open server settings at a role yet) and the role menu on the
 * member list's role headers (Phoenix has none). The menu takes additions only, so the items go after
 * "Copy Role ID".
 * Like on Vencord, the role menu only exists with Developer Mode on (checked: no menu without it).
 * Vencord turns it on in start(); Cinder cannot change that setting yet, so it is left to the user.
 */

import { definePluginSettings } from "@api/Settings";
import { copyToClipboard } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import { getCurrentGuild, openImageModal, openUserProfile } from "@utils/discord";
import { openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { accountGeneration } from "cinder/stores";
import { Button, GuildMemberStore, GuildRoleStore, Menu, Modal, RestAPI, useEffect, useRef, UserStore, UserUtils, useState } from "@webpack/common";

const settings = definePluginSettings({
    roleIconFileFormat: {
        type: OptionType.SELECT,
        description: "File format to use when viewing role icons",
        options: [
            { label: "png", value: "png", default: true },
            { label: "webp", value: "webp" },
            { label: "jpg", value: "jpg" }
        ]
    }
});

// ---- "View Role Members" ---------------------------------------------------------------------------
const PAGE = 25;
const MOST = 100;   // Discord answers with this many ids at most

const avatarOf = (u: any, id: string) => u?.avatar
    ? `https://cdn.discordapp.com/avatars/${id}/${u.avatar}.png?size=32`
    : `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;

function RoleMembers({ role, guild, ...modalProps }: any) {
    const [ids, setIds] = useState<string[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [shown, setShown] = useState(PAGE);
    const [, setTick] = useState(0);
    const users = useRef(new Map<string, any>());   // looked up over REST (null: Discord doesn't know them)
    const asked = useRef(new Set<string>());
    const open = useRef(true);
    const [gen] = useState(accountGeneration);
    // Answers that come after the window is closed or for an account that is no longer in are dropped.
    const stale = () => !open.current || accountGeneration() !== gen;

    const load = () => {
        setFailed(false);
        RestAPI.get({ url: `/guilds/${guild.id}/roles/${role.id}/member-ids` }).then(
            ({ body }: any) => { if (!stale()) Array.isArray(body) ? setIds(body.map(String)) : setFailed(true); },
            () => { if (!stale()) setFailed(true); }
        );
    };
    useEffect(() => {
        load();
        return () => { open.current = false; };
    }, []);

    const page = (ids ?? []).slice(0, shown);
    const missing = page.filter(id => !UserStore.getUser(id) && !asked.current.has(id));
    useEffect(() => {
        if (!missing.length) return;
        for (const id of missing) asked.current.add(id);
        (async () => {
            for (const id of missing) {
                if (stale()) return;
                const user = await UserUtils.getUser(id).catch(() => null);
                if (stale()) return;
                users.current.set(id, user);
                setTick(t => t + 1);
            }
        })();
    }, [missing.join(",")]);

    const muted = { color: "var(--text-muted)" };
    const count = !ids ? "" : ids.length >= MOST ? ` — the first ${ids.length}` : ` — ${ids.length}`;
    return (
        <Modal {...modalProps} size="sm" title={`${role.name}${count}`} subtitle={guild.name}>
            {failed && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={muted}>Couldn't load the role's members from Discord.</span>
                    <Button size="small" variant="secondary" onClick={load}>Retry</Button>
                </div>
            )}
            {!failed && !ids && <span style={muted}>Loading...</span>}
            {ids && !ids.length && <span style={muted}>Nobody has this role.</span>}
            {page.map(id => {
                const user = UserStore.getUser(id) ?? users.current.get(id);
                const name = GuildMemberStore.getNick(guild.id, id) ?? user?.globalName ?? user?.global_name ?? user?.username
                    ?? (users.current.has(id) ? "Unknown user" : "Loading...");
                return (
                    <div key={id} style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, padding: 4, borderRadius: 4 }} onClick={() => openUserProfile(id)}>
                        <img src={avatarOf(user, id)} width={24} height={24} style={{ borderRadius: "50%" }} />
                        <span style={{ fontSize: 14 }}>{name}</span>
                    </div>
                );
            })}
            {ids && ids.length > shown && <Button size="small" variant="secondary" onClick={() => setShown(n => n + PAGE)}>{`Show more (${ids.length - shown})`}</Button>}
        </Modal>
    );
}

export function buildExtraRoleContextMenuItems(role: any, guild?: any) {
    if (!role) return [];
    return [
        role.colorString && (
            <Menu.MenuItem
                key="vc-copy-role-color"
                id="vc-copy-role-color"
                label="Copy Role Color"
                action={() => copyToClipboard(role.colorString!)}
                icon="PaintPalette"
            />
        ),
        role.icon && (
            <Menu.MenuItem
                key="vc-view-role-icon"
                id="vc-view-role-icon"
                label="View Role Icon"
                action={() => {
                    openImageModal({
                        url: `https://cdn.discordapp.com/role-icons/${role.id}/${role.icon}.${settings.store.roleIconFileFormat}`,
                        height: 128,
                        width: 128
                    });
                }}
                icon="Image"
            />
        ),
        guild && role.id !== guild.id && (   // everyone has the server's own role
            <Menu.MenuItem
                key="vc-view-role-members"
                id="vc-view-role-members"
                label="View Role Members"
                action={() => openModal(props => <RoleMembers {...props} role={role} guild={guild} />, { modalKey: `vc-role-members-${role.id}` })}
                icon="Group"
            />
        )
    ].filter(Boolean);
}

export default definePlugin({
    name: "BetterRoleContext",
    description: "Adds options to copy role color / view role icon / view role members when right clicking roles in the user profile",
    tags: ["Roles", "Utility"],
    authors: [Devs.Ven, Devs.goodbee, Devs.nightmaresan, Devs.Nuckyz],
    uses: ["image.paint"],
    privacy: [],
    security: [],
    settings,

    contextMenus: {
        "dev-context"(children, { id }: { id: string; }) {
            const guild = getCurrentGuild();
            if (!guild) return;

            const role = GuildRoleStore.getRole(guild.id, id);
            if (!role) return;

            children.push(...buildExtraRoleContextMenuItems(role, guild));
        }
    }
});
