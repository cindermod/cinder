/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Sofia Lima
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
 * Cinder port of Vencord's NoUnblockToJump (Devs.Rini).
 *
 * What it does on Phoenix: jumping to a message of someone you blocked or ignored, or of a likely
 * spammer, goes to the message instead of opening "Soo... you blocked this person" (or the ignored
 * and spammer dialogs, and the "Are you sure?" one moderators get), as Vencord's skips the
 * `isBlockedForMessage` test. The test is native code in Phoenix (the jump rejection check every
 * jump asks: pins, search results, the inbox, the official messages page and a reply or message link
 * in chat), so the work is in this plugin's native.cpp: while the plugin is on, the check answers
 * "allowed". Nothing is unblocked or unignored. Windows only for now.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

export default definePlugin({
    name: "NoUnblockToJump",
    description: "Allows you to jump to messages of blocked or ignored users and likely spammers without unblocking them. Also skips the \"Are you sure?\" moderators get for likely spammers. Not on macOS yet.",
    tags: ["Utility"],
    authors: [Devs.Rini],
    privacy: [],
    security: [
        { text: "Skips Discord's question before you jump to messages of blocked or ignored people and likely spammers." },
    ],
});
