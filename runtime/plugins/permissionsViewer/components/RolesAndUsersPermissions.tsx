/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Vencord: src/plugins/permissionsViewer/components/RolesAndUsersPermissions.tsx, on Cinder's
 * element trees: the list (roles, members, the owner) on the left, the selected one's allowed and
 * denied permissions on the right.
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import { copyToClipboard } from "@utils/clipboard";
import { getUniqueUsername, openImageModal } from "@utils/discord";
import { ContextMenuApi, GuildRoleStore, Menu, Modal, openModal, PermissionsBits, UserStore, useState } from "@webpack/common";

import { PermissionOverwriteType } from "..";

// Discord's permission titles (Vencord reads them from Discord's permission spec map), in the order of its own list of
// permissions, which is the order Vencord shows them in. A newer permission without a title comes last.
const TITLES: Record<string, string> = {
    CREATE_INSTANT_INVITE: "Create Invite", KICK_MEMBERS: "Kick, Approve, and Reject Members", BAN_MEMBERS: "Ban Members",
    ADMINISTRATOR: "Administrator", MANAGE_CHANNELS: "Manage Channels", MANAGE_GUILD: "Manage Server",
    CHANGE_NICKNAME: "Change Nickname", MANAGE_NICKNAMES: "Manage Nicknames", MANAGE_ROLES: "Manage Roles",
    MANAGE_WEBHOOKS: "Manage Webhooks", MANAGE_GUILD_EXPRESSIONS: "Manage Expressions",
    CREATE_GUILD_EXPRESSIONS: "Create Expressions", VIEW_AUDIT_LOG: "View Audit Log", VIEW_CHANNEL: "View Channels",
    VIEW_GUILD_ANALYTICS: "View Server Insights", VIEW_CREATOR_MONETIZATION_ANALYTICS: "View Server Subscription Insights",
    MODERATE_MEMBERS: "Timeout Members", USE_EMBEDDED_ACTIVITIES: "Use Activities", USE_EXTERNAL_APPS: "Use External Apps",
    SEND_MESSAGES: "Send Messages and Create Posts", SEND_TTS_MESSAGES: "Send Text-to-Speech Messages",
    MANAGE_MESSAGES: "Manage Messages", EMBED_LINKS: "Embed Links", ATTACH_FILES: "Attach Files",
    READ_MESSAGE_HISTORY: "Read Message History", MENTION_EVERYONE: "Mention @everyone, @here, and All Roles",
    USE_EXTERNAL_EMOJIS: "Use External Emoji", ADD_REACTIONS: "Add Reactions",
    USE_APPLICATION_COMMANDS: "Use Application Commands", MANAGE_THREADS: "Manage Threads and Posts",
    CREATE_PUBLIC_THREADS: "Create Public Threads", CREATE_PRIVATE_THREADS: "Create Private Threads",
    USE_EXTERNAL_STICKERS: "Use External Stickers", SEND_MESSAGES_IN_THREADS: "Send Messages in Threads and Posts",
    SEND_VOICE_MESSAGES: "Send Voice Messages", SEND_POLLS: "Create Polls", PIN_MESSAGES: "Pin Messages",
    BYPASS_SLOWMODE: "Bypass Slowmode", MANAGE_OFFICIAL_MESSAGES: "Manage Official Messages", CONNECT: "Connect",
    SPEAK: "Speak", MUTE_MEMBERS: "Mute Members", DEAFEN_MEMBERS: "Deafen Members", MOVE_MEMBERS: "Move Members",
    USE_VAD: "Use Voice Activity", PRIORITY_SPEAKER: "Priority Speaker", STREAM: "Video", USE_SOUNDBOARD: "Use Soundboard",
    USE_EXTERNAL_SOUNDS: "Use External Sounds", SET_VOICE_CHANNEL_STATUS: "Set Voice Channel Status",
    REQUEST_TO_SPEAK: "Request to Speak", MANAGE_EVENTS: "Manage Events", CREATE_EVENTS: "Create Events",
};
const PERMISSIONS = Object.keys({ ...TITLES, ...PermissionsBits })
    .filter(name => name in PermissionsBits)
    .map(name => [name, (PermissionsBits as Record<string, bigint>)[name]] as const);

// What each allows, in Cinder's own words: Discord's explanations aren't within reach.
const EXPLANATIONS: Record<string, string> = {
    CREATE_INSTANT_INVITE: "Invite new people to the server.",
    KICK_MEMBERS: "Remove members from the server. They can come back with a new invite.",
    BAN_MEMBERS: "Remove members for good, and see and undo bans.",
    ADMINISTRATOR: "Has every permission and gets past every channel's own rules. Give it with care.",
    MANAGE_CHANNELS: "Create, edit and delete channels.",
    MANAGE_GUILD: "Change the server's name and settings, see its invites and add apps.",
    ADD_REACTIONS: "Add new reactions to a message. Without it, members can still use reactions that are there.",
    VIEW_AUDIT_LOG: "See who changed what in the server.",
    PRIORITY_SPEAKER: "Be heard more easily: others get quieter while this member talks with the priority key.",
    STREAM: "Share video, the screen or a game in voice channels.",
    VIEW_CHANNEL: "See channels, except private ones.",
    SEND_MESSAGES: "Send messages in text channels, and create posts in forums.",
    SEND_TTS_MESSAGES: "Send messages that are read aloud to everyone looking at the channel.",
    MANAGE_MESSAGES: "Delete other members' messages and remove their link previews.",
    EMBED_LINKS: "Show previews of the links this member posts.",
    ATTACH_FILES: "Upload files and media.",
    READ_MESSAGE_HISTORY: "Read messages sent earlier.",
    MENTION_EVERYONE: "Notify everyone with @everyone and @here, and mention every role.",
    USE_EXTERNAL_EMOJIS: "Use emoji from other servers. Needs Nitro.",
    VIEW_GUILD_ANALYTICS: "See the server's statistics.",
    CONNECT: "Join voice channels and hear others.",
    SPEAK: "Talk in voice channels.",
    MUTE_MEMBERS: "Mute other members in voice channels for everyone.",
    DEAFEN_MEMBERS: "Keep other members from hearing or talking in voice channels.",
    MOVE_MEMBERS: "Move members to another voice channel or disconnect them.",
    USE_VAD: "Talk without holding a key. Without it, push-to-talk is needed.",
    CHANGE_NICKNAME: "Change the own nickname in this server.",
    MANAGE_NICKNAMES: "Change other members' nicknames.",
    MANAGE_ROLES: "Create, edit and give roles below their own highest one.",
    MANAGE_WEBHOOKS: "Create, edit and delete webhooks, which post messages from other apps.",
    MANAGE_GUILD_EXPRESSIONS: "Edit and remove the server's emoji, stickers and sounds.",
    USE_APPLICATION_COMMANDS: "Use the commands of apps.",
    REQUEST_TO_SPEAK: "Ask to speak in stage channels.",
    MANAGE_EVENTS: "Edit and cancel events.",
    MANAGE_THREADS: "Rename, close and delete threads, and see private ones.",
    CREATE_PUBLIC_THREADS: "Create threads that everyone in the channel can see.",
    CREATE_PRIVATE_THREADS: "Create threads that only invited members can see.",
    USE_EXTERNAL_STICKERS: "Use stickers from other servers. Needs Nitro.",
    SEND_MESSAGES_IN_THREADS: "Send messages in threads and forum posts.",
    USE_EMBEDDED_ACTIVITIES: "Use Activities.",
    MODERATE_MEMBERS: "Time members out, so that they can't write, react or talk for a while.",
    VIEW_CREATOR_MONETIZATION_ANALYTICS: "See the statistics of server subscriptions.",
    USE_SOUNDBOARD: "Play sounds from the server's soundboard.",
    CREATE_GUILD_EXPRESSIONS: "Add emoji, stickers and sounds, and edit or remove their own.",
    CREATE_EVENTS: "Create events, and edit or cancel their own.",
    USE_EXTERNAL_SOUNDS: "Play soundboard sounds from other servers. Needs Nitro.",
    SEND_VOICE_MESSAGES: "Send voice messages.",
    SET_VOICE_CHANNEL_STATUS: "Set and edit the status of voice channels.",
    SEND_POLLS: "Create polls.",
    USE_EXTERNAL_APPS: "Let apps this member added to their account answer where everyone can see it. Without it, only the member sees the answer.",
    PIN_MESSAGES: "Pin and unpin messages.",
    BYPASS_SLOWMODE: "Send messages without waiting for slowmode.",
};

function roleColor(role: any) {
    if (role?.colorString) return role.colorString;
    return role?.color ? "#" + Number(role.color).toString(16).padStart(6, "0") : "#80848e";
}

function RolesAndUsersPermissionsComponent({ permissions, guild, modalProps, header }: { permissions: any[]; guild: any; modalProps: any; header: string; }) {
    const [selectedItemIndex, selectItem] = useState(0);
    const selectedItem = permissions[selectedItemIndex];
    // Vencord shows the explanation in a tooltip. Cinder's has one line, too short for these.
    const [explained, explain] = useState<string | null>(null);

    const roles = GuildRoleStore.getRolesSnapshot(guild.id);

    return (
        <Modal
            {...modalProps}
            size="xl"
            title={`${header} Permissions`}
        >
            {!selectedItem && (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", padding: 24 }}>
                    <Paragraph size="lg">No permissions to display!</Paragraph>
                </div>
            )}

            {selectedItem && (
                <div style={{ display: "flex", flexDirection: "row", alignItems: "stretch", gap: 8 }}>
                    <div style={{ display: "flex", flexDirection: "column", width: 200, flexShrink: 0, maxHeight: 460, overflowY: "auto", gap: 2 }}>
                        {permissions.map((permission, index) => {
                            const user = UserStore.getUser(permission.id ?? "");
                            const role = roles[permission.id ?? ""];
                            const active = selectedItemIndex === index;

                            return (
                                <div
                                    key={index}
                                    style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 4, background: active ? "var(--interactive-background-selected, #404249)" : undefined }}
                                    onClick={() => selectItem(index)}
                                    onContextMenu={(e: any) => {
                                        if (permission.type === PermissionOverwriteType.ROLE)
                                            ContextMenuApi.openContextMenu(e, () => <RoleContextMenu role={role} roleId={permission.id!} />);
                                        else if (permission.type === PermissionOverwriteType.MEMBER)
                                            ContextMenuApi.openContextMenu(e, () => <UserContextMenu userId={permission.id!} />);
                                    }}
                                >
                                    {(permission.type === PermissionOverwriteType.ROLE || permission.type === PermissionOverwriteType.OWNER) && (
                                        <span style={{ color: roleColor(role) }}>●</span>
                                    )}
                                    {permission.type === PermissionOverwriteType.ROLE && role?.icon && (
                                        <img
                                            src={`https://cdn.discordapp.com/role-icons/${role.id}/${role.icon}.png?size=24&quality=lossless`}
                                            style={{ width: 20, height: 20 }}
                                        />
                                    )}
                                    {permission.type === PermissionOverwriteType.ROLE && !role?.icon && role?.unicode_emoji && (
                                        <span>{role.unicode_emoji}</span>
                                    )}
                                    {permission.type === PermissionOverwriteType.MEMBER && user != null && (
                                        <img
                                            src={user.getAvatarURL(void 0, 32, false)}
                                            style={{ width: 20, height: 20, borderRadius: "50%" }}
                                        />
                                    )}
                                    <span style={{ color: active ? "var(--interactive-text-active, #ffffff)" : "var(--interactive-normal)" }}>
                                        {
                                            permission.type === PermissionOverwriteType.ROLE
                                                ? (permission.id === guild.id ? "@everyone" : role?.name ?? permission.name ?? "Unknown Role")
                                                : permission.type === PermissionOverwriteType.MEMBER
                                                    ? (user?.username ? getUniqueUsername(user) : user?.globalName ?? user?.global_name ?? "Unknown User")
                                                    : "@owner 👑"
                                        }
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                    <div style={{ width: 1, background: "var(--background-modifier-accent)" }} />
                    <div style={{ display: "flex", flexDirection: "column", width: 700, maxHeight: 460, overflowY: "auto" }}>
                        {PERMISSIONS.map(([name, bit]) => {
                            const overrideType = (() => {
                                const { permissions, overwriteAllow, overwriteDeny } = selectedItem;

                                if (permissions != null)
                                    return (permissions & bit) === bit
                                        ? "allowed"
                                        : "denied";

                                if (overwriteAllow && (overwriteAllow & bit) === bit)
                                    return "allowed";
                                if (overwriteDeny && (overwriteDeny & bit) === bit)
                                    return "denied";

                                return "default";
                            })();

                            if (overrideType === "default") return null;

                            return (
                                <div key={name} style={{ display: "flex", flexDirection: "column", flexShrink: 0 }}>
                                <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 10, padding: "9px 8px" }}>
                                    {overrideType === "allowed"
                                        ? <span style={{ color: "#23a55a", fontWeight: 700 }}>✓</span>
                                        : <span style={{ color: "#f23f43", fontWeight: 700 }}>✕</span>}
                                    <div style={{ width: "100%" }}><Paragraph size="md">{TITLES[name] ?? name}</Paragraph></div>
                                    {EXPLANATIONS[name] && (
                                        <div aria-label={`What ${TITLES[name]} allows`} style={{ color: "var(--interactive-normal)", padding: "0 4px", flexShrink: 0 }}
                                            onClick={() => explain(explained === name ? null : name)}><span>ⓘ</span></div>
                                    )}
                                </div>
                                {explained === name && (
                                    <div style={{ padding: "0 8px 8px 34px" }}>
                                        <Paragraph size="sm" style={{ color: "var(--text-muted, #949ba4)" }}>{EXPLANATIONS[name]}</Paragraph>
                                    </div>
                                )}
                                    <div style={{ height: 1, background: "var(--background-modifier-accent)" }} />
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </Modal>
    );
}

const RolesAndUsersPermissions = ErrorBoundary.wrap(RolesAndUsersPermissionsComponent);

export default function openRolesAndUsersPermissionsModal(permissions: any[], guild: any, header: string) {
    // Vencord sorts the list by type in an effect (roles, then members, then the owner); sorted here
    // before the first render. The sort is stable, so roles keep their order.
    permissions.sort((a, b) => a.type - b.type);
    return openModal(modalProps => (
        <RolesAndUsersPermissions
            modalProps={modalProps}
            permissions={permissions}
            guild={guild}
            header={header}
        />
    ));
}

// Vencord's menus for a row (right-click). The role menu has BetterRoleContext's extra items (Copy
// Role Color, View Role Icon) inline; "View As Role" (unsafeViewAsRole) is not ported.
function RoleContextMenu({ role, roleId }: { role: any; roleId: string; }) {
    return (
        <Menu.Menu navId="vc-permviewer-role-context-menu" onClose={() => { }} aria-label="Role Options">
            {role?.colorString && <Menu.MenuItem id="vc-copy-role-color" label="Copy Role Color" freshNavAction action={() => copyToClipboard(role.colorString)} />}
            {role?.icon && (
                <Menu.MenuItem id="vc-view-role-icon" label="View Role Icon" freshNavAction action={() => openImageModal({
                    url: `https://cdn.discordapp.com/role-icons/${role.id}/${role.icon}.png`, height: 128, width: 128,
                })} />
            )}
            <Menu.MenuItem id="vc-permviewer-copy-role-id" label="Copy Role ID" freshNavAction action={() => copyToClipboard(roleId)} />
        </Menu.Menu>
    );
}

function UserContextMenu({ userId }: { userId: string; }) {
    return (
        <Menu.Menu navId="vc-permviewer-user-context-menu" onClose={() => { }} aria-label="User Options">
            <Menu.MenuItem id="vc-permviewer-copy-user-id" label="Copy User ID" freshNavAction action={() => copyToClipboard(userId)} />
        </Menu.Menu>
    );
}
