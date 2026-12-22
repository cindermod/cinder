// Messages the user types or edits go through the plugins before Discord makes a request of them.
// Discord: modules/messages' action creators (sendMessage, editMessage), used by the chat input.

// Where Discord says a message comes from when the user didn't type its text: one that failed and
// is sent again (it went through the plugins the first time), links, and things without text.
const NOT_TYPED = new Set(["explicit_retry", "gif_reply", "sticker_reply", "voice_message", "poll_creation",
    "app_command", "activity_share", "gifting", "greet", "send_wave"]);
import { putBack, takeSent } from "./lib/composer.js";
import { named, proven, rename, sendsFiles } from "./lib/filenames.js";
import { checkLast } from "./lib/http.js";
import { note, offer } from "./lib/note.js";

const SEND = "POST /channels/:id/messages";
const NAMES = ["sendMessage", "editMessage", "_sendMessage", "getSendMessageOptions"];

export default cinder => {
    // The first message to someone is sent twice by Discord: it makes the channel, then calls
    // sendMessage again with the same message. Each message object goes through the plugins once.
    const handled = new WeakSet();
    // Without an answer a message goes out as Discord wrote it: a broken Cinder must not keep anyone from using
    // Discord. Only when a plugin that is on protects something in messages it is held. The runtime says that too
    // (guarded), but when it is what fails, only the saved settings are right.
    const isGuarded = () => cinder.isOn("Cinder") && cinder.guarded().length > 0;

    // The files of a message. Discord takes their names from here when it makes the request.
    const filesOf = o => o && Array.isArray(o.attachmentsToUpload) ? o.attachmentsToUpload.filter(f => f && typeof f.filename === "string") : [];

    // What a plugin sees is the body of the request (as on desktop); options is Discord's name for the rest.
    const bodyOf = (message, options) => {
        const o = options || {};
        const body = { content: message.content, tts: !!message.tts };
        if (o.messageReference) body.message_reference = o.messageReference;
        if (o.allowedMentions) body.allowed_mentions = o.allowedMentions;
        if (o.stickerIds) body.sticker_ids = o.stickerIds;
        if (o.flags) body.flags = o.flags;
        const files = filesOf(o);
        if (files.length) body.attachments = files.map((f, i) => ({ id: String(i), filename: f.filename }));
        return body;
    };
    const FIELDS = [["allowed_mentions", "allowedMentions"], ["flags", "flags"]];

    // Calls go(message, options) with what the plugins made of them, now or when they are done.
    // A cancelled message is never sent; the promise its sender gets stays open, so nothing goes on
    // as if there were a sent message. One from the message box goes back there.
    function through(kind, channelId, messageId, message, options, go) {
        const fromBox = kind === "send" && takeSent(channelId);
        const location = options && options.location;
        if (!message || typeof message.content !== "string" || !message.content && !filesOf(options).length || typeof channelId !== "string" ||
            handled.has(message)) return go(message, options);
        // Of these the plugins only name the files, the same as in the upload.
        const namesOnly = NOT_TYPED.has(location);
        if (namesOnly && !filesOf(options).length) return go(message, options);
        // Files would go out without what a plugin protects in them, when a crash has switched that plugin off.
        // A message that doesn't go out is in the box again. One that Discord sent by itself, for example once more after
        // an error, goes there too: it is nowhere else.
        const back = () => {
            const from = fromBox || namesOnly && { text: message.content, params: { channel: { id: channelId } } };
            if (from) putBack(cinder, from, options && options.attachmentsToUpload || []);
        };
        const off = filesOf(options).length && cinder.isOn("Cinder") && cinder.crashed(SEND);
        if (off) {
            cinder.report("held");
            back();
            offer(cinder, off);
            return new Promise(() => { });
        }
        const before = bodyOf(message, options);
        if (namesOnly) Object.assign(before, { content: "", tts: false });
        const use = answer => {
            const after = answer && answer.body;
            // An answer that makes no sense is none: nobody knows what a plugin protected in it.
            const out = answer && typeof answer === "object" && (after === undefined || after && typeof after.content === "string") ? answer : undefined;
            const held = !out && isGuarded();
            if (!out) cinder.report(held ? "held" : "unanswered");
            if (held) note(cinder);
            if (out ? out.cancel : held) {
                if (out) cinder.report("cancelled");
                back();
                return new Promise(() => { });
            }
            const names = after && Array.isArray(after.attachments) ? after.attachments : [];
            filesOf(options).forEach((f, i) => {
                const was = f.filename, name = names[i] && names[i].filename, now = typeof name === "string" && name ? name : was;
                // A file that can't be named goes no further than the last look at it (below).
                if (now !== was) try { rename(f, now); } catch (e) { cinder.report("name"); }
                named(channelId, f, was, now);
            });
            if (!out || !after) { handled.add(message); return go(message, options); }
            if (namesOnly) { handled.add(message); return go(message, options); }
            const changed = Object.assign({}, message, { content: after.content, tts: !!after.tts });
            let rest = options;
            for (const [field, name] of FIELDS)
                if (JSON.stringify(after[field]) !== JSON.stringify(before[field])) rest = Object.assign({}, rest, { [name]: after[field] });
            handled.add(changed);
            return go(changed, rest);
        };
        const out = cinder.call("message", { kind, channelId, messageId, body: before });
        return out && out.pending !== undefined ? cinder.later(out.pending).then(use) : use(out);
    }

    // The last look, in the request that sends the message: a plugin that hides the names of files must have done it.
    checkLast((route, channel, body) => {
        if (!sendsFiles(route)) return true;
        const guard = cinder.isOn("Cinder") && cinder.guard(SEND);
        if (!guard || proven(route, channel, body)) return true;
        cinder.report("names-differ");
        note(cinder, `Not sent: ${guard.name} protects ${guard.what}, but a file would have gone out without that. Try again, or switch that plugin off.`);
        return false;
    });

    // The counts tell a send that never came here from one the plugins left alone.
    function hook(actions) {
        const { sendMessage, editMessage, _sendMessage } = actions;
        actions.sendMessage = function (channelId, message, wait, options, ...rest) {
            cinder.report("send");
            return through("send", channelId, undefined, message, options, (m, o) => sendMessage.call(this, channelId, m, wait, o, ...rest));
        };
        actions.editMessage = function (channelId, messageId, message, ...rest) {
            cinder.report("edit");
            return through("edit", channelId, messageId, message, undefined, m => editMessage.call(this, channelId, messageId, m, ...rest));
        };
        actions._sendMessage = function (...args) {
            cinder.report("inner");
            return _sendMessage.apply(this, args);
        };
    }

    // The message box must depend on a module we hooked. Until it does, whatever looks like the
    // message module is hooked as well: an object that only resembles it may load first.
    const hooked = [];
    let composerDeps;
    const check = () => { if (composerDeps && hooked.some(id => Array.prototype.includes.call(composerDeps, id))) cinder.ready(); };
    return {
        late: true,   // the message box's part loads with the first message
        module(exports, { id, deps }) {
            const actions = cinder.value(exports, "default");
            if (actions && NAMES.every(k => typeof cinder.value(actions, k) === "function")) {
                hook(actions);
                hooked.push(id);
                cinder.report("messages");
                check();
            }
            if (cinder.own(exports, "chatInputHandleSendText")) {
                composerDeps = deps;
                check();
            }
        },
    };
};
