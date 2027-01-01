/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's Experiments (Devs.Megu, Devs.Ven, Devs.Nickyux, Devs.BanTheNons, Devs.Nuckyz).
 *
 * Phoenix keeps its developer tools (the DevTools sidebar: Experiments, Analytics, Stores, Triggers,
 * Playgrounds and more) for staff. Vencord makes Discord think you are a developer; on Cinder the
 * plugin sets the staff bit of your own user's flags as Phoenix receives them (READY and your own
 * USER_UPDATE), only in this client. Open the sidebar with Ctrl+Shift+I, Ctrl+Alt+I or F12, or the
 * DevTools button that appears in the title bar.
 *
 * This is broader than Vencord's developer switch: Phoenix may treat you as staff elsewhere too (for
 * example staff-only menu items, or a Staff badge on your own profile, shown only to you).
 * Server-side features stay unavailable.
 */

import { onlyChanged } from "@api/Gateway";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

const STAFF = 1 << 0;
let selfId: string | undefined;

function markStaff(user: any) {
    if (user && typeof user === "object") user.flags = (user.flags ?? 0) | STAFF;
}

export default definePlugin({
    name: "Experiments",
    description: "Enable Access to Experiments & other dev-only features in Discord! On Cinder: Phoenix's DevTools sidebar (Ctrl+Shift+I). It also shows Discord's own Report a Bug button, which attaches a screenshot of your Discord to the report. Takes effect on the next start. Experiments are unreleased Discord features: they might not work, break your client or get your account disabled",
    authors: [Devs.Megu, Devs.Ven, Devs.Nickyux, Devs.BanTheNons, Devs.Nuckyz],
    privacy: [],
    security: [
        { text: "Turns on unreleased Discord features, for which Discord can disable accounts." },
    ],
    tags: ["Developers", "Utility"],

    gateway: {
        READY(d: any) {
            selfId = d?.user?.id;
            if (!d?.user) return;
            markStaff(d.user);
            return onlyChanged([["user"]]);
        },
        USER_UPDATE(d: any) {
            if (selfId && d?.id === selfId) markStaff(d);
            return d;
        },
    },
});
