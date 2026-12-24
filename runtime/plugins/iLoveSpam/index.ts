/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's iLoveSpam (Devs.botato, Devs.Nyako): clears the "likely spammer"
 * user flag on message authors, so Phoenix does not hide their messages. Vencord makes
 * User.hasFlag(SPAMMER) false everywhere; Cinder clears the flag in the messages Phoenix gets:
 * new and edited ones, history, and the message each one replies to.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

const SPAMMER = 1 << 20;

function unflag(user: any) {
    let changed = false;
    if (user && typeof user.public_flags === "number" && user.public_flags & SPAMMER) { user.public_flags &= ~SPAMMER; changed = true; }
    if (user && typeof user.flags === "number" && user.flags & SPAMMER) { user.flags &= ~SPAMMER; changed = true; }
    return changed;
}

// The message's author and the author of the message it replies to; true if either changed.
function unflagMessage(m: any) {
    if (!m) return false;
    const a = unflag(m.author);
    const b = unflag(m.referenced_message?.author);
    return a || b;
}

export default definePlugin({
    name: "iLoveSpam",
    description: "Do not hide messages from 'likely spammers'",
    tags: ["Utility", "Chat"],
    authors: [Devs.botato, Devs.Nyako],
    privacy: [],
    security: [
        { text: "Shows messages that Discord hides as likely spam." },
    ],
    requires: ["gateway.rewrite"],

    gateway: {
        MESSAGE_CREATE(d) { if (unflagMessage(d)) return d; },
        MESSAGE_UPDATE(d) { if (unflagMessage(d)) return d; },
    },

    httpResponse: {
        "GET /channels/:id/messages"(body) {
            if (!Array.isArray(body)) return;
            let any = false;
            for (const m of body) any = unflagMessage(m) || any;
            return any ? body : undefined;
        },
    },
});
