// Rows on a fake phone without Discord: the runtime's halves of what is drawn often (runtime/host/features), with the client's
// side that a React Native half uses (react-native/lib/drawn.js).
import { startPhone } from "./phone.mjs";
import { drawn } from "../host/react-native/lib/drawn.js";

export const IDS = ["text.messageHeader", "text.authorName", "text.replyName", "image.inline", "slot.message", "message.click",
    "text.memberRow", "text.dmRow", "text.channelRow", "text.typing", "color.user", "slot.serverList", "slot.account", "slot.settingsFooter",
    "gateway.events"];   // the plugins below need it
// A phone whose client has these features (also: more of them), and a row for each: row(id).get(key, ...question) is what a half calls
// while Discord draws; row(id).again has the keys to draw again.
export async function client({ also = [], ...options } = {}) {
    const ids = [...IDS, ...also], p = await startPhone({ client: ids, ...options });
    for (const id of ids) p.client.state(id, "yes");
    const rows = new Map();
    p.row = id => {
        if (!rows.has(id)) {
            const again = [];
            rows.set(id, { again, ...drawn({ post: (name, ...args) => p.client.from(id, name, ...args) }, keys => again.push(...keys)) });
        }
        return rows.get(id);
    };
    p.draw = async () => {   // everything on its way arrives
        await p.settle();
        for (const [id, name, ...args] of p.sent.splice(0)) if (name === "answers") p.row(id).on.answers(...args); else if (name === "set") p.sets.push([id, name, ...args]);
    };
    p.sets = [];
    p.change = async () => { globalThis.__native.requestRedraw(); p.tick(60); await p.draw(); };
    await p.draw();
    return p;
}
