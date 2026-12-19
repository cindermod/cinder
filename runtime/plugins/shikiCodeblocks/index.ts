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
 * and native.cpp recolours the text runs at paint time. The block's background stays Phoenix's, so
 * the light themes are left out, and so are the language icons (useDevIcon) and the background
 * opacity.
 */

import { definePluginSettings, migratePluginSetting } from "@api/Settings";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";

const Native = VencordNative.pluginHelpers.ShikiCodeblocks as {
    setPalette(colors: (string | null)[] | null): boolean;
};

const SHIKI_REPO = "shikijs/textmate-grammars-themes";
const SHIKI_REPO_COMMIT = "bc5436518111d87ea58eb56d97b3f9bec30e6b83";
const shikiRepoTheme = (name: string) => `https://cdn.jsdelivr.net/gh/${SHIKI_REPO}@${SHIKI_REPO_COMMIT}/packages/tm-themes/themes/${name}.json`;

// Vencord's theme list (api/themes.ts), dark themes only: Phoenix's code block background is dark.
export const themes = {
    DarkPlus: shikiRepoTheme("dark-plus"),
    MaterialCandy: "https://raw.githubusercontent.com/millsp/material-candy/master/material-candy.json",
    Andromeeda: shikiRepoTheme("andromeeda"),
    AuroraX: shikiRepoTheme("aurora-x"),
    AyuDark: shikiRepoTheme("ayu-dark"),
    CatppuccinFrappe: shikiRepoTheme("catppuccin-frappe"),
    CatppuccinMacchiato: shikiRepoTheme("catppuccin-macchiato"),
    CatppuccinMocha: shikiRepoTheme("catppuccin-mocha"),
    DraculaSoft: shikiRepoTheme("dracula-soft"),
    Dracula: shikiRepoTheme("dracula"),
    EverforestDark: shikiRepoTheme("everforest-dark"),
    GithubDarkDefault: shikiRepoTheme("github-dark-default"),
    GithubDarkDimmed: shikiRepoTheme("github-dark-dimmed"),
    GithubDarkHighContrast: shikiRepoTheme("github-dark-high-contrast"),
    GithubDark: shikiRepoTheme("github-dark"),
    GruvBoxDarkHard: shikiRepoTheme("gruvbox-dark-hard"),
    GruvBoxDarkMedium: shikiRepoTheme("gruvbox-dark-medium"),
    GruvBoxDarkSoft: shikiRepoTheme("gruvbox-dark-soft"),
    Houston: shikiRepoTheme("houston"),
    KanagawaDragon: shikiRepoTheme("kanagawa-dragon"),
    KanagawaWave: shikiRepoTheme("kanagawa-wave"),
    LaserWave: shikiRepoTheme("laserwave"),
    MaterialDarker: shikiRepoTheme("material-theme-darker"),
    MaterialDefault: shikiRepoTheme("material-theme"),
    MaterialOcean: shikiRepoTheme("material-theme-ocean"),
    MaterialPalenight: shikiRepoTheme("material-theme-palenight"),
    MinDark: shikiRepoTheme("min-dark"),
    Monokai: shikiRepoTheme("monokai"),
    NightOwl: shikiRepoTheme("night-owl"),
    Nord: shikiRepoTheme("nord"),
    OneDarkPro: shikiRepoTheme("one-dark-pro"),
    Plastic: shikiRepoTheme("plastic"),
    Poimandres: shikiRepoTheme("poimandres"),
    Red: shikiRepoTheme("red"),
    RosePineMoon: shikiRepoTheme("rose-pine-moon"),
    RosePine: shikiRepoTheme("rose-pine"),
    SlackDark: shikiRepoTheme("slack-dark"),
    SolarizedDark: shikiRepoTheme("solarized-dark"),
    Synthwave84: shikiRepoTheme("synthwave-84"),
    TokyoNight: shikiRepoTheme("tokyo-night"),
    Vesper: shikiRepoTheme("vesper"),
    VitesseBlack: shikiRepoTheme("vitesse-black"),
    VitesseDark: shikiRepoTheme("vitesse-dark"),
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
        description: "Use the more lightweight default Discord highlighter and theme. On Cinder the tokens are always Discord's; \"Always\" also keeps Discord's colours",
        options: [
            { label: "Never", value: HighlighterSetting.Never },
            { label: "Prefer Shiki instead of Discord's highlighter", value: HighlighterSetting.Secondary, default: true },
            { label: "Prefer Discord's highlighter instead of Shiki", value: HighlighterSetting.Primary },
            { label: "Always", value: HighlighterSetting.Always },
        ],
    },
    useDevIcon: {
        type: OptionType.SELECT,
        description: "How to show language icons on codeblocks (not on Cinder yet)",
        options: [
            { label: "Disabled", value: DeviconSetting.Disabled },
            { label: "Colorless", value: DeviconSetting.Greyscale, default: true },
            { label: "Colored", value: DeviconSetting.Color },
        ],
    },
    bgOpacity: {
        type: OptionType.SLIDER,
        description: "Background opacity (not on Cinder yet)",
        markers: [0, 20, 40, 60, 80, 100],
        default: 100,
        stickToMarkers: false,
    },
});

interface ThemeRule { scope?: string | string[]; settings?: { foreground?: string; }; }
interface ShikiTheme { colors?: Record<string, string>; tokenColors?: ThemeRule[]; settings?: ThemeRule[]; fg?: string; }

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

const themeCache = new Map<string, ShikiTheme>();
let applied = "", timer: ReturnType<typeof setInterval> | undefined;

async function apply() {
    const { theme, customTheme, tryDiscordHighlighter } = settings.store;
    const url = (customTheme || theme || themes.DarkPlus) as string;
    const key = `${url}|${tryDiscordHighlighter}`;
    if (key === applied) return;
    applied = key;
    if (tryDiscordHighlighter === HighlighterSetting.Always) { Native.setPalette(null); return; }
    try {
        let t = themeCache.get(url);
        if (!t) {
            t = parseTheme(await (await fetch(url)).text());
            themeCache.set(url, t);
        }
        if (applied !== key) return;   // the settings changed while it loaded
        Native.setPalette(palette(t));
    } catch (e) {
        console.error("ShikiCodeblocks: could not load the theme", url, e);
        setTimeout(() => { if (applied === key) applied = ""; }, 60_000);   // try again in a minute
    }
}

export default definePlugin({
    name: "ShikiCodeblocks",
    description: "Brings vscode-style codeblocks into Discord, powered by Shiki",
    tags: ["Appearance", "Chat", "Customisation"],
    authors: [Devs.Vap],
    settings,

    start() {
        applied = "";
        apply();
        // Settings change on Cinder's settings page as well as through settings.store.
        timer = setInterval(apply, 1000);
    },
    stop() {
        clearInterval(timer);
        applied = "";
        Native.setPalette(null);
    },
});
