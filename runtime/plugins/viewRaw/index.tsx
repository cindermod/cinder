/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ViewRaw (Devs.KingFish, Devs.Ven, Devs.rad, Devs.ImLvna).
 * "View Raw" opens Vencord's modal (content and data, each with a Copy button) from the button over a message
 * and the server, channel, thread, group DM, user and role (dev menu) menus, and a profile's "..." menu. Where the bar over a message takes no
 * plugin buttons (@api/MessagePopover), the message menu always has "View Raw" and also "Copy Raw", the button's
 * other click, and the two settings for them aren't shown.
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { messagePopoverWorks } from "@api/MessagePopover";
import { definePluginSettings } from "@api/Settings";
import { CodeBlock } from "@components/CodeBlock";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { copyWithToast } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import { fetchUserProfile, getCurrentGuild } from "@utils/discord";
import { classes } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { GuildRoleStore, Menu, Modal, openModal, showToast } from "@webpack/common";

const CopyRawIcon = ({ height = 20, width = 20, className }: { height?: number | string; width?: number | string; className?: string; }) => (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" width={width} height={height} className={className}>
        <path d="M12.9297 3.25007C12.7343 3.05261 12.4154 3.05226 12.2196 3.24928L11.5746 3.89824C11.3811 4.09297 11.3808 4.40733 11.5739 4.60245L16.5685 9.64824C16.7614 9.84309 16.7614 10.1569 16.5685 10.3517L11.5739 15.3975C11.3808 15.5927 11.3811 15.907 11.5746 16.1017L12.2196 16.7507C12.4154 16.9477 12.7343 16.9474 12.9297 16.7499L19.2604 10.3517C19.4532 10.1568 19.4532 9.84314 19.2604 9.64832L12.9297 3.25007Z" />
        <path d="M8.42616 4.60245C8.6193 4.40733 8.61898 4.09297 8.42545 3.89824L7.78047 3.24928C7.58466 3.05226 7.26578 3.05261 7.07041 3.25007L0.739669 9.64832C0.5469 9.84314 0.546901 10.1568 0.739669 10.3517L7.07041 16.7499C7.26578 16.9474 7.58465 16.9477 7.78047 16.7507L8.42545 16.1017C8.61898 15.907 8.6193 15.5927 8.42616 15.3975L3.43155 10.3517C3.23869 10.1569 3.23869 9.84309 3.43155 9.64824L8.42616 4.60245Z" />
    </svg>
);

const settings = definePluginSettings({
    clickMethod: {
        description: "Change the button to view the raw content/data of any message.",
        type: OptionType.SELECT,
        options: [
            { label: "Left Click to view the raw content.", value: "Left", default: true },
            { label: "Right click to view the raw content.", value: "Right" },
        ],
        hidden: () => !messagePopoverWorks(),
    },
    messageContextMenu: {
        description: "Show in message context menu",
        type: OptionType.BOOLEAN,
        default: false,
        hidden: () => !messagePopoverWorks(),
    },
    sortKeys: {
        description: "Alphabetically sort the keys of the raw data.",
        type: OptionType.BOOLEAN,
        default: true,
    },
    stripSensitiveData: {
        description: "Remove sensitive data from the raw data, such as your email and phone number.",
        type: OptionType.BOOLEAN,
        default: true,
    },
});

function cloneObject<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj));
}

function sortObject<T>(obj: T): T {
    if (!settings.store.sortKeys) return obj;
    if (Array.isArray(obj)) return obj.map(sortObject) as T;
    if (obj !== null && typeof obj === "object") {
        return Object.fromEntries(
            Object.entries(obj)
                .sort(([k1], [k2]) => k1.localeCompare(k2))
                .map(([key, value]) => [key, sortObject(value)])
        ) as T;
    }
    return obj;
}

const deleteProperties = (obj: any, keys: string[]) => obj && keys.forEach(key => delete obj[key]);

function redactUser(data: any) {
    if (settings.store.stripSensitiveData)
        deleteProperties(data, ["email", "phone", "storeCountry", "personalConnectionId",
            // Phoenix's records keep Discord's own (snake_case) names as well
            "store_country", "personal_connection_id"]);
    return data;
}

// Cinder's records have the server's ID under both names; Discord's own is guild_id.
function cleanChannel(channel: any) {
    channel = cloneObject(channel);
    if ("guild_id" in channel) delete channel.guildId;
    return channel;
}

function cleanMessage(msg: any) {
    msg = cloneObject(msg);
    redactUser(msg.author);
    // message logger and Cinder store additions
    deleteProperties(msg, ["editHistory", "deleted", "firstEditTimestamp", "channelId", "editedTimestamp"]);
    deleteProperties(msg.author, ["globalName", "avatarDecorationData", "displayNameStyles", "nameplate", "primaryGuild", "tag"]);
    msg.attachments?.forEach(a => delete a.deleted);
    return msg;
}

function openViewRawModal(data: object, type: string, msgContent?: string) {
    const json = JSON.stringify(sortObject(data), null, 4);

    openModal(props => (
        <ErrorBoundary>
            <Modal
                {...props}
                title={`Raw ${type} Data`}
                size="xl"
                actions={[
                    {
                        text: `Copy ${type} Data`,
                        variant: "secondary",
                        onClick: () => copyWithToast(json, `${type} data copied to clipboard!`)
                    },
                    msgContent && {
                        text: "Copy Raw Content",
                        variant: "secondary",
                        onClick: () => copyWithToast(msgContent, "Content copied to clipboard!")
                    }
                ].filter(Boolean)}
            >
                {!!msgContent && (
                    <>
                        <Heading className={Margins.bottom8}>Message Content</Heading>
                        <CodeBlock className="vc-viewRaw-codeBlock" content={msgContent} lang="" />
                        <Heading className={classes(Margins.top16, Margins.bottom8)}>Message Data</Heading>
                    </>
                )}
                <CodeBlock className="vc-viewRaw-codeBlock" content={json} lang="json" />
            </Modal>
        </ErrorBoundary>
    ));
}

const openViewRawModalMessage = (msg: any) => openViewRawModal(cleanMessage(msg), "Message", msg.content);

const copyMessage = (msg: any) => {
    const message = msg.message_snapshots?.[0]?.message ?? msg;
    if (!message.content) return showToast({ text: "Can't copy empty message.", variant: "critical" });
    copyWithToast(message.content);
};

function MakeContextCallback(name: "Guild" | "User" | "Channel" | "Message") {
    return (children: any[], props: any) => {
        const value = props[name.toLowerCase()];
        if (!value?.id) return;
        const isMessage = name === "Message", button = isMessage && messagePopoverWorks();
        if (button && !settings.store.messageContextMenu) return;

        const id = `vc-view-${name.toLowerCase()}-raw`;
        const action = isMessage
            ? () => openViewRawModalMessage(value)
            : name === "User"
                ? () => openViewRawModal(redactUser(cloneObject(value)), name)
                : () => openViewRawModal(name === "Channel" ? cleanChannel(value) : cloneObject(value), name);

        const devContainer = findGroupChildrenByChildId(isMessage ? "copy-id" : `devmode-copy-id-${value.id}`, children);
        const group = devContainer ?? children;
        const item = <Menu.MenuItem id={id} label="View Raw" freshMessageAction={isMessage} freshNavAction={!isMessage} action={action} icon="AngleBrackets" />;
        if (group === children) group.splice(Math.max(0, group.length - 1), 0, item);
        else group.push(item);

        // The button's other click (Copy Raw), where there is no button.
        if (isMessage && !button && typeof value.content === "string")
            group.push(<Menu.MenuItem id="vc-copy-raw-content" label="Copy Raw" icon="Copy" freshMessageAction action={() => copyMessage(value)} />);
    };
}

const devContextCallback = (children: any[], { id }: { id: string; }) => {
    const guild = getCurrentGuild();
    if (!guild) return;

    const role = GuildRoleStore.getRole(guild.id, id);
    if (!role) return;

    children.push(
        <Menu.MenuItem id="vc-view-role-raw" label="View Raw" icon="AngleBrackets"
            action={() => openViewRawModal(cloneObject(role), "Role")} />
    );
};

// Vencord shows the profile Discord has loaded. Phoenix keeps that one to itself, so it is asked for once more.
async function viewProfile(user: any, guildId?: string) {
    const profile = await fetchUserProfile(user.id, guildId ? { guild_id: guildId } : undefined, { clicked: true });
    if (profile) openViewRawModal(cloneObject(profile), "Profile");
    else showToast({ text: "Couldn't load this profile.", variant: "critical" });
}

const profileCallback = (children: any[], { user, guildId }: any) => {
    if (user?.id) children.push(<Menu.MenuItem id="vc-view-profile-raw" label="View Raw" freshNavAction action={() => viewProfile(user, guildId)} icon="AngleBrackets" />);
};

export default definePlugin({
    name: "ViewRaw",
    description: "Copy and view the raw content/data of any message, channel or guild",
    authors: [Devs.KingFish, Devs.Ven, Devs.rad, Devs.ImLvna],
    privacy: [],
    security: [],
    tags: ["Chat", "Developers"],
    settings,

    contextMenus: {
        "guild-context": MakeContextCallback("Guild"),
        "channel-context": MakeContextCallback("Channel"),
        "thread-context": MakeContextCallback("Channel"),
        "gdm-context": MakeContextCallback("Channel"),
        "user-context": MakeContextCallback("User"),
        "dev-context": devContextCallback,
        "user-profile-actions": profileCallback,
        "message": MakeContextCallback("Message"),
    },

    messagePopoverButton: {
        icon: CopyRawIcon,
        render(msg) {
            const copyFirst = settings.store.clickMethod === "Right";
            const view = () => openViewRawModalMessage(msg), copy = () => copyMessage(msg);
            return {
                label: copyFirst ? "Copy Raw (Left Click) / View Raw (Right Click)" : "View Raw (Left Click) / Copy Raw (Right Click)",
                icon: CopyRawIcon,
                onClick: copyFirst ? copy : view,
                onContextMenu: copyFirst ? view : copy,
            };
        },
    },
});
