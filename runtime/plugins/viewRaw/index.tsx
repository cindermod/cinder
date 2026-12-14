/*
 * Cinder port of Vencord's ViewRaw (Devs.KingFish, Devs.Ven, Devs.rad, Devs.ImLvna).
 * Phoenix has no modals or message popover, so the message menu gets "Copy Raw Content" and
 * "Copy Raw Data" (the two buttons of Vencord's modal), and the server, channel, group DM and user
 * menus get "Copy Raw Data" where Vencord has "View Raw".
 */

import { findGroupChildrenByChildId } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import { copyWithToast } from "@utils/clipboard";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Menu } from "@webpack/common";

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
        deleteProperties(data, ["email", "phone", "storeCountry", "personalConnectionId"]);
    return data;
}

function cleanMessage(msg: any) {
    msg = cloneObject(msg);
    redactUser(msg.author);
    // message logger and Cinder store additions
    deleteProperties(msg, ["editHistory", "deleted", "firstEditTimestamp", "channelId", "editedTimestamp"]);
    deleteProperties(msg.author, ["globalName", "avatarDecorationData", "tag"]);
    msg.attachments?.forEach(a => delete a.deleted);
    return msg;
}

// Vencord's MakeContextCallback, with the modal's "Copy Raw Data" as the action.
function copyRawCallback(name: "Guild" | "Channel" | "User") {
    return (children: any[], props: any) => {
        const value = props[name.toLowerCase()];
        if (!value?.id) return;
        const data = name === "User" ? redactUser(cloneObject(value)) : cloneObject(value);
        children.push(
            <Menu.MenuItem id={`vc-view-${name.toLowerCase()}-raw`} label="Copy Raw Data" icon="QrCode"
                action={() => copyWithToast(JSON.stringify(sortObject(data), null, 4), `${name} data copied to clipboard!`)} />
        );
    };
}

export default definePlugin({
    name: "ViewRaw",
    description: "Copy and view the raw content/data of any message, channel or guild",
    authors: [Devs.KingFish, Devs.Ven, Devs.rad, Devs.ImLvna],
    settings,

    contextMenus: {
        "guild-context": copyRawCallback("Guild"),
        "channel-context": copyRawCallback("Channel"),
        "thread-context": copyRawCallback("Channel"),
        "gdm-context": copyRawCallback("Channel"),
        "user-context": copyRawCallback("User"),
        message(children, { message }) {
            if (!message?.id) return;
            const group = findGroupChildrenByChildId("copy-id", children) ?? children;
            if (typeof message.content === "string") {
                group.push(
                    <Menu.MenuItem id="vc-copy-raw-content" label="Copy Raw Content" icon="Copy"
                        action={() => copyWithToast(message.content, "Content copied to clipboard!")} />
                );
            }
            group.push(
                <Menu.MenuItem id="vc-copy-raw-data" label="Copy Raw Data" icon="QrCode"
                    action={() => copyWithToast(JSON.stringify(sortObject(cleanMessage(message)), null, 4), "Message data copied to clipboard!")} />
            );
        },
    },
});
