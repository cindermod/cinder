/*
 * Cinder port of Vencord's PreviewMessage (Devs.Aria).
 *
 * Vencord adds a chat bar button that shows your draft as a message only you see. Phoenix's chat
 * bar cannot take buttons and its draft is not readable before you send, so on Cinder you type
 * /preview followed by the message: it is shown the same way (as you, only visible to you) and
 * nothing is sent. Attachments are not previewed.
 */

import { ApplicationCommandInputType, RequiredMessageOption, sendBotMessage } from "@api/Commands";
import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";
import { UserStore } from "@webpack/common";

export default definePlugin({
    name: "PreviewMessage",
    description: "Lets you preview your message before sending it. Type /preview and your message",
    authors: [Devs.Aria],
    commands: [{
        name: "preview",
        description: "Shows your message as it would look, only to you",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [RequiredMessageOption],
        execute(args: any[], { channel }: any) {
            const me = UserStore.getCurrentUser();
            sendBotMessage(channel.id, {
                content: args[0]?.value ?? "",
                author: me && {
                    id: me.id, username: me.username, global_name: me.globalName ?? me.global_name ?? null,
                    discriminator: me.discriminator ?? "0", avatar: me.avatar ?? null, bot: false,
                },
            });
        },
    }],
});
