// A double tap on a message in Discord's React Native client (runtime/host/react-native/message.click.js),
// with MessageClickActions from its normal file.
import { startPhone } from "./phone.mjs";
import { makeChat, message, N } from "./phone_chat.mjs";
import { others } from "./phone_discord.mjs";
import { check, done, ok } from "./harness.mjs";

const start = async (options = {}, chatOptions) => {
    const chat = makeChat(chatOptions);
    const p = await startPhone({ system: others(), ...options, discord: chat.files });
    p.shim("@webpack/common").AuthenticationStore.getId = () => "me";
    p.shim("@webpack/common").PermissionStore.can = () => true;
    chat.open(p, "1", [message("10"), message("11", { author: { id: "me", username: "me" } }), message("12", { state: "SENDING" })]);
    await p.settle();
    return { p, chat, tap: id => { chat.tap("handleDoubleTapMessage", { messageId: id, channelId: "1" }); return chat.log.splice(0); } };
};
{   // ---- MessageClickActions ----
    const { p, chat, tap } = await start({ plugins: ["messageClickActions"] });
    check("ready, and it runs", [p.state("message.click"), p.status("MessageClickActions").started], ["yes", true]);
    check("somebody else's: reply, and no reaction", tap("10"), [["reply", "10"]]);
    check("one's own: edit", tap("11"), [["edit", "11"]]);
    check("one that is still being sent is Discord's", tap("12"), [["react", "12"]]);
    check("one that is gone", tap("99"), []);
    chat.tap("handleLongPressMessage", { messageId: "10" });
    check("a long press is as before", chat.log.splice(0), [["sheet", "10"]]);
    p.setPlugin("MessageClickActions", false);
    check("switched off: Discord's reaction", tap("10"), [["react", "10"]]);
}
{   // ---- a phone that can't change messages on screen ----
    const system = others();
    delete system["gateway.inject"];
    delete system["gateway.rewrite"];
    const { p, tap } = await start({ plugins: ["messageClickActions"], system, without: ["gateway.inject", "gateway.rewrite"] });
    check("it runs, with nothing missing", [p.status("MessageClickActions").state, p.status("MessageClickActions").missing, p.status("MessageClickActions").without], ["yes", [], []]);
    check("its page says what phones don't have", p.status("MessageClickActions").notes.length, 1);
    check("reply, edit", [tap("10"), tap("11")], [[["reply", "10"]], [["edit", "11"]]]);
}
{   // ---- its options ----
    const { tap } = await start({ plugins: ["messageClickActions"], settings: { MessageClickActions: { enableDoubleClickToReply: false, requireModifier: true } } });
    check("reply is off: Discord's reaction stays", tap("10"), [["react", "10"]]);
    check("a double tap counts as one with Ctrl", tap("11"), [["edit", "11"]]);
}
{   // ---- a listener that only watches, one that breaks, a runtime that breaks ----
    const { p, tap } = await start();
    let seen;
    p.C.plugins.push({ name: "T", started: true, onMessageClick(m, channel) { seen = [m, channel.guild_id]; } });
    check("watching changes nothing", tap("10"), [["react", "10"]]);
    ok("it sees the message, and nothing of the account", seen[0].author.username === "ann" && seen[1] === "2" && !/not for plugins/.test(JSON.stringify(seen)));
    p.C.plugins.at(-1).onMessageClick = () => { throw Error("broken"); };
    check("a plugin that breaks", tap("10"), [["react", "10"]]);
    for (const answer of [undefined, 5, { cmds: 7, prevented: true }, { cmds: [null], prevented: true }, { cmds: [{ cmd: "toString", id: "10" }], prevented: false }, { cmds: [{ cmd: "reply", id: "11" }], prevented: false }]) {
        p.C.messageClick = () => answer === undefined ? (() => { throw Error("broken"); })() : JSON.stringify(answer);
        check(`an answer that is none: ${JSON.stringify(answer)}`, tap("10"), [["react", "10"]]);
    }
}
{   // ---- a Discord that is different ----
    const { p, chat, tap } = await start({ plugins: ["messageClickActions"] }, {
        without: [`${N}MessagesHandlers.tsx`], files: { [`${N}MessagesHandlers.tsx`]: [() => ({ MessagesHandlers: class {
            constructor() { this.handleDoubleTapMessage = () => chat2.push("react"); }
            replaceCorrectMessageParams() { }
        } }), [], "lazy"] },
    }).catch(e => ({ e }));
    const chat2 = [];
    ok("handlers without a reply: missing, and the tap is Discord's", p && p.state("message.click") === "missing", p && p.state("message.click"));
    chat.screen().handlers.handleDoubleTapMessage({});
    check("Discord's own", chat2, ["react"]);
}
done();
