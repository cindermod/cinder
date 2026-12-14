/*
 * Cinder port of Vencord's iLoveSpam (Devs.botato, Devs.Nyako): clears the "likely spammer"
 * user flag on message authors, so Phoenix does not hide their messages.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

const SPAMMER = 1 << 20;

function unflag(user: any) {
    if (user && typeof user.public_flags === "number" && user.public_flags & SPAMMER) user.public_flags &= ~SPAMMER;
    if (user && typeof user.flags === "number" && user.flags & SPAMMER) user.flags &= ~SPAMMER;
}

export default definePlugin({
    name: "iLoveSpam",
    description: "Do not hide messages from 'likely spammers'",
    authors: [Devs.botato, Devs.Nyako],

    gateway: {
        MESSAGE_CREATE(d) {
            if (!(d?.author?.public_flags & SPAMMER) && !(d?.author?.flags & SPAMMER)) return;
            unflag(d.author);
            return d;
        },
    },
});
