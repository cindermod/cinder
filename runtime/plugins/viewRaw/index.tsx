/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ViewRaw (Devs.KingFish, Devs.Ven, Devs.rad, Devs.ImLvna).
 * "View Raw" opens Vencord's modal (content and data, each with a Copy button) from the server,
 * channel, thread, group DM, user, role (dev menu) and message menus. Phoenix has no message popover
 * for plugins yet, so the message menu always has "View Raw" and also "Copy Raw", the popover button's
 * other click. So Vencord's settings for the button's clicks (clickMethod) and for the menu entry
 * (messageContextMenu) aren't here.
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { CodeBlock } from "@components/CodeBlock";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { copyWithToast } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import { getCurrentGuild } from "@utils/discord";
import { classes } from "@utils/misc";
import definePlugin, { OptionType } from "@utils/types";
import { GuildRoleStore, Menu, Modal, openModal, showToast } from "@webpack/common";

const settings = definePluginSettings({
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
        const isMessage = name === "Message";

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

        // The popover button's other click (Copy Raw), while Phoenix has no message popover.
        if (isMessage && typeof value.content === "string")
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
        "message": MakeContextCallback("Message"),
    },
});
