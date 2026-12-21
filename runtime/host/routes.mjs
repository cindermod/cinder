// Which of Discord's API requests plugins may see, change or make on phones. Both halves check it.
//   routeOf(path)        "/channels/1/messages?limit=5" -> "/channels/:id/messages"
//   isOpen(route)        "GET /users/@me/guilds": may plugins see and change it?
//   mayAsk(method, url)  the same for a request a plugin makes itself (rest)
//   hide(value)          the JSON text without sign-in data; split(value) also keeps what it took out

// What a path may begin with. Everything else is closed, so an address Discord adds later doesn't open
// by itself: signing in, tokens, MFA, the account, payments, purchases, experiments.
const OPEN = new Set(["channels", "guilds", "invites", "users", "gifs", "stickers", "sticker-packs", "streams", "read-states", "soundboard-default-sounds"]);
// The own account has only these; /users/@me itself is the account with its password.
const MINE = new Set(["affinities", "badges", "channels", "connections", "guilds", "invites", "mentions", "notes", "profile", "relationships", "settings-proto"]);
// What Discord reports about its use. A plugin may stop or change it, and never send any.
const REPORTS = new Set(["POST /science", "POST /metrics/v2"]);
// Closed wherever it stands in a path.
const CLOSED = /(^|-)(token|secret|password|passkey|credential|mfa|captcha|webhook|billing|payment|premium|entitlement|subscription|purchase|store|sku|gift|promotion|quest|collectible|experiment|email|phone)|^(delete|disable)$/;
// After these comes a name somebody chose: an invite's, an emoji's, a stream's.
const NAMED = new Set(["invites", "reactions", "streams"]);

export function routeOf(path) {
    return path.split("?")[0].split("/").map((s, i, all) => /^\d+$/.test(s) ? ":id" : s && all[i - 1] === "invites" ? ":code" : s).join("/");
}

export function isOpen(route) {
    if (REPORTS.has(route)) return true;
    const parts = route.slice(route.indexOf(" /") + 2).split("/");
    if (!OPEN.has(parts[0]) || parts[0] === "users" && parts[1] === "@me" && !MINE.has(parts[2])) return false;
    return !parts.some((p, i) => CLOSED.test(p.toLowerCase()) && !NAMED.has(parts[i - 1]));
}

// Only a path of Discord's API, and only one that reads the same for everybody who looks at it: no other
// host, no "..", no "//", no hidden slash.
export function mayAsk(method, url) {
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(method) || typeof url !== "string" || url.length > 4096 || !/^\/[!-~]*$/.test(url) || /[\\#]/.test(url)) return false;
    const parts = [];
    for (const part of url.split("?")[0].slice(1).split("/")) {
        let p;
        try { p = decodeURIComponent(part); } catch (e) { return false; }
        if (!p || p === "." || p === ".." || /[/\\?#]|%[0-9a-f]{2}|[\x00-\x1f\x7f]/i.test(p)) return false;
        parts.push(p);
    }
    const route = `${method} ${routeOf(`/${parts.join("/")}`)}`;
    return !REPORTS.has(route) && isOpen(route);
}

const SECRET = /^(.*_)?(token|secret|password|ticket|session_id|session_id_hash)$/i;
export const hide = value => JSON.stringify(value, (k, v) => SECRET.test(k) ? undefined : v);
// kept: what was taken out at the top, to put it back into a changed copy. undefined when there was
// some further down: then nobody can change this and not lose it.
export function split(value) {
    const kept = {};
    let deep = false;
    const text = JSON.stringify(value, function (k, v) {
        if (!SECRET.test(k)) return v;
        if (this === value) kept[k] = v; else deep = true;
        return undefined;
    });
    return deep ? undefined : { text, kept };
}
// The same question for a JSON text, without reading it.
export const mayHaveSecrets = text => /"(?:[^"\\]*_)?(?:token|secret|password|ticket|session_id|session_id_hash)"\s*:/i.test(text);
