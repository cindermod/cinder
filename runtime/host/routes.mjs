// Which of Discord's API requests plugins may see, change or make on phones. Both halves check it.
//   routeOf(path)        "/channels/1/messages?limit=5" -> "/channels/:id/messages"
//   isOpen(route)        "GET /users/@me/guilds": may plugins see it, change it or stop it, when Discord makes it?
//   mayAsk(method, url, body)   may a plugin make it itself (rest)? body: JSON text or ""
//   stopped(route)       what Discord's own code gets for a request that a plugin stopped
//   hide(value)          the JSON text without sign-in data; split(value) also keeps what it took out

// ---- Reading: GET -----------------------------------------------------------------------------------------
// What a path may begin with. Everything else is closed, so an address Discord adds later doesn't open
// by itself: signing in, tokens, MFA, the account, payments, purchases, experiments.
const OPEN = new Set(["channels", "guilds", "invites", "users", "gifs", "stickers", "sticker-packs", "streams", "read-states", "soundboard-default-sounds"]);
// The own account has only these; /users/@me itself is the account with its password.
const MINE = new Set(["affinities", "badges", "channels", "connections", "guilds", "invites", "mentions", "notes", "profile", "relationships", "settings-proto"]);
// Closed wherever it stands in a path.
const CLOSED = /(^|-)(token|secret|password|passkey|credential|mfa|captcha|webhook|billing|payment|premium|entitlement|subscription|purchase|store|sku|gift|promotion|quest|collectible|experiment|email|phone)|^(delete|disable)$/;
// After these comes a name somebody chose: an invite's, an emoji's, a stream's.
const NAMED = new Set(["invites", "reactions", "streams"]);

// ---- Changing: everything else ----------------------------------------------------------------------------
// Closed unless it is here, with the plugins that need it. A new one needs a reason: a plugin
// must not be able to delete or leave a server, give it away, delete channels, roles or many messages, ban,
// kick, remove friends, block, or accept an invite.
//
// What a plugin may ask for itself. only: the fields its body may have. own: only for a message of one's own.
export const MAKE = {
    "POST /channels/:id/messages": { for: ["customCommands", "greetStickerPicker", "petpet", "spotifyShareCommands"] },
    "POST /channels/:id/greet": { for: ["greetStickerPicker"] },
    "POST /channels/:id/attachments": { for: ["addAttachments", "petpet"] },
    "PATCH /channels/:id/messages/:id": { for: ["addAttachments", "unsuppressEmbeds"], only: ["attachments", "flags"] },
    "DELETE /channels/:id/messages/:id": { for: ["messageClickActions"], own: true },
    "POST /guilds/:id/emojis": { for: ["expressionManager"] },
    "DELETE /guilds/:id/emojis/:id": { for: ["expressionManager"] },   // asks the user twice
    "PATCH /guilds/:id": { for: ["pauseInvitesForever"], only: ["features"] },   // with owner_id it would give the server away
    "PATCH /users/@me/guilds/:id/settings": { for: ["newGuildSettings"] },
    "POST /users/@me/invites": { for: ["friendInvites"] },
    "DELETE /users/@me/invites": { for: ["friendInvites"] },   // the account's own friend invites
    "POST /users/@me/channels": { for: ["implicitRelationships"], only: ["recipients"] },
    "POST /read-states/ack-bulk": { for: ["readAllNotificationsButton"] },
};
// Discord's own requests that plugins see. The user does what they do; a plugin may change or stop them.
export const SEE = {
    "POST /channels/:id/typing": ["silentTyping"],
    "POST /channels/:id/messages/:id/ack": [],   // only Cinder's stores, which learn from it what is open
    "POST /channels/:id/attachments": ["anonymiseFileNames"],
    "DELETE /users/@me/relationships/:id": ["relationshipNotifier"],
    "DELETE /users/@me/guilds/:id": ["relationshipNotifier"],
    "DELETE /channels/:id": ["relationshipNotifier"],
    "POST /invites/:code": ["newGuildSettings"],
    "PUT /guilds/:id/members/@me": ["newGuildSettings"],
    "PATCH /users/@me/profile": ["userMessagesPronouns"],
    "PATCH /guilds/:id/profile/@me": ["userMessagesPronouns"],
    "PATCH /users/@me/badges/settings": ["platformIndicators"],
    "PUT /users/@me/badges/settings": ["platformIndicators"],
    "POST /users/@me/badges/settings": ["platformIndicators"],
    "POST /gifs/select": ["gifProviderSwitcher"],
    // What Discord reports about its use.
    "POST /science": ["noTrack"],
    "POST /metrics/v2": ["noTrack"],
};
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// An address of Discord's API as "/channels/1/typing?x=1", however it is written: with one of Discord's hosts, a port or a
// version, a slash too many, a detour ("/./", "/x/../"), a space around it, or something after a "#". It is read as
// whoever sends it would. One at another host stays as it is, and is no route of ours.
const HOST = /^(?:https?:)?\/\/(?:[^/?#@]*@)?(?:[a-z0-9-]+\.)*discord(?:app)?\.com\.?(?::\d*)?(?=[/?#]|$)/i;
export function pathOf(url) {
    const [, address, query] = /^([^?#]*)(\?[^#]*)?/.exec(`${url}`.replace(/^[\0- ]+|[\0- ]+$|[\t\n\r]/g, "")), straight = address.replace(/\\/g, "/"), rest = straight.replace(HOST, "");
    if (/^[a-z][a-z0-9+.-]*:/i.test(rest)) return `${url}`;
    const plain = rest.replace(/%[0-9a-f]{2}/gi, x => { const c = String.fromCharCode(parseInt(x.slice(1), 16)); return /[A-Za-z0-9._~ -]/.test(c) ? c : x; }), out = [];
    for (const part of plain.split("/").map(p => p.trim())) if (part === "..") out.pop(); else if (part && part !== ".") out.push(part);
    return `/${out.join("/")}`.replace(/^(?:\/api(?:\/v\d+)?(?=\/|$))+/i, "").replace(/^$/, "/") + (query || "");
}
export function routeOf(path) {
    return path.split("?")[0].split("/").map((s, i, all) => /^\d+$/.test(s) ? ":id" : s && all[i - 1] === "invites" ? ":code" : s).join("/");
}

export function isOpen(route) {
    if (!route.startsWith("GET /")) return has(SEE, route);
    const parts = route.slice(5).split("/");
    if (!OPEN.has(parts[0]) || parts[0] === "users" && parts[1] === "@me" && !MINE.has(parts[2])) return false;
    return !parts.some((p, i) => CLOSED.test(p.toLowerCase()) && !NAMED.has(parts[i - 1]));
}

// Only a path of Discord's API, and only one that reads the same for everybody who looks at it: no other
// host, no "..", no "//", no hidden slash. The route of it, or undefined.
export function cleanRoute(method, url) {
    if (typeof url !== "string" || url.length > 4096 || !/^\/[!-~]*$/.test(url) || /[\\#]/.test(url)) return undefined;
    const parts = [];
    for (const part of url.split("?")[0].slice(1).split("/")) {
        let p;
        try { p = decodeURIComponent(part); } catch (e) { return undefined; }
        if (!p || p === "." || p === ".." || /[/\\?#]|%[0-9a-f]{2}|[\x00-\x1f\x7f]/i.test(p)) return undefined;
        parts.push(p);
    }
    return `${method} ${routeOf(`/${parts.join("/")}`)}`;
}
export function mayAsk(method, url, body = "") {
    const route = cleanRoute(method, url);
    if (!route) return false;
    if (method === "GET") return isOpen(route);
    if (!has(MAKE, route)) return false;
    const { only } = MAKE[route];
    if (!only) return true;
    try {
        const data = JSON.parse(body);
        return !!data && typeof data === "object" && Object.keys(data).every(k => only.includes(k));
    } catch (e) { return false; }
}

// A stopped request must end, or what waits for it piles up. Where Discord only wants to hear that it arrived,
// it hears that. Anywhere else a made-up success would be a lie (a message that seems sent), so it is refused.
const ARRIVED = new Set(["POST /science", "POST /metrics/v2", "POST /channels/:id/typing", "POST /channels/:id/messages/:id/ack"]);
export const stopped = route => ARRIVED.has(route) ? { status: 204, body: {} } : { status: 403, body: { code: 0, message: "Stopped by a plugin" } };

// The kind of a request, for diagnostics: never its address.
const KINDS = { "POST /science": "tracking", "POST /metrics/v2": "metrics", "POST /channels/:id/typing": "typing", "POST /channels/:id/messages/:id/ack": "read",
    "POST /channels/:id/attachments": "upload", "POST /channels/:id/messages": "message", "POST /channels/:id/threads": "message", "POST /interactions": "command" };
export const kindOf = route => has(KINDS, route) ? KINDS[route] : "other";
// Whether Discord only reports something with it, and nobody waits for what comes of it.
export const arrives = route => ARRIVED.has(route);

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
// A list with things to hide inside its items, as Discord's reports about its use have (an event's session). The
// plugins see the items without that, and may only leave some out: back() puts Discord's own in their place.
// undefined when an item comes back that wasn't there.
export function splitList(value, name) {
    const list = value && value[name];
    if (!Array.isArray(list)) return undefined;
    const rest = split(Object.assign({}, value, { [name]: [] }));
    if (!rest) return undefined;
    const own = new Map(list.map(item => [hide(item), item]));
    return {
        kept: rest.kept, text: hide(value),
        back(body) {
            const now = body[name];
            if (!Array.isArray(now)) return undefined;
            const items = now.map(item => JSON.stringify(item));
            return items.every(t => own.has(t)) ? Object.assign({}, body, { [name]: items.map(t => own.get(t)) }) : undefined;
        },
    };
}
// The same question for a JSON text, without reading it.
export const mayHaveSecrets = text => /"(?:[^"\\]*_)?(?:token|secret|password|ticket|session_id|session_id_hash)"\s*:/i.test(text);
