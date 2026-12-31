/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Equicord's ReplyTimestamp (Devs.Kyuuhachi).
 *
 * What it does on Phoenix: the replied-to message's time on reply previews, "Name [6:39 PM]".
 * The drawing happens in Phoenix's native UI, so the work is in this plugin's native.cpp (Cinder's
 * counterpart of a Vencord plugin's patches); it runs while the plugin is enabled.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { SnowflakeUtils } from "@webpack/common";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;

// The time of the message that was answered, as native.cpp writes it: "6:39 PM" on the day of the reply, otherwise
// moment's calendar, seen from today: "Today at 6:39 PM", "Yesterday at 6:39 PM", "Last Monday at 6:39 PM", or the date.
export function replyTime(answered: Date, reply: Date): string {
    const time = answered.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }), days = day(new Date(Date.now())) - day(answered);
    if (day(answered) === day(reply)) return time;
    if (days === 0) return `Today at ${time}`;
    if (days === 1) return `Yesterday at ${time}`;
    if (days > 1 && days < 7) return `Last ${DAYS[answered.getDay()]} at ${time}`;
    return answered.toLocaleDateString();
}

export default definePlugin({
    name: "ReplyTimestamp",
    description: "Shows a timestamp on replied-message previews",
    authors: [Devs.Kyuuhachi],
    privacy: [],
    security: [],
    tags: ["Chat", "Appearance"],

    // For hosts that ask for the name above a reply: phones. On desktop native.cpp does it.
    messageReplyName(answered: { id: string; }, name: string, reply: { id: string; }) {
        return `${name} [${replyTime(new Date(SnowflakeUtils.extractTimestamp(answered.id)), new Date(SnowflakeUtils.extractTimestamp(reply.id)))}]`;
    },
});
