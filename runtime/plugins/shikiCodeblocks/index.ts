/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's ShikiCodeblocks (Devs.Vap).
 *
 * Phoenix highlights code blocks itself, with Discord's highlight.js classes (keyword, title,
 * string, number, built_in, macro, comment, diff additions). Vencord replaces Discord's code block
 * with Shiki's; here the tokens stay Phoenix's and get the chosen VS Code theme's colours: the theme
 * JSON is fetched from the same URLs Vencord uses, its TextMate scopes are resolved to those classes,
 * and native.cpp recolours the text runs at paint time. The block's background is the theme's
 * (editor.background at bgOpacity, as Vencord's), through Phoenix's background-code theme token, so
 * light themes work too; that token is inline code's background as well, which Vencord leaves alone.
 * Language icons (useDevIcon) are not ported.
 */

import { definePluginSettings, migratePluginSetting } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { React } from "@webpack/common";

import { Look, Preview } from "./preview";

const Native = VencordNative.pluginHelpers.ShikiCodeblocks as {
    setPalette(colors: (string | null)[] | null): boolean;
};
const N = globalThis.__native as any;

const SHIKI_REPO = "shikijs/textmate-grammars-themes";
// A saved theme is its whole address, this commit included: whoever raises it has to move the saved ones over as well
// (savedValue in @api/Settings), or they are no choice any more and fall back to the default.
const SHIKI_REPO_COMMIT = "bc5436518111d87ea58eb56d97b3f9bec30e6b83";
const shikiRepoTheme = (name: string) => `https://cdn.jsdelivr.net/gh/${SHIKI_REPO}@${SHIKI_REPO_COMMIT}/packages/tm-themes/themes/${name}.json`;

// Vencord's theme list (api/themes.ts).
export const themes = {
    // Default
    DarkPlus: shikiRepoTheme("dark-plus"),

    // Dev Choices
    MaterialCandy: "https://raw.githubusercontent.com/millsp/material-candy/master/material-candy.json",

    // More from Shiki repo
    Andromeeda: shikiRepoTheme("andromeeda"),
    AuroraX: shikiRepoTheme("aurora-x"),
    AyuDark: shikiRepoTheme("ayu-dark"),
    CatppuccinLatte: shikiRepoTheme("catppuccin-latte"),
    CatppuccinFrappe: shikiRepoTheme("catppuccin-frappe"),
    CatppuccinMacchiato: shikiRepoTheme("catppuccin-macchiato"),
    CatppuccinMocha: shikiRepoTheme("catppuccin-mocha"),
    DraculaSoft: shikiRepoTheme("dracula-soft"),
    Dracula: shikiRepoTheme("dracula"),
    EverforestDark: shikiRepoTheme("everforest-dark"),
    EverforestLight: shikiRepoTheme("everforest-light"),
    GithubDarkDefault: shikiRepoTheme("github-dark-default"),
    GithubDarkDimmed: shikiRepoTheme("github-dark-dimmed"),
    GithubDarkHighContrast: shikiRepoTheme("github-dark-high-contrast"),
    GithubDark: shikiRepoTheme("github-dark"),
    GithubLightDefault: shikiRepoTheme("github-light-default"),
    GithubLightHighContrast: shikiRepoTheme("github-light-high-contrast"),
    GithubLight: shikiRepoTheme("github-light"),
    GruvBoxDarkHard: shikiRepoTheme("gruvbox-dark-hard"),
    GruvBoxDarkMedium: shikiRepoTheme("gruvbox-dark-medium"),
    GruvBoxDarkSoft: shikiRepoTheme("gruvbox-dark-soft"),
    GruvBoxLightHard: shikiRepoTheme("gruvbox-light-hard"),
    GruvBoxLightMedium: shikiRepoTheme("gruvbox-light-medium"),
    GruvBoxLightSoft: shikiRepoTheme("gruvbox-light-soft"),
    Houston: shikiRepoTheme("houston"),
    KanagawaDragon: shikiRepoTheme("kanagawa-dragon"),
    KanagawaLotus: shikiRepoTheme("kanagawa-lotus"),
    KanagawaWave: shikiRepoTheme("kanagawa-wave"),
    LaserWave: shikiRepoTheme("laserwave"),
    LightPlus: shikiRepoTheme("light-plus"),
    MaterialDarker: shikiRepoTheme("material-theme-darker"),
    MaterialDefault: shikiRepoTheme("material-theme"),
    MaterialLighter: shikiRepoTheme("material-theme-lighter"),
    MaterialOcean: shikiRepoTheme("material-theme-ocean"),
    MaterialPalenight: shikiRepoTheme("material-theme-palenight"),
    MinDark: shikiRepoTheme("min-dark"),
    MinLight: shikiRepoTheme("min-light"),
    Monokai: shikiRepoTheme("monokai"),
    NightOwl: shikiRepoTheme("night-owl"),
    Nord: shikiRepoTheme("nord"),
    OneDarkPro: shikiRepoTheme("one-dark-pro"),
    OneLight: shikiRepoTheme("one-light"),
    Plastic: shikiRepoTheme("plastic"),
    Poimandres: shikiRepoTheme("poimandres"),
    Red: shikiRepoTheme("red"),
    RosePineDawn: shikiRepoTheme("rose-pine-dawn"),
    RosePineMoon: shikiRepoTheme("rose-pine-moon"),
    RosePine: shikiRepoTheme("rose-pine"),
    SlackDark: shikiRepoTheme("slack-dark"),
    SlackOchin: shikiRepoTheme("slack-ochin"),
    SnazzyLight: shikiRepoTheme("snazzy-light"),
    SolarizedDark: shikiRepoTheme("solarized-dark"),
    SolarizedLight: shikiRepoTheme("solarized-light"),
    Synthwave84: shikiRepoTheme("synthwave-84"),
    TokyoNight: shikiRepoTheme("tokyo-night"),
    Vesper: shikiRepoTheme("vesper"),
    VitesseBlack: shikiRepoTheme("vitesse-black"),
    VitesseDark: shikiRepoTheme("vitesse-dark"),
    VitesseLight: shikiRepoTheme("vitesse-light"),
};

// Vencord's wordsToTitle(wordsFromPascal(name)): "GruvBoxDarkHard" -> "Gruv Box Dark Hard".
const title = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");

const enum HighlighterSetting { Never, Secondary, Primary, Always }
const enum DeviconSetting { Disabled, Greyscale, Color }

migratePluginSetting("ShikiCodeblocks", "tryHljs", "tryDiscordHighlighter");

const settings = definePluginSettings({
    theme: {
        type: OptionType.SELECT,
        description: "Default themes",
        options: Object.entries(themes).map(([name, url]) => ({
            label: title(name),
            value: url,
            default: url === themes.DarkPlus,
        })),
    },
    customTheme: {
        type: OptionType.STRING,
        description: "A link to a custom vscode theme",
        placeholder: themes.MaterialCandy,
    },
    tryDiscordHighlighter: {
        type: OptionType.SELECT,
        description: "Use the more lightweight default Discord highlighter and theme. On Cinder the tokens are always Discord's; \"Always\" also keeps Discord's colors",
        options: [
            { label: "Never", value: HighlighterSetting.Never },
            { label: "Prefer Shiki instead of Discord's highlighter", value: HighlighterSetting.Secondary, default: true },
            { label: "Prefer Discord's highlighter instead of Shiki", value: HighlighterSetting.Primary },
            { label: "Always", value: HighlighterSetting.Always },
        ],
    },
    useDevIcon: {
        type: OptionType.SELECT,
        description: "How to show language icons on codeblocks",
        unavailable: "Not on Cinder yet: only the colors of the code change.",
        options: [
            { label: "Disabled", value: DeviconSetting.Disabled },
            { label: "Colorless", value: DeviconSetting.Greyscale, default: true },
            { label: "Colored", value: DeviconSetting.Color },
        ],
    },
    bgOpacity: {
        type: OptionType.SLIDER,
        description: "Background opacity",
        markers: [0, 20, 40, 60, 80, 100],
        default: 100,
        stickToMarkers: false,
    },
    preview: {
        type: OptionType.COMPONENT,
        component: () => React.createElement(Preview, {
            // The opacity as it is now, so that it follows the slider.
            look: look && { colors: look.colors, background: background(look.theme, settings.store.bgOpacity as number) } satisfies Look,
            instead: !running ? "Turn the plugin on to see a preview of the theme."
                : settings.store.tryDiscordHighlighter === HighlighterSetting.Always ? "Code keeps Discord's colors." : failed ? "The theme could not be loaded." : "Loading the theme...",
        }),
    },
});

interface ThemeRule { scope?: string | string[]; settings?: { foreground?: string; }; }
interface ShikiTheme { colors?: Record<string, string>; tokenColors?: ThemeRule[]; settings?: ThemeRule[]; fg?: string; bg?: string; }

// TextMate scopes asked for each of Phoenix's classes, most specific first (native.cpp's order).
const CLASS_SCOPES: string[][] = [
    [],                                                                     // plain: the editor's foreground
    ["keyword.control", "keyword", "storage.type"],                         // keyword
    ["entity.name.function", "support.function"],                           // title: functions and types
    ["string.quoted", "string"],                                            // string
    ["constant.numeric", "constant"],                                       // number
    ["support.class", "entity.name.type", "support.type"],                  // built_in, meta
    ["entity.name.function.macro", "entity.name.function", "support.function"],   // macro
    ["comment"],                                                            // comment
    ["markup.inserted", "string"],                                          // diff additions
];

// The theme's colour for a scope: the rule with the longest selector that is the scope or one of
// its parents (descendant selectors like "source.js string" are skipped).
function scopeColor(theme: ShikiTheme, scopes: string[]) {
    const rules = theme.tokenColors ?? theme.settings ?? [];
    for (const want of scopes) {
        let best: string | undefined, bestLen = -1;
        for (const rule of rules) {
            const fg = rule.settings?.foreground;
            if (!fg || !rule.scope) continue;
            const sels = Array.isArray(rule.scope) ? rule.scope : rule.scope.split(",");
            for (const raw of sels) {
                const sel = raw.trim();
                if (!sel || sel.includes(" ")) continue;
                if ((want === sel || want.startsWith(sel + ".")) && sel.length > bestLen) { best = fg; bestLen = sel.length; }
            }
        }
        if (best) return best;
    }
    return null;
}

function palette(theme: ShikiTheme) {
    const fg = theme.colors?.["editor.foreground"] ?? theme.colors?.foreground ?? theme.fg
        ?? (theme.tokenColors ?? theme.settings ?? []).find(r => !r.scope && r.settings?.foreground)?.settings?.foreground ?? null;
    return CLASS_SCOPES.map((scopes, i) => i === 0 ? fg : scopeColor(theme, scopes));
}

// VS Code themes are often JSON with comments and trailing commas (Material Candy is).
function parseTheme(text: string): ShikiTheme {
    try { return JSON.parse(text); } catch { }
    const clean = text
        .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, str) => str ?? "")
        .replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (m, str, close) => str ?? close);
    return JSON.parse(clean);
}

// The block background as Vencord's: the theme's editor.background at bgOpacity, 0xRRGGBBAA (a
// colour's own alpha kept under the opacity); null when the theme has none (Phoenix's stays).
export function background(theme: ShikiTheme, bgOpacity: number) {
    const raw = theme.colors?.["editor.background"] ?? theme.bg;
    const m = /^#([0-9a-f]{3,8})$/i.exec(raw?.trim() ?? "");
    if (!m) return null;
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join("");
    if (h.length !== 6 && h.length !== 8) return null;
    const a = h.length === 8 ? parseInt(h.slice(6), 16) : 255;
    const alpha = Math.round(a * Math.max(0, Math.min(100, bgOpacity ?? 100)) / 100);
    return ((parseInt(h.slice(0, 6), 16) << 8 | alpha) >>> 0);
}

// Phoenix's code block background (background-code) in every theme; null puts Phoenix's back.
// False while Cinder's themes aren't ready (tried again on the next tick).
function setBackground(rgba: number | null) {
    const colours = rgba == null ? {} : { "background-code": rgba };
    const n = N.themePluginColors?.("ShikiCodeblocks", JSON.stringify(rgba == null ? {} : { dark: colours, light: colours }));
    return n !== undefined && n >= 0;
}

const themeCache = new Map<string, ShikiTheme>();
// What the preview shows: the theme in use.
let look: { theme: ShikiTheme; colors: (string | null)[]; } | null = null, failed = false, running = false;
let applied = "", bgApplied = "", timer: ReturnType<typeof setInterval> | undefined;

async function apply() {
    const { theme, customTheme, tryDiscordHighlighter, bgOpacity } = settings.store;
    const url = (customTheme || theme || themes.DarkPlus) as string;
    const key = `${url}|${tryDiscordHighlighter}`;
    const bgKey = `${key}|${bgOpacity}`;
    if (key === applied) {
        // Only the opacity changed, or the background still waits for Cinder's themes.
        const t = themeCache.get(url);
        if (bgKey !== bgApplied && t && tryDiscordHighlighter !== HighlighterSetting.Always && setBackground(background(t, bgOpacity))) bgApplied = bgKey;
        return;
    }
    applied = key;
    bgApplied = "";
    look = null;
    failed = false;
    if (tryDiscordHighlighter === HighlighterSetting.Always) { Native.setPalette(null); setBackground(null); bgApplied = bgKey; return; }
    try {
        let t = themeCache.get(url);
        if (!t) {
            t = parseTheme(await (await fetch(url)).text());
            themeCache.set(url, t);
        }
        if (applied !== key) return;   // the settings changed while it loaded
        look = { theme: t, colors: palette(t) };
        Native.setPalette(look.colors);
        if (setBackground(background(t, settings.store.bgOpacity))) bgApplied = `${key}|${settings.store.bgOpacity}`;
    } catch (e) {
        console.error("ShikiCodeblocks: could not load the theme", e);
        if (applied === key) failed = true;
        setTimeout(() => { if (applied === key) applied = ""; }, 60_000);   // try again in a minute
    }
}

export default definePlugin({
    name: "ShikiCodeblocks",
    description: "Apply VS Code theme colours to Discord's built-in code highlighting.",
    tags: ["Appearance", "Chat", "Customisation"],
    authors: [Devs.Vap],
    privacy: [
        { text: "Downloads the colors for code from jsDelivr, GitHub or your own link.",
          contacts: ["cdn.jsdelivr.net", "raw.githubusercontent.com"] },
    ],
    security: [],
    settings,

    start() {
        running = true;
        applied = "";
        apply();
        // Settings change on Cinder's settings page as well as through settings.store.
        timer = setInterval(apply, 1000);
    },
    stop() {
        clearInterval(timer);
        applied = bgApplied = "";
        look = null;
        running = failed = false;
        Native.setPalette(null);
        setBackground(null);
    },
});
