/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's NoProfileThemes (Devs.TheKodeToad).
 *
 * Vencord makes the profile's `canEditThemes` false for everyone but you. In Discord's client that
 * getter is `canUsePremiumProfileCustomization`, i.e. the profile's premium_type is at least Nitro
 * (TIER_2), and it is what lets a profile apply its theme: without it the profile takes your own
 * theme with no primary/secondary colour. Removing theme_colors instead would not do the same: a
 * Nitro profile with no theme colours is themed from its avatar's colours.
 *
 * Both come from the profile response (GET /users/:id/profile), so for everyone but you:
 * - Nitro (TIER_2) is reported as Nitro Classic (TIER_1): still Nitro, below the tier profile
 *   customisation needs, which is Vencord's change. It covers the user and the server profile.
 * - theme_colors (user and server profile) are cleared too, in case Phoenix applies them without
 *   that premium check.
 * Differences from Vencord: the themed profile's padded frame goes too (Discord shows it for the
 * same premium check), Vencord keeps theme colours where Discord reads them without the check
 * (video tile backgrounds), and profiles Phoenix fetched before the plugin was turned on keep their
 * theme until it fetches them again.
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { UserStore } from "@webpack/common";

// Discord's PremiumTypes: NONE 0, TIER_1 1 (Nitro Classic), TIER_2 2 (Nitro), TIER_0 3 (Nitro Basic).
const TIER_1 = 1, TIER_2 = 2;
// Report other users' TIER_2 as TIER_1 (Vencord's change, see above). Off: only theme_colors are
// cleared, for when Phoenix turns out not to gate themes on premium_type.
const LOWER_PREMIUM_TIER = true;

export default definePlugin({
    name: "NoProfileThemes",
    description: "Hide other users' profile themes the next time Discord fetches their profiles. Your own theme stays visible.",
    tags: ["Appearance"],
    authors: [Devs.TheKodeToad],
    privacy: [],
    security: [],

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status }: { status: number; }) {
            if (status !== 200 || !body || typeof body !== "object") return;
            // Before READY your own id is unknown: leave every profile as it is rather than risk yours.
            const me = UserStore.getCurrentUser()?.id;
            if (!me || body.user?.id === me) return;
            let changed = false;
            if (LOWER_PREMIUM_TIER && body.premium_type === TIER_2) { body.premium_type = TIER_1; changed = true; }
            for (const profile of [body.user_profile, body.guild_member_profile])
                if (profile?.theme_colors != null) { profile.theme_colors = null; changed = true; }
            return changed ? body : undefined;
        },
    },
});
