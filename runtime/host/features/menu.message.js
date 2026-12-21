// Entries in the menu of a message. target: the message the client shows, with the names Discord's API uses.
import { menu } from "./lib/menu.js";

export default menu(target => [["message", host => {
    // What the client shows is what was pressed. The stores add what only they know (member, deleted).
    const message = JSON.stringify({ ...host.cinder("findMessage", target.id), ...target, channelId: target.channel_id, editedTimestamp: target.edited_timestamp ?? null });
    const entries = [];
    for (const { name, started } of globalThis.__cinder.plugins) {
        if (!started) continue;
        try {
            const made = host.cinder("messageMenu", name, message);
            if (made) for (const e of JSON.parse(made).add) entries.push({ plugin: name, ...e });
        } catch (e) { host.log("error", `${name}: ${e?.name ?? "failed"}`); }   // its text could hold the message
    }
    return entries;
}]]);
