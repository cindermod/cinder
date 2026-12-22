// A double tap on a message. Discord has one of its own, a reaction, and that is what happens unless a plugin
// that is on takes this tap (MessageClickActions replies to it, or edits). Its reply and edit are the ones of
// Discord's swipe on a message, with the same checks: a second double tap takes them back.
// Single and long taps don't come here.
import { messageOf } from "./lib/message.js";
import { settle } from "./lib/rows.js";
import { taps } from "./lib/taps.js";

export default cinder => {
    const done = settle(cinder);
    const look = taps(cinder, handlers => {
        const { getMessageData, handleDoubleTapMessage, handleInitiateReply, handleInitiateEdit } = handlers;
        if (![getMessageData, handleDoubleTapMessage, handleInitiateReply, handleInitiateEdit].every(f => typeof f === "function")) return false;
        const DO = {
            reply: messageId => handleInitiateReply.call(handlers, { nativeEvent: { messageId, triggerHaptic: true } }),
            edit: messageId => handleInitiateEdit.call(handlers, { nativeEvent: { messageId } }),
        };
        // True when a plugin took the tap.
        function taken(event) {
            const id = event.nativeEvent.messageId, data = getMessageData.call(handlers, id);
            // One that is still being sent, or wasn't, has no id of Discord's yet.
            if (!data || !data.message || !data.message.author || /^SEND/.test(data.message.state) && data.message.state !== "SENT") return false;
            const answer = cinder.call("click", messageOf(cinder, data.message, data.messageChannel));
            if (!answer) return false;
            for (const { cmd, id: which } of answer.cmds) if (cinder.own(DO, cmd) && which === data.message.id)
                try { DO[cmd](id); } catch (e) { cinder.report("tap"); }
            return !!answer.prevented;
        }
        handlers.handleDoubleTapMessage = function (event) {
            let was = false;
            try { was = taken(event); } catch (e) { cinder.report("tap"); }
            return was ? undefined : handleDoubleTapMessage.apply(this, arguments);
        };
        return true;
    });
    return { late: true, module(exports, info) { done(info, look(exports, info)); } };
};
