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
 * the one whose bio has them. Not ported: the profile editor's "Fake Profile Theme" section.
 * The "Copy 3y3" helper is in the plugin's settings, with hex fields and Discord's role colours to
 * click in place of colour pickers. Vencord's preview there is Discord's own profile; Cinder draws a
 * small one: your picture and name on the two colours, darkened as a dark theme shows them.
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { copyWithToast } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import { TextInput, useState, UserStore } from "@webpack/common";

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
let ownColors: { id: string; colors: ThemeColors | null; } | null = null;   // from your own profile, when Discord fetched it, and whose that was
const toHex = (n: number) => "#" + n.toString(16).padStart(6, "0");
const parseHex = (s: string) => /^#?[0-9a-fA-F]{6}$/.test(s.trim()) ? parseInt(s.trim().replace("#", ""), 16) : null;

// Discord's own role colour swatches.
const SWATCHES = [
    0x1abc9c, 0x2ecc71, 0x3498db, 0x9b59b6, 0xe91e63, 0xf1c40f, 0xe67e22, 0xe74c3c, 0x95a5a6, 0x607d8b,
    0x11806a, 0x1f8b4c, 0x206694, 0x71368a, 0xad1457, 0xc27c0e, 0xa84300, 0x992d22, 0x979c9f, 0x546e7a
];

// Discord lays black at 60 % over a profile's colours on dark themes; Cinder's boxes take one colour.
const darkened = (n: number) => toHex([16, 8, 0].reduce((c, bits) => c | Math.round(((n >> bits) & 0xff) * 0.4) << bits, 0));

function ColorField({ label, value, onChange }: { label: string; value: string; onChange(v: string): void; }) {
    const valid = parseHex(value);
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Paragraph>{label}</Paragraph>
            <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8 }}>
                <div style={{ width: 32, height: 32, borderRadius: 4, background: valid == null ? "#00000000" : toHex(valid) }} />
                <div style={{ width: 120 }}>
                    <TextInput id={`fpt-${label}`} value={value} placeholder="#rrggbb" onChange={onChange} />
                </div>
            </div>
            {[0, 10].map(from => (
                <div style={{ display: "flex", flexDirection: "row", gap: 4 }}>
                    {SWATCHES.slice(from, from + 10).map(c => (
                        <div key={c} style={{ width: 20, height: 20, borderRadius: 4, background: toHex(c) }} onClick={() => onChange(toHex(c))} />
                    ))}
                </div>
            ))}
        </div>
    );
}

function Preview({ primary, accent }: { primary: number; accent: number; }) {
    const user = UserStore.getCurrentUser() as any;
    const avatar = user?.avatar && `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
    return (
        <div style={{ display: "flex", flexDirection: "column", width: 284, borderRadius: 8, overflow: "hidden", background: darkened(accent) }}>
            <div style={{ width: 284, height: 48, background: toHex(primary) }} />
            <div style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 12, padding: 12, width: 284, background: darkened(primary) }}>
                {avatar && <img src={avatar} width={48} height={48} style={{ borderRadius: "50%" }} />}
                <span style={{ color: "#ffffff", fontWeight: 600, fontSize: 16 }}>{user?.globalName ?? user?.global_name ?? user?.username ?? "You"}</span>
            </div>
            <div style={{ padding: 12 }}>
                <span style={{ color: "#ffffff", fontSize: 12 }}>About me</span>
            </div>
        </div>
    );
}

function ColorsHelper() {
    // Both fields belong to the account they were filled in for: another one starts with its own.
    const me = UserStore.getCurrentUser()?.id;
    const start = () => {
        const [primary, accent] = ownColors?.id === me && ownColors?.colors || [0, 0];
        return { me, primary: toHex(primary), accent: toHex(accent) };
    };
    const [kept, setKept] = useState(start);
    const now = kept.me === me ? kept : start();
    const { primary, accent } = now;
    const setPrimary = (v: string) => setKept(old => ({ ...(old.me === me ? old : now), primary: v }));
    const setAccent = (v: string) => setKept(old => ({ ...(old.me === me ? old : now), accent: v }));
    const p = parseHex(primary), a = parseHex(accent);

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Heading>Usage</Heading>
            <Paragraph>After enabling this plugin, you will see custom colors in the profiles of other people using compatible plugins.</Paragraph>
            <Paragraph>To set your own profile theme colors: enter or pick your colors below, click the "Copy 3y3" button, and paste the invisible text anywhere in your bio.</Paragraph>
            <ColorField label="Primary" value={primary} onChange={setPrimary} />
            <ColorField label="Accent" value={accent} onChange={setAccent} />
            {p != null && a != null && <Preview primary={p} accent={a} />}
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
    uses: ["image.paint"],
    privacy: [],
    security: [],
    settings,

    httpResponse: {
        "GET /users/:id/profile"(body: any, { status }: { status: number; }) {
            if (status !== 200 || !body || typeof body !== "object") return;
            const user = body.user_profile;
            if (!user || typeof user !== "object") return;

            const me = UserStore.getCurrentUser()?.id;
            if (!me) return;
            if (body.user?.id === me) {
                ownColors = { id: me, colors: decode(user.bio) };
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
