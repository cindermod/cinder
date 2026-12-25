// Only for replay runs: a plugin that protects something and gets into trouble on purpose, each way a
// real one could. It replaces "rawword" by "cleanword" in messages and file names, so "rawword" at the server means that
// something left unchecked. Words that make it fail:
//   late-request / broken-request   on the request, in its 150 ms: runs out of time / throws (also in a file name)
//   late-enter / broken-enter       at Enter in the message box
import definePlugin from "@utils/types";

const busy = ms => { for (const end = Date.now() + ms; Date.now() < end;); };
function trouble(text, where) {
    if (text.includes(`late-${where}`)) busy(1500);
    if (text.includes(`broken-${where}`)) throw new Error("on purpose");
}
const clean = text => text.replaceAll("rawword", "cleanword");

export default definePlugin({
    name: "ReplaySlow",
    description: "Only for replay runs in a disposable machine.",
    authors: [{ name: "Cinder", id: 0n }],
    protects: "the test words",
    onBeforeMessageSend(channelId, message) { trouble(message.content, "enter"); },
    httpRequest: {
        "POST /channels/:id/messages"(body) {
            const text = JSON.stringify(body);
            trouble(text, "request");
            return JSON.parse(clean(text));
        },
        "PATCH /channels/:id/messages/:id"(body) {
            const text = JSON.stringify(body);
            trouble(text, "request");
            return JSON.parse(clean(text));
        },
        "POST /channels/:id/attachments"(body) {
            const text = JSON.stringify(body);
            trouble(text, "request");
            return JSON.parse(clean(text));
        },
    },
});
