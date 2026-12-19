/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's FakeProfileThemes (Devs.Alyxia, Remty).
 * Profile theme colours hidden in a bio as invisible "3y3" text (Unicode tag characters), shown
 * as the profile's theme: same encoding, decoding and "Nitro colors first" setting as Vencord.
 *
 * Vencord patches Discord's profile record: its preview colours come from the bio, and a profile
 * with fake colours counts as themeable (canEditThemes, which is the profile's premium type being
 * Nitro). Cinder does both in `GET /users/:id/profile`, for profiles whose bio has 3y3 colours:
 * theme_colors is set as Vencord's colorDecodeHook picks it (the user profile from its bio, the
 * server profile from the bio Discord shows there, the server one if set) and premium_type is
 * reported as Nitro (TIER_2).
 *
 * Differences: your own profile is left alone (Vencord shows it, but keeps Discord's profile
 * editor from saving the colours with three more patches; Cinder does not touch that write path,
 * so it never tells Phoenix you have Nitro), the colours are the profile's own theme everywhere
 * Phoenix uses it (Vencord changes the preview colours only), and profiles already fetched change
 * on the next fetch. Discord keeps one premium type per user, so 3y3 in only one of a user's two
 * bios (user and server) themes both of their profiles, with those colours; Vencord themes only
 * the one whose bio has them. Not ported: the profile editor's "Fake Profile Theme" section and its preview.
 * The "Copy 3y3" helper is in the plugin's settings, with hex fields in place of colour pickers.
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { TextInput, UserStore, useState } from "@webpack/common";

type ThemeColors = [primary: number, accent: number];

function encode([primary, accent]: ThemeColors): string {
    const message = `[#${primary.toString(16).padStart(6, "0")},#${accent.toString(16).padStart(6, "0")}]`;
    const padding = "";
    const encoded = Array.from(message)
        .map(x => x.codePointAt(0))
        .filter(x => x! >= 0x20 && x! <= 0x7f)
        .map(x => String.fromCodePoint(x! + 0xe0000))
        .join("");

    return (padding || "") + " " + encoded;
}

const DecodeRegex = /\[#([a-fA-F0-9]{1,6}),#([a-fA-F0-9]{1,6})\]/;
function decode(bio: string): ThemeColors | null {
    if (bio == null) return null;
    // Cinder: tag characters (U+E0000-E007F) are all written with the lead surrogate U+DB40; a bio
    // without one has no 3y3, so the walk below is skipped (it runs on every profile load).
    if (!bio.includes("\uDB40")) return null;

    let ascii = "";
    for (const ch of bio) {
        const cp = ch.codePointAt(0)!;
        if (cp >= 0xe0000 && cp <= 0xe007f) {
            ascii += String.fromCodePoint(cp - 0xe0000);
        }
    }

    const match = ascii.match(DecodeRegex);
    if (!match) return null;

    return [parseInt(match[1], 16), parseInt(match[2], 16)];
}

// ---- "Copy 3y3" (Vencord: the settings' Usage section) --------------------------------------------
let ownColors: ThemeColors | null = null;   // from your own profile, when Discord fetched it
const toHex = (n: number) => "#" + n.toString(16).padStart(6, "0");
const parseHex = (s: string) => /^#?[0-9a-fA-F]{6}$/.test(s.trim()) ? parseInt(s.trim().replace("#", ""), 16) : null;

function ColorsHelper() {
    const [initial] = useState<ThemeColors>(() => ownColors ?? [0, 0]);
    const [primary, setPrimary] = useState(toHex(initial[0]));
    const [accent, setAccent] = useState(toHex(initial[1]));
    const p = parseHex(primary), a = parseHex(accent);

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Heading>Usage</Heading>
            <Paragraph>After enabling this plugin, you will see custom colors in the profiles of other people using compatible plugins.</Paragraph>
            <Paragraph>To set your own profile theme colors: enter your colors below, click the "Copy 3y3" button, and paste the invisible text anywhere in your bio.</Paragraph>
            <div style={{ display: "flex", gap: 16 }}>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
                    <Paragraph>Primary</Paragraph>
                    <TextInput value={primary} placeholder="#rrggbb" onChange={setPrimary} />
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
                    <Paragraph>Accent</Paragraph>
                    <TextInput value={accent} placeholder="#rrggbb" onChange={setAccent} />
                </div>
            </div>
            {(p == null || a == null) && <Paragraph style={{ color: "var(--text-danger, #f23f43)" }}>Enter both colors as #rrggbb.</Paragraph>}
            <Button variant="secondary" onClick={() => p != null && a != null && copyWithToast(encode([p, a]))}>
                Copy 3y3
            </Button>
        </div>
    );
}

const settings = definePluginSettings({
    nitroFirst: {
        description: "Default color source if both are present",
        type: OptionType.SELECT,
        options: [
            { label: "Nitro colors", value: true, default: true },
            { label: "Fake colors", value: false },
        ]
    },
    colors: {
        type: OptionType.COMPONENT,
        component: ColorsHelper,
    },
});

// ---- the profile ----------------------------------------------------------------------------------
const TIER_2 = 2;

// Vencord's colorDecodeHook: the Nitro colours when preferred and present, else the bio's.
function themeColors(bio: string | null | undefined, current: ThemeColors | null | undefined): ThemeColors | null {
    const decoded = decode(bio as string);
    if (decoded == null) return null;
    return settings.store.nitroFirst && current != null ? current : decoded;
}

// Discord's profile shows the server bio when it is set, else the user's.
const shownBio = (userBio?: string | null, guildBio?: string | null) => guildBio == null || guildBio === "" ? userBio : guildBio;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export default definePlugin({
    name: "FakeProfileThemes",
    description: "Allows profile theming by hiding the colors in your bio thanks to invisible 3y3 encoding",
    tags: ["Appearance", "Customisation"],
    authors: [Devs.Alyxia, Devs.Remty],
    settings,

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status }: { status: number; }) {
            if (status !== 200 || !body || typeof body !== "object") return;
            const user = body.user_profile;
            if (!user || typeof user !== "object") return;

            const me = UserStore.getCurrentUser()?.id;
            if (!me) return;
            if (body.user?.id === me) {
                ownColors = decode(user.bio);
                return;
            }

            const guild = body.guild_member_profile && typeof body.guild_member_profile === "object" ? body.guild_member_profile : null;
            const userColors = themeColors(user.bio, user.theme_colors);
            const guildColors = guild ? themeColors(shownBio(user.bio, guild.bio), guild.theme_colors ?? user.theme_colors) : null;
            if (userColors == null && guildColors == null) return;

            const realNitro = body.premium_type === TIER_2;
            let changed = false;
            if (userColors != null && !same(user.theme_colors, userColors)) { user.theme_colors = userColors; changed = true; }
            if (guildColors != null && !same(guild.theme_colors, guildColors)) { guild.theme_colors = guildColors; changed = true; }
            // The premium type is one per user: with 3y3 only in the server bio, the user profile is
            // themed too, so it gets the server colours rather than colours Discord makes from the avatar.
            if (!realNitro && userColors == null && guildColors != null && user.theme_colors == null) { user.theme_colors = guildColors; changed = true; }
            // canEditThemes: the profile's premium type is Nitro (TIER_2; Basic is TIER_0 = 3, below it).
            if (!realNitro) { body.premium_type = TIER_2; changed = true; }
            return changed ? body : undefined;
        },
    },
});
