import { sendBotMessage } from "@api/Commands";
import definePlugin from "@utils/types";

const totals = new Map<string, number>();
export const count = (id: string) => totals.get(id) ?? 0;

export default definePlugin({
    name: "SessionCount",
    description: "Count non-bot message events per channel",
    authors: [{ name: "You", id: 0n }],
    privacy: [],
    security: [],

    flux: {
        MESSAGE_CREATE({ channelId, message }) {
            if (!channelId || !message?.author || message.author.bot) return;
            totals.set(channelId, count(channelId) + 1);
        }
    },

    commands: [{
        name: "sessioncount",
        description: "Show this channel's count",
        execute(_, { channel }) {
            sendBotMessage(channel.id, {
                content: "Message events: " + count(channel.id)
            });
        }
    }],

    stop() {
        totals.clear();
    }
});
