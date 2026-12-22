// The name in the line above a reply. That line is a small message of its own inside the data of the row.
import { drawn } from "./lib/drawn.js";
import { rows, settle, words } from "./lib/rows.js";

export default cinder => {
    const list = rows(cinder), done = settle(cinder);
    const names = drawn(cinder, ids => list.again(ids), { started: () => list.ask(), onlyWords: true });
    list.add({
        wanted: () => names.wanted,
        change({ referencedMessage }, { id, message }) {
            // One that is deleted or not loaded has only a sentence of Discord's.
            const answered = referencedMessage && referencedMessage.message;
            if (!answered || typeof answered.username !== "string") return undefined;
            const name = words(names.get(id, { id: answered.id, channel_id: answered.channelId, guild_id: message.guild_id, author: { id: answered.authorId } }, answered.username, { id }));
            // A copy: Discord may keep its own for the next time.
            return name ? { referencedMessage: Object.assign({}, referencedMessage, { message: Object.assign({}, answered, { username: name }) }) } : undefined;
        },
    });
    return { late: true, module(exports, info) { done(info, list.look(exports, info)); }, on: names.on };
};
