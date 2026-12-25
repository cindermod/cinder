// Only for replay runs in the disposable machine, where guest/run.mjs copies it into Cinder's userplugins.
// Answers the check script's questions about Cinder's own state, one log line each. It
// writes texts and ids into the log, so it must never be on a real account; it does nothing for any account but the made-up one.
import definePlugin from "@utils/types";
import * as Common from "@webpack/common";
import * as Stores from "cinder/stores";
import * as Settings from "@api/Settings";
import * as PluginManager from "@api/PluginManager";
import * as Commands from "@api/Commands";
import * as ContextMenu from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import * as MessageEvents from "@api/MessageEvents";
import * as Notices from "@api/Notices";
import * as Notifications from "@api/Notifications";
import * as Discord from "@utils/discord";
import * as Misc from "@utils/misc";
import * as Modal from "@utils/modal";

const { DraftStore, DraftType, MessageStore, NavigationRouter, SelectedChannelStore, UserStore } = Common;
// What a script's own code (run) can use by name: everything a plugin can import, and Cinder's two own objects
// (c, which the modules are built on, and n, the native side).
const scope = { ...Stores, ...Misc, ...Modal, ...Notices, ...Notifications, ...DataStore, ...Commands, ...ContextMenu, ...MessageEvents, ...Discord, ...PluginManager, ...Settings, ...Common, c: globalThis.__cinder, n: globalThis.__native };

// A value as JSON can hold it: a store's objects are big and point at each other.
function plain(v, depth = 6, seen = []) {
    if (typeof v === "bigint") return String(v);
    if (typeof v === "function") return `<function ${v.name}>`;
    if (v === null || typeof v !== "object") return v === undefined && depth < 6 ? "<undefined>" : v;
    if (seen.includes(v)) return "<itself>";
    if (depth === 0) return "<more>";
    if (v instanceof Error) return `<${v.name}: ${v.message}>`;
    if (v instanceof Date) return v.toISOString();
    const inside = [...seen, v], next = x => plain(x, depth - 1, inside);
    if (Array.isArray(v)) return v.map(next);
    if (v instanceof Set) return [...v].map(next);
    if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [String(k), next(x)]));
    const out = {};
    for (const k in v) { let x; try { x = v[k]; } catch (e) { x = e; } out[k] = next(x); }
    return out;
}


const answers = {
    open: ({ guild, channel }) => (NavigationRouter.transitionToGuild(guild, channel), true),
    channel: () => SelectedChannelStore.getChannelId() ?? null,
    draft: () => DraftStore.getDraft(SelectedChannelStore.getChannelId(), DraftType.ChannelMessage),
    // Runs a script's code: an expression, or statements with `return`. A promise is waited for.
    run({ code }) {
        const make = body => new Function("scope", `with (scope) return (async () => { ${body}\n})()`);
        let f;
        try { f = make(`return (${code}\n);`); } catch { f = make(code); }
        return f(scope).then(v => plain(v));
    },
    message: ({ channel, id }) => { const m = MessageStore.getMessage(channel, id); return m ? { content: m.content, deleted: !!m.deleted } : null; },
};

export default definePlugin({
    name: "ReplayProbe",
    description: "Only for replay runs in a disposable machine.",
    authors: [{ name: "Cinder", id: 0n }],
    flux: {
        CINDER_REPLAY(e) {
            if (!UserStore.getCurrentUser()?.email?.endsWith("@replay.invalid")) return;
            const reply = out => {
                // As character codes: the log takes ids and addresses out of its lines, and this must get through as it is.
                const text = JSON.stringify(out).split("").map(c => c.charCodeAt(0).toString(36)).join(".");
                // One log line holds 16 KB; more comes in parts.
                const parts = text.match(/.{1,12000}(?=\.|$)/g).map(p => p.replace(/^\./, ""));
                parts.forEach((p, i) => console.log(`replay ${e.n} ${parts.length > 1 ? `${i + 1}/${parts.length} ` : ""}${p}`));
            };
            const failed = x => reply({ error: `${x?.name ?? "Error"}: ${x?.message ?? x}${x?.stack ? `\n${x.stack}` : ""}` });
            if (!answers[e.what]) return reply({ error: "no such question" });
            try {
                const value = answers[e.what](e);
                if (typeof value?.then === "function") value.then(v => reply({ value: v }), failed); else reply({ value });
            } catch (x) { failed(x); }
        },
    },
});
