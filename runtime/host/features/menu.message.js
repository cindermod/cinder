// Entries in the menu of a message, and which of Discord's rows plugins hide there. target: the message the
// client shows, with the names Discord's API uses.
import { menu } from "./lib/menu.js";

const told = new Set();

export default menu(target => [["message", host => {
    // What the client shows is what was pressed. The stores add what only they know (member, deleted).
    const message = JSON.stringify({ ...host.cinder("findMessage", target.id), ...target, channelId: target.channel_id, editedTimestamp: target.edited_timestamp ?? null });
    const entries = [], hide = [];
    for (const { name, started } of globalThis.__cinder.plugins) {
        if (!started) continue;
        try {
            const made = host.cinder("messageMenu", name, message);
            if (!made) continue;
            const { add, hide: hidden } = JSON.parse(made);
            for (const e of add) entries.push({ plugin: name, ...e });
            // Only what its settings list, from the same place as they have it.
            const listed = host.cinder("hidesRows", name), said = hidden.filter(id => listed.includes(id));
            hide.push(...said);
            if (said.length < hidden.length && !told.has(name)) {
                told.add(name);
                host.log("info", `${name}: ${hidden.filter(id => !said.includes(id)).join(", ")} stays in the menu, because hidesMenuItems doesn't name it`);
            }
        } catch (e) { host.log("error", `${name}: ${e?.name ?? "failed"}`); }   // its text could hold the message
    }
    return { entries, hide };
}]]);
