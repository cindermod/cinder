// The rows of the private chats: MessagesItemChannelBase({ channel }) is the row, which VoiceOver reads as one
// text, and MessagesItemChannelContent({ channel }) what is right of the picture, with the name in a box that
// also has the server tag. Only chats with one person: a group has no user that plugins could mean.
import { beside, lists, put } from "./lib/lists.js";

const LIST = "modules/main_tabs_v2/native/tabs/messages/";

export default cinder => {
    const row = lists(cinder);
    // Records of Discord's know this themselves.
    const about = channel => channel && channel.isDM() && { id: channel.id, question: [channel.id, channel.getRecipientId()] };
    return {
        late: true,
        several: true,
        on: row.on,
        module(exports, { path }) {
            if (path === `${LIST}Messages.tsx`) row.list(exports, "default");
            if (path === `${LIST}items/channel/MessagesItemChannelBase.tsx`) row.component(exports, "default", (tree, { channel }) => {
                const chat = about(channel);
                return chat && put(cinder, tree, p => p.accessibilityRole === "button", element =>
                    row.h(row.Labelled, Object.assign({ element, say: (label, text) => `${label}, ${text}` }, chat)), 2);
            });
            if (path !== `${LIST}items/channel/MessagesItemChannelContent.tsx`) return;
            const hooked = row.component(exports, "default", (tree, { channel }) => {
                const chat = about(channel);
                // The name of a chat always ends in "..." when it is too long.
                return chat && beside(cinder, tree, p => p.lineClamp === 1 && p.ellipsizeMode === "tail", row.h(row.After, Object.assign({ key: "cinder" }, chat)));
            });
            if (hooked) cinder.ready(); else cinder.missing();
        },
    };
};
