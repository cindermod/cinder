/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's MutualGroupDMs (Devs.amia).
 *
 * Phoenix has no profile tabs to add to, so the mutual group DMs with a message's author are
 * listed in the message menu instead: "2 Mutual Groups: <group> (3 Members)" per group, or "No
 * Mutual Groups" (not for bots or yourself, as in Vencord). Opening a group from there needs
 * Phoenix's navigation, which Cinder cannot drive yet, so the entries only show the groups.
 */

import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin from "@utils/types";
import { ChannelStore, Menu, RelationshipStore, UserStore } from "@webpack/common";

const logger = new Logger("MutualGroupDMs");

function getGroupDMName(channel: any) {
    if (channel.name?.trim()) return channel.name;
    return (channel.recipients ?? [])
        .map((id: string) => {
            const user = UserStore.getUser(id);
            return RelationshipStore.getNickname(id) || user?.globalName || user?.username;
        })
        .filter((name?: string) => name?.trim())
        .join(", ") || "Unnamed Group";
}

const getMutualGroupDms = (userId: string) =>
    ChannelStore.getSortedPrivateChannels()
        .filter((c: any) => c.isGroupDM() && c.recipients?.includes(userId));

const isBotOrSelf = (user: any) => user.bot || user.id === UserStore.getCurrentUser()?.id;

function safeMutualGroupDms(userId: string) {
    try {
        return getMutualGroupDms(userId);
    } catch (e) {
        logger.error("Failed to get mutual group dms:", e);
    }

    return [];
}

function getMutualGDMCountText(count: number) {
    return `${count === 0 ? "No" : count} Mutual Group${count !== 1 ? "s" : ""}`;
}

export default definePlugin({
    name: "MutualGroupDMs",
    description: "See which group DMs you share with the author in the message menu.",
    tags: ["Friends", "Appearance"],
    authors: [Devs.amia],
    privacy: [],
    security: [],

    getMutualGroupDms: safeMutualGroupDms,

    contextMenus: {
        message(children, { message }) {
            const user = message?.author;
            if (!user?.id || isBotOrSelf(user)) return;

            const mutualGDms = safeMutualGroupDms(user.id);
            const text = getMutualGDMCountText(mutualGDms.length);
            children.push(
                mutualGDms.length === 0
                    ? <Menu.MenuItem id="vc-mutual-gdms" label={text} icon="Group" />
                    : (
                        <Menu.MenuItem id="vc-mutual-gdms" label={text}>
                            {mutualGDms.map((c: any, i: number) => (
                                <Menu.MenuItem
                                    id={`vc-mutual-gdms-${i}`}
                                    label={`${getGroupDMName(c)} (${(c.recipients?.length ?? 0) + 1} Members)`}
                                    icon="Group"
                                />
                            ))}
                        </Menu.MenuItem>
                    )
            );
        },
    },
});
