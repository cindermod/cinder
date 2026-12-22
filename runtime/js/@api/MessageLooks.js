// Cinder extension: draw a message differently, on this device only. The message itself stays as Discord has it, so
// there is nothing to put back: a change is gone when it is taken away, and all of a plugin's are when it stops.
// Phones only for now (the feature message.look). Elsewhere a plugin hands Phoenix a changed message (@api/MessageUpdater).
//
//   const looks = messageLooks("HideMedia");      the plugin's own name
//   if (looks.here()) looks.set(messageId, { hide: true });
//
//   set(id, look)      how one message is drawn. null: as Discord does
//   all([[id, look]])  the same for all messages this plugin changes. What isn't in it is as Discord has it
//   channels(rule)     { nsfw: true, except: [ids], blur: true }: all messages in channels marked NSFW, but not in
//                      these channels or their threads. null: none
// A look has any of:
//   hide: true         without pictures, files, link previews, stickers and buttons
//   blur: true         its pictures and files as spoilers. A tap shows one
//   embeds: [{ index, url, title, thumbnail }]     another title or picture for a link preview: which one, its own
//                      link, and what is different. An address begins with https://
//   users: [user]      people Discord doesn't know, so that a mention has a name
//   reply: message     the message it answers, where Discord doesn't have it. null: it was deleted
//
// A plugin that hides something says definePlugin({ holdsPictures: "nsfw" or "all" }). While it is on, pictures (in
// NSFW channels, or all) stay blurred until it has called all() or channels(), and if it never does.
const C = globalThis.__cinder;

export function messageLooks(plugin) {
    const tell = (what, value) => globalThis.__native.messageLook(plugin, JSON.stringify([what, value ?? null]));
    return {
        here: () => C.host.full() && C.host.has("message.look"),
        set: (id, look) => tell("set", [[id, look ?? null]]),
        all: looks => tell("all", [...looks]),
        channels: rule => tell("channels", rule),
    };
}
