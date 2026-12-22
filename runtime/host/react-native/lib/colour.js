// The colour a plugin gives a name, as Discord treats the colour of a role: only for users who have names in
// their role's colour (a setting under Accessibility), and never so close to the background that the name can't
// be read.
const BACKGROUND = { light: 1, dark: 0.012 };   // relative luminance: white, and the dark themes' about #1c1d22
const ENOUGH = 3;                               // the contrast WCAG asks for in large or bold text

const parts = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
const channel = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const between = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
export const contrast = (a, b) => between(luminance(parts(a)), luminance(parts(b)));

// The same colour, mixed with black (light themes) or white (dark ones) as little as it takes.
export function readable(color, light) {
    const rgb = parts(color), behind = light ? BACKGROUND.light : BACKGROUND.dark;
    for (let mix = 0; mix < 1; mix += 0.1) {
        const now = rgb.map(c => Math.round(c + ((light ? 0 : 255) - c) * mix));
        if (between(luminance(now), behind) >= ENOUGH) return `#${now.map(c => c.toString(16).padStart(2, "0")).join("")}`;
    }
    return light ? "#000000" : "#ffffff";
}

const store = (cinder, path) => cinder.value(cinder.find(path), "default") || {};
export const showsRoleColours = cinder => { const { roleStyle } = store(cinder, "modules/a11y/AccessibilityStore.tsx"); return roleStyle === undefined || roleStyle === "username"; };
export const isLight = cinder => store(cinder, "modules/user_settings/ThemeStore.tsx").theme === "light";
