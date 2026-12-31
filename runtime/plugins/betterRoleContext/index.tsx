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
import { closeModal, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { onAccountsChange } from "cinder/accounts";
import { accountCertain, currentLogin, onLoginLost } from "cinder/stores";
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

let active: { key: string; guild: string; role: string; } | undefined;
let unsubscribe: (() => void) | undefined;
let revision = 0;

function reset() {
    revision++;
    const old = active;
    active = undefined;
    if (old) closeModal(old.key);
}

function RoleMembers({ role, guild, current, ...modalProps }: any) {
    const [ids, setIds] = useState<string[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [shown, setShown] = useState(PAGE);
    const [, setTick] = useState(0);
    const users = useRef(new Map<string, any>());   // looked up over REST (null: Discord doesn't know them)
    const asked = useRef(new Set<string>());
    const open = useRef(true);
    const requested = useRef(false);

    // Answers that come after the window is closed or for an account that is no longer in are dropped.
    const stale = () => !open.current || !current();

    const load = async () => {
        if (stale() || requested.current) return;
        requested.current = true;
        setFailed(false);
        try {
            const { body } = await RestAPI.get({ url: `/guilds/${guild.id}/roles/${role.id}/member-ids` });
            if (stale()) return;
            if (Array.isArray(body) && body.length <= MOST && body.every(id => typeof id === "string" && /^[0-9]{1,20}$/.test(id))) {
                setIds([...new Set<string>(body)]);
                return;
            }
        } catch {
            if (stale()) return;
        }
        requested.current = false;
        setFailed(true);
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

    if (stale()) return null;
    const close = () => {
        open.current = false;
        modalProps.onClose();
    };
    const muted = { color: "var(--text-muted)" };
    const count = !ids ? "" : ids.length >= MOST ? ` — the first ${ids.length}` : ` — ${ids.length}`;
    return (
        <Modal {...modalProps} onClose={close} size="sm" title={`${role.name}${count}`} subtitle={guild.name}>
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
                    <div key={id} hoverBackground="var(--background-modifier-hover, #3f4147)" style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, padding: 4, borderRadius: 4 }} onClick={() => { if (!stale()) openUserProfile(id); }}>
                        <img src={avatarOf(user, id)} width={24} height={24} style={{ borderRadius: "50%" }} />
                        <span style={{ fontSize: 14 }}>{name}</span>
                    </div>
                );
            })}
            {ids && ids.length > shown && <Button size="small" variant="secondary" onClick={() => { if (!stale()) setShown(n => n + PAGE); }}>{`Show more (${ids.length - shown})`}</Button>}
        </Modal>
    );
}

export function buildExtraRoleContextMenuItems(role: any, guild?: any) {
    if (!role || !guild || !accountCertain()) return [];
    const before = revision, login = currentLogin();
    const current = () => before === revision && accountCertain() && currentLogin() === login
        && getCurrentGuild()?.id === guild.id && !!GuildRoleStore.getRole(guild.id, role.id);
    return [
        role.colorString && (
            <Menu.MenuItem
                key="vc-copy-role-color"
                id="vc-copy-role-color"
                label="Copy Role Color"
                action={() => {
                    const color = current() && GuildRoleStore.getRole(guild.id, role.id)?.colorString;
                    if (color) copyToClipboard(color);
                }}
                icon="PaintPalette"
            />
        ),
        role.icon && (
            <Menu.MenuItem
                key="vc-view-role-icon"
                id="vc-view-role-icon"
                label="View Role Icon"
                action={() => {
                    const icon = current() && GuildRoleStore.getRole(guild.id, role.id)?.icon;
                    if (!icon) return;
                    openImageModal({
                        url: `https://cdn.discordapp.com/role-icons/${role.id}/${icon}.${settings.store.roleIconFileFormat}`,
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
                action={() => {
                    if (!current()) return;
                    const old = active;
                    const list = active = { key: "", guild: guild.id, role: role.id };
                    if (old) closeModal(old.key);
                    const visible = () => active === list && current();
                    list.key = openModal(props => <RoleMembers {...props} role={role} guild={guild} current={visible} />, {
                        onCloseCallback: () => { if (active === list) active = undefined; }
                    });
                }}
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

    start() {
        const accounts = onAccountsChange(() => { if (!accountCertain()) reset(); });
        const lost = onLoginLost(reset);
        unsubscribe = () => { accounts(); lost(); };
    },
    stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        reset();
    },
    flux: {
        READY: reset,
        RESUMED: reset,
        LOGOUT: reset,
        CHANNEL_SELECT() { if (active && getCurrentGuild()?.id !== active.guild) reset(); },
        GUILD_DELETE({ guild }: any) { if (active && guild?.id === active.guild) reset(); },
        GUILD_ROLE_DELETE({ guildId, roleId }: any) { if (active && active.guild === guildId && active.role === roleId) reset(); },
    },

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
