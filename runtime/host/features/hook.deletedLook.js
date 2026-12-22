// MessageLogger on a phone. Discord's side keeps the messages, marks them and draws the old versions
// (react-native/hook.deletedLook.js), so no message has to come here for it. What this side has is the plugin's
// settings and, for its menus, which messages of a channel are logged: ids, no text.
//
// To the client:   rules({...} or null)     definePlugin's messageLog(). null: the plugin is off, forget everything
//                  toggle(id), clear(id)    the entries in the menu of a message
// From the client: ids(channel, [id, ...])  the logged messages of a channel, whenever that changes
//                  open(message, entry)     a tap on "(edited)". Only here a text comes over, the one to be shown
const list = v => String(v ?? "").split(",").map(s => s.trim()).filter(Boolean);

export default host => {
    let sent = "null";
    const logged = new Map();   // channel -> ids
    const plugin = () => globalThis.__cinder?.plugins.find(p => p.started && typeof p.messageLog === "function");
    function tell() {
        const p = plugin();
        let rules = null;
        if (p) {
            const { deletes, edits, inline, bots, self, users, channels, guilds } = globalThis.__cinder.runAs(p.name, p.messageLog, p);
            rules = { deletes: !!deletes, edits: !!edits, inline: !!inline, bots: !!bots, self: !!self, users: list(users), channels: list(channels), guilds: list(guilds) };
        }
        const now = JSON.stringify(rules);
        if (now !== sent && host.send("rules", rules)) sent = now;
    }
    return {
        connected: tell,
        again: tell,
        disconnected() { sent = "null"; logged.clear(); },
        from: {
            ids(channel, ids) { if (ids.length) logged.set(channel, ids); else logged.delete(channel); },
            open(message, entry) {
                const p = plugin();
                // The text of an error could hold the message, so only its kind is logged.
                try { if (p?.openHistory) globalThis.__cinder.runAs(p.name, p.openHistory, p, message, entry); } catch (e) { host.log("error", `history: ${e?.name ?? "failed"}`); }
            },
        },
        helpers: {
            MessageLogger: {
                toggleHighlight: id => host.send("toggle", String(id)),
                clearHistory: id => host.send("clear", String(id)),
                historyIds: channel => logged.get(String(channel)) ?? [],
            },
        },
    };
};
