// Only for replay runs in the disposable machine, where guest/run.mjs copies it into Cinder's userplugins.
// Answers the check script's questions about Cinder's own state, one log line each. It
// writes texts and ids into the log, so it must never be on a real account; it does nothing for any account but the made-up one.
import definePlugin from "@utils/types";
import { DraftStore, DraftType, MessageStore, NavigationRouter, SelectedChannelStore, UserStore } from "@webpack/common";

const answers = {
    open: ({ guild, channel }) => (NavigationRouter.transitionToGuild(guild, channel), true),
    channel: () => SelectedChannelStore.getChannelId() ?? null,
    draft: () => DraftStore.getDraft(SelectedChannelStore.getChannelId(), DraftType.ChannelMessage),
    message: ({ channel, id }) => { const m = MessageStore.getMessage(channel, id); return m ? { content: m.content, deleted: !!m.deleted } : null; },
};

export default definePlugin({
    name: "ReplayProbe",
    description: "Only for replay runs in a disposable machine.",
    authors: [{ name: "Cinder", id: 0n }],
    flux: {
        CINDER_REPLAY(e) {
            if (!UserStore.getCurrentUser()?.email?.endsWith("@replay.invalid")) return;
            let out;
            try { out = answers[e.what] ? { value: answers[e.what](e) } : { error: "no such question" }; } catch (x) { out = { error: String(x?.message ?? x) }; }
            // As character codes: the log takes ids and addresses out of its lines, and this must get through as it is.
            console.log(`replay ${e.n} ${JSON.stringify(out).split("").map(c => c.charCodeAt(0).toString(36)).join(".")}`);
        },
    },
});
