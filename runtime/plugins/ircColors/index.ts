/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

/*
 * Cinder port of Vencord's IrcColors (Devs.Grzesiek11, Devs.jamesbt365).
 *
 * The same colour for each user as there, given to the name above a message through Cinder's
 * userColor hook (kind "author", ui/message_header.cpp, Windows only for now). Cinder makes it
 * lighter or darker where it could not be read on the chat's background. The member list's names get it
 * through kind "memberList" (ui/member_row.cpp, Windows only). Names with a gradient keep it.
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore } from "@webpack/common";
import { hostPlatform } from "cinder/host";

import { hash as h64 } from "./xxhash64";

declare const __native: { decorationsChanged?(): void; };

// Also drops the colours Cinder keeps for the names on screen.
const redraw = () => __native.decorationsChanged?.();

const settings = definePluginSettings({
    lightness: {
        description: "Lightness, in %. Change if the colors are too light or too dark (Cinder adjusts colors that can't be read on the chat's background)",
        type: OptionType.NUMBER,
        default: 70,
        min: 0,
        max: 100,
        onChange: redraw
    },
    saturation: {
        description: "Saturation, in %. Change if the colors are too vibrant or dull",
        type: OptionType.NUMBER,
        default: 100,
        min: 0,
        max: 100,
        onChange: redraw
    },
    seed: {
        description: "Changing this will shuffle everyone's username color to a new color",
        type: OptionType.STRING,
        default: "",
        onChange: redraw
    },
    memberListColors: {
        description: "Replace role colors in the member list",
        get unavailable() {
            return hostPlatform() === "windows" ? undefined : "Only on Windows for now: here names in the member list keep Discord's color.";
        },
        type: OptionType.BOOLEAN,
        default: true,
        onChange: redraw
    },
    applyColorOnlyToUsersWithoutColor: {
        description: "Apply colors only to users who don't have a predefined color",
        restartNeeded: false,
        type: OptionType.BOOLEAN,
        default: false,
        onChange: redraw
    },
    applyColorOnlyInDms: {
        displayName: "Apply Color Only In DMs",
        description: "Apply colors only in direct messages; do not apply colors in servers.",
        restartNeeded: false,
        type: OptionType.BOOLEAN,
        default: false,
        onChange: redraw
    }
});

const DM = 1, GROUP_DM = 3;
/** False for a channel Cinder doesn't know yet: it may be a server's. */
const isDm = (id?: string) => [DM, GROUP_DM].includes(ChannelStore.getChannel(id!)?.type as number);

const percent = (v: unknown, fallback: number) => {
    const n = Number(v ?? fallback);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) / 100 : fallback / 100;
};

/** CSS hsl(hue, s, l) as "#rrggbb". */
function hex(hue: number, s: number, l: number) {
    const a = s * Math.min(l, 1 - l);
    const channel = (n: number) => {
        const k = (n + hue / 30) % 12;
        return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
    };
    const out = `#${channel(0)}${channel(8)}${channel(4)}`;
    return out === "#000000" ? "#010101" : out;   // (0 means "no colour" to Cinder)
}

export default definePlugin({
    name: "IrcColors",
    description: "Makes username colors in chat unique, like in IRC clients. On Cinder: the name above a message and in the member list, on Windows with Discord 2.0.101989 or 2.0.102170.",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Grzesiek11, Devs.jamesbt365],
    privacy: [],
    security: [],
    requires: ["message.authorColor"],
    uses: ["color.memberRow"],
    settings,

    start: redraw,
    stop: redraw,

    // Nothing else painted is asked about.
    roleHeaderNames: () => [],

    userColor(kind: string, { channelId, userId, colored }: { channelId?: string; userId?: string; colored?: boolean; }) {
        if (kind !== "author" && !(kind === "memberList" && settings.store.memberListColors) || !userId) return;
        const { lightness, saturation, seed, applyColorOnlyInDms, applyColorOnlyToUsersWithoutColor } = settings.store;
        if (applyColorOnlyInDms && !isDm(channelId)) return;
        if (applyColorOnlyToUsersWithoutColor && colored) return;
        return hex(Number(h64(userId + (seed ?? "")) % 360n), percent(saturation, 100), percent(lightness, 70));
    },
});
