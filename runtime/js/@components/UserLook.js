// A person's avatar and name as Discord shows them. Cinder's own components: Vencord uses Discord's.
// Both take a User (UserUtils.getUser, UserStore, fetchUserLook(id).user) and ask for nothing but the pictures.
//
// Discord draws them itself where Cinder found its elements (the map's look_* names, Windows): avatars and decorations
// move, names have their font, their moving gradient and their effect, always as long as the window is in front and
// "reduced motion" is off. Each part that is missing there falls back alone to Cinder's own still look: no movement,
// a name in its colours without its font and effect. So does an avatar in a size that Discord doesn't have (MOVING_SIZES).
import { IconUtils } from "cinder/iconUtils";
import { displayNameOf } from "cinder/userLook";

const C = globalThis.__cinder;
const N = globalThis.__native;
const { h } = C;

// Whether a picture can be shown now. If not it is on its way: elements are drawn again once a second.
function pictureReady(url, width, height, radius) {
    if (C.host?.full()) return true;   // loads and draws it itself
    if (N.imageReady?.(url, width, height, radius)) return true;
    N.imageMarker?.(url, width, height, radius);
    return false;
}

// The picture of a decoration. By its asset where there is one: an address that says what kind of file it is.
const hasAsset = data => typeof data?.asset === "string" && /^\w+$/.test(data.asset);
function decorationURL(user, size, canAnimate = false) {
    const data = user.avatarDecorationData;
    if (!data) return null;
    const { asset, expires_at } = data;
    return IconUtils.getAvatarDecorationURL({ avatarDecoration: hasAsset(data) ? { asset, expires_at } : data, size, canAnimate });
}
// What moves about an avatar of this size, for Discord's own element; null: nothing does.
const MOVING_SIZES = new Set([16, 20, 24, 32, 40, 44, 48, 56, 72, 80, 96, 120, 152]);   // its AvatarSize (ui/user_look_layout.h)
function movingAvatar(user, size, decoration) {
    if (!MOVING_SIZES.has(size)) return null;
    const deco = decoration ? decorationURL(user, size * 2) : null;
    const moves = IconUtils.isAnimatedIconHash(user.avatar), decoMoves = deco && hasAsset(user.avatarDecorationData);
    if (!moves && !decoMoves) return null;
    return {
        k: "avatar", name: displayNameOf(user), size, face: IconUtils.getUserAvatarURL(user, false, size * 2),
        faceMoves: moves ? IconUtils.getUserAvatarURL(user, true, size * 2) : undefined,
        deco: deco ?? undefined, decoMoves: decoMoves ? decorationURL(user, size * 2, true) : undefined,
    };
}

/**
 * A round avatar with its decoration over it, which stands out by a tenth on every side as in Discord and takes no room.
 * It moves in the sizes 16, 20, 24, 32, 40, 44, 48, 56, 72, 80, 96, 120 and 152.
 * Until the picture is there, and without a connection: fallback (null: nothing), else the first letter of the name.
 * @param {{ user: any, size?: number, decoration?: boolean, fallback?: any, credit?: { face?: string, until?: number } }} props
 */
export function UserAvatar({ user, size = 40, decoration = true, fallback, credit }) {
    const url = IconUtils.getUserAvatarURL(user, false, size * 2);
    // While preloading a partial credit, a missing field means the avatar is
    // still unknown. Only null confirms a default avatar. Warm the decoration
    // independently even while the basic user lookup is pending.
    const there = (!credit || user.avatar !== undefined) && pictureReady(url, size, size, size / 2);
    const out = Math.round(size / 10), full = size + 2 * out;
    const over = (there || credit) && decoration ? decorationURL(user, full * 2) : null;
    const decorated = over && pictureReady(over, full, full, 0);
    if (!there && fallback !== undefined) return fallback;
    // Give the two downloads a chance to finish together. Never hide a face
    // already shown, or hold it indefinitely for a missing decoration.
    if (credit && there) {
        if (credit.face !== url) {
            credit.face = url;
            credit.until = N.now() + 1500;
        }
        if (!decorated && (over || user.avatarDecorationData === undefined) && N.now() < credit.until) return fallback;
        credit.until = 0;
    }
    const look = there ? movingAvatar(user, size, decoration) : null;
    return h(look ? "cinder-look" : "div", { look, style: { position: "relative", width: size, height: size } },
        there
            ? h("img", { src: url, alt: "", style: { width: size, height: size, borderRadius: size / 2 } })
            : h("div", {
                style: {
                    display: "flex", alignItems: "center", justifyContent: "center", width: size, height: size, borderRadius: size / 2,
                    background: "#5865f2", color: "#ffffff", fontSize: Math.round(size * 0.43), fontWeight: 700,
                },
            }, Array.from(displayNameOf(user))[0].toUpperCase()),
        there && decorated
            ? h("img", { src: over, alt: "", style: { position: "absolute", top: -out, left: -out, width: full, height: full } })
            : null);
}

// ---- names ---------------------------------------------------------------------------------------
const channels = c => [c >> 16 & 255, c >> 8 & 255, c & 255];
const hex = rgb => "#" + rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
// WCAG's relative luminance
const luminance = rgb => rgb.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);

let theme = { at: -Infinity, light: false };
function lightTheme() {
    const now = Date.now();
    if (now - theme.at > 5000) {
        let light = false;
        try { light = String(JSON.parse(N.themeTokens?.() || "{}").current ?? "").startsWith("light"); } catch { }
        theme = { at: now, light };
    }
    return theme.light;
}
// Anybody can pick black: far enough from the background to be read (about 3 to 1 on Discord's), else as it is.
function readable(rgb, light) {
    for (let t = 0; t < 1; t += 0.1) {
        const c = mix(rgb, light ? [0, 0, 0] : [255, 255, 255], t), l = luminance(c);
        if (light ? l <= 0.25 : l >= 0.2) return c;
    }
    return light ? [0, 0, 0] : [255, 255, 255];
}

// The colours of a name style, one to many; none if there are none or they aren't colours.
export function nameColors(styles) {
    const colors = Array.isArray(styles?.colors) ? styles.colors : [];
    return colors.filter(c => Number.isInteger(c) && c >= 0 && c <= 0xffffff).slice(0, 16);
}

// Letters that stand for themselves (Latin, Greek, Cyrillic, Japanese, Chinese, Korean). Anything else can belong
// together (emoji, accents of their own, Arabic) and isn't taken apart. Longer names have to be able to wrap.
const APART = /^[\u0020-\u007e\u00a1-\u024f\u0370-\u03ff\u0400-\u0482\u048a-\u052f\u3041-\u3096\u30a1-\u30fc\u4e00-\u9fff\uac00-\ud7a3]{2,20}$/;

/**
 * A name in the colours, the font and the effect its owner chose. Without a style: plain text in the colour around it.
 * Say its fontSize: Discord's element doesn't take over the size around it (16 without one).
 * The still look: several colours are a gradient from letter to letter; where the name can't be taken apart, its first colour.
 * @param {{ user: any, name?: string, style?: Record<string, any> }} props  name: another text than the display name
 */
export function StyledName({ user, name = displayNameOf(user), style }) {
    const styles = user.displayNameStyles, still = stillName(user, name, style);
    if (!styles || !name) return still;
    const colors = nameColors(styles), { font_id: font, effect_id: effect } = styles;
    if (!colors.length && !(font > 0)) return still;
    return h("cinder-look", { style, look: { k: "name", name, colors, font: Number.isInteger(font) ? font : 0, effect: Number.isInteger(effect) ? effect : 0 } }, still);
}

function stillName(user, name, style) {
    const light = lightTheme(), colors = nameColors(user.displayNameStyles).map(c => readable(channels(c), light));
    if (!colors.length) return h("div", { style }, name);
    if (colors.length === 1 || !APART.test(name)) return h("div", { style: { ...style, color: hex(colors[0]) } }, name);
    const at = t => {
        const place = t * (colors.length - 1), i = Math.min(Math.floor(place), colors.length - 2);
        return hex(mix(colors[i], colors[i + 1], place - i));
    };
    return h("div", { style: { ...style, display: "flex", flexDirection: "row", overflow: "hidden" } },
        [...name].map((letter, i) => h("span", { style: { color: at(i / (name.length - 1)) } }, letter === " " ? "\u00a0" : letter)));
}
