/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Cinder port of Vencord's ClientTheme (Devs.Nuckyz). Vencord rewrites Discord's neutral colour
 * variables: each keeps its lightness relative to the dark theme's base and takes the hue and
 * saturation of your colour, the base becoming your colour's lightness. Phoenix keeps its colours
 * in a table of theme tokens (Cinder's themes), so the same is done to every grey token of the dark
 * theme (backgrounds, borders, text; see-through ones left out, and in the dark themes white and
 * black too), relative to its chat background (background-base-lower), as Vencord does relative to
 * --neutral-69. The dark colours go to the dark and midnight themes (midnight's own backgrounds are
 * black, which stays). The darker theme's own colours are measured from the dark theme's background
 * too, as Vencord's one --neutral-69: its surfaces come out darker than your colour. The light theme
 * gets the same done to its own colours, relative to its chat background, as Vencord's --neutral-2.
 * (Both are Phoenix's built-in tables, read at runtime.) Theme files win over these. Settings: a hex field and
 * Vencord's presets instead of Discord's colour picker, and Vencord's contrast warning for the theme
 * on screen, without its "Switch to Light/Dark mode" button (Cinder can't switch Phoenix's theme).
 */

import { definePluginSettings } from "@api/Settings";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { Button, TextInput, useState } from "@webpack/common";

const N = globalThis.__native as any;
const logger = new Logger("ClientTheme");
const DEFAULT = "313338";
const BASE_TOKEN = "background-base-lower";

const colorPresets = [
    "#1E1514", "#172019", "#13171B", "#1C1C28", "#402D2D",
    "#3A483D", "#344242", "#313D4B", "#2D2F47", "#322B42",
    "#3C2E42", "#422938", "#b6908f", "#bfa088", "#d3c77d",
    "#86ac86", "#88aab3", "#8693b5", "#8a89ba", "#ad94bb",
];

// ---- colours (Vencord's colorUtils, plus the way back)
export function hexToHSL(hexCode: string) {
    const r = parseInt(hexCode.substring(0, 2), 16) / 255;
    const g = parseInt(hexCode.substring(2, 4), 16) / 255;
    const b = parseInt(hexCode.substring(4, 6), 16) / 255;
    return rgbToHSL(r, g, b);
}

function rgbToHSL(r: number, g: number, b: number) {
    const cMax = Math.max(r, g, b), cMin = Math.min(r, g, b), delta = cMax - cMin;
    let hue = 0, saturation = 0;
    const lightness = (cMax + cMin) / 2;
    if (delta !== 0) {
        saturation = delta / (1 - Math.abs(2 * lightness - 1));
        if (cMax === r) hue = ((g - b) / delta) % 6;
        else if (cMax === g) hue = (b - r) / delta + 2;
        else hue = (r - g) / delta + 4;
        hue *= 60;
        if (hue < 0) hue += 360;
    }
    return { hue, saturation: saturation * 100, lightness: lightness * 100 };
}

export function hslToRGB(h: number, s: number, l: number): [number, number, number] {
    s /= 100; l /= 100;
    const k = (n: number) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

// https://www.w3.org/TR/WCAG21/#dfn-relative-luminance
export function relativeLuminance(hexCode: string) {
    const normalize = (x: number) => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    const r = normalize(parseInt(hexCode.substring(0, 2), 16) / 255);
    const g = normalize(parseInt(hexCode.substring(2, 4), 16) / 255);
    const b = normalize(parseInt(hexCode.substring(4, 6), 16) / 255);
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

export const validHex = (s: string) => /^[0-9a-f]{6}$/i.test(s);

// Vencord's generateNewColorVars over Phoenix's tokens: {token: 0xRRGGBBAA} for every grey one of a
// theme's defaults. Dark themes keep white and black (text stays readable); the light theme's
// backgrounds are white, so there they are tinted too. `from`: the theme whose chat background is the
// colour itself, if it's another one.
export function tint(color: string, names: string[], dark: number[], light = false, from = dark) {
    const theme = hexToHSL(validHex(color) ? color : DEFAULT);
    const parts = (rgba: number) => [rgba >>> 24 & 255, rgba >>> 16 & 255, rgba >>> 8 & 255, rgba & 255];
    const lightnessOf = (rgba: number) => { const [r, g, b] = parts(rgba); return rgbToHSL(r / 255, g / 255, b / 255).lightness; };
    const baseIdx = names.indexOf(BASE_TOKEN);
    const base = baseIdx >= 0 ? lightnessOf(from[baseIdx]) : 20;
    const out: Record<string, number> = {};
    names.forEach((name, i) => {
        const [r, g, b, a] = parts(dark[i] ?? 0);
        if (!a || Math.max(r, g, b) - Math.min(r, g, b) > 12) return;   // see-through, or not a grey
        const l = lightnessOf(dark[i]);
        if (!light && (l >= 99 || l <= 1)) return;   // white and black stay
        const nl = Math.max(0, Math.min(100, theme.lightness + (l - base)));
        const [nr, ng, nb] = hslToRGB(theme.hue, theme.saturation, nl);
        out[name] = ((nr << 24) | (ng << 16) | (nb << 8) | a) >>> 0;
    });
    return out;
}

// ---- applying
let retry: any = null, running = false;
function apply(color: string, tries = 0) {
    clearTimeout(retry);
    const raw = N.themeTokens?.() ?? "";
    if (!raw) {
        // Cinder's themes not ready yet (or off on this build): try again for a while.
        if (tries < 10) retry = setTimeout(() => running && apply(settings.store.color, tries + 1), 2000);
        else logger.warn("Cinder's themes are off on this Discord build: no client theme");
        return;
    }
    const { names, dark, light, darker } = JSON.parse(raw);
    const colours = {
        dark: tint(color, names, dark),
        light: light ? tint(color, names, light, true) : {},
        ...(darker && { darker: tint(color, names, darker, false, dark) }),
    };
    const n = N.themePluginColors("ClientTheme", JSON.stringify(colours));
    logger.info(`#${color}: ${n} theme colours${light ? "" : " (dark themes only: light not read yet)"}`);
    // Phoenix's light table is read once it has made its themes: catch up then.
    if (!light && tries < 10) retry = setTimeout(() => running && apply(settings.store.color, tries + 1), 2000);
}

// The theme on screen, as Cinder last saw Phoenix resolve it ("dark" until it has).
function currentTheme() {
    try { return JSON.parse(N.themeTokens?.() || "{}").current ?? "dark"; } catch { return "dark"; }
}

// Vencord's contrast rules: dark themes want a dark colour, light ones a light one, not too light.
export function contrastWarning(color: string, theme: string) {
    const l = relativeLuminance(color);
    return theme === "light" ? l < 0.26 || l > 0.65 : l > 0.12;
}

function clear() {
    running = false;
    clearTimeout(retry);
    N.themePluginColors?.("ClientTheme", "{}");   // clears all
}

function pick(hex: string) {
    const c = hex.replace(/^#/, "").toLowerCase();
    if (!validHex(c)) return;
    settings.store.color = c;
}

// Reset and the picker occupy separate settings slots. Replace the native field too,
// including when a partial draft did not change the stored color.
let inputRevision = 0;
function replaceColor(hex: string) {
    inputRevision++;
    pick(hex);
}

// A thin line round a colour: without it one like the window's own isn't seen.
const edge = { background: "var(--border-normal, #4e5058)", borderRadius: 5, padding: 1 };

function ThemeSettings() {
    const color = settings.store.color;
    const revision = inputRevision;
    const [draft, setDraft] = useState({ revision, text: color });
    const text = draft.revision === revision ? draft.text : color;
    function edit(value: string) {
        if (revision !== inputRevision) return;
        setDraft({ revision, text: value });
        pick(value);
    }
    const poorContrast = contrastWarning(color, currentTheme());
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 16 }}>Theme Color</span>
            <span style={{ color: "var(--text-muted)" }}>Add a color to your Discord client theme</span>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={edge}>
                    <div style={{ width: 32, height: 32, borderRadius: 4, background: `#${color}` }} />
                </div>
                <div style={{ width: 120 }}>
                    <TextInput id="theme-color" inputRevision={revision} value={text} placeholder="313338" onChange={edit} />
                </div>
            </div>
            <div style={{ display: "flex", flexDirection: "row", gap: 4 }}>
                {colorPresets.map(p => (
                    <div key={p} style={edge} onClick={() => replaceColor(p)}>
                        <div style={{ width: 20, height: 20, borderRadius: 4, background: p }} />
                    </div>
                ))}
            </div>
            {poorContrast && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: 8, borderRadius: 4, background: "#da373c33" }}>
                    <span style={{ fontWeight: 600 }}>Your theme won't look good!</span>
                    <span>{"> Selected color won't contrast well with text"}</span>
                </div>
            )}
        </div>
    );
}

export const settings = definePluginSettings({
    color: {
        type: OptionType.STRING,
        description: "Theme colour (hex)",
        default: DEFAULT,
        hidden: true,
        onChange: (c: string) => { if (running) apply(c); },
    },
    picker: {
        type: OptionType.COMPONENT,
        component: () => <ThemeSettings />
    },
    resetColor: {
        type: OptionType.COMPONENT,
        component: () => <Button onClick={() => replaceColor(DEFAULT)}>Reset Theme Color</Button>
    },
});

export default definePlugin({
    name: "ClientTheme",
    authors: [Devs.Nuckyz],
    requires: ["theme"],
    privacy: [],
    security: [],
    description: "Recreation of the old client theme experiment. Add a color to your Discord client theme",
    tags: ["Appearance", "Customisation"],
    settings,
    start() { running = true; apply(settings.store.color); },
    stop: clear,
});
