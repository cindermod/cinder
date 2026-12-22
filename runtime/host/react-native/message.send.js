// Messages the user types or edits go through the plugins before Discord makes a request of them.
// Discord: modules/messages' action creators (sendMessage, editMessage), used by the chat input.

// Where Discord says a message comes from when the user didn't type its text: one that failed and
// is sent again (it went through the plugins the first time), links, and things without text.
const NOT_TYPED = new Set(["explicit_retry", "gif_reply", "sticker_reply", "voice_message", "poll_creation",
    "app_command", "activity_share", "gifting", "greet", "send_wave"]);
import { putBack, takeBack, takeSent, written } from "./lib/composer.js";
import { areUploaded, follow, pass, rename, sendAnew, together } from "./lib/filenames.js";
import { filesRun } from "./lib/http.js";
import { isAsked, question } from "./lib/note.js";

const SEND = "POST /channels/:id/messages", EDIT = "PATCH /channels/:id/messages/:id";
const ACTIONS = "actions/MessageActionCreators.tsx";
const NAMES = ["sendMessage", "editMessage", "_sendMessage", "getSendMessageOptions"];

export default cinder => {
    // The first message to someone is sent twice by Discord: it makes the channel, then calls
    // sendMessage again with the same message. Each message object goes through the plugins once.
    const handled = new WeakSet();
    let listening;   // the kinds that plugins want to see. undefined: the runtime hasn't said yet
    // Without an answer a message goes out as Discord wrote it: a broken Cinder must not keep anyone from using
    // Discord. Only when a plugin that is on protects something in it, it is held: for a plugin that protects files, only
    // a message with files. The runtime says that too (guarded), but when it is what fails, only the saved settings are
    // right. An edit has no new files, so it isn't held for those. The names that go out are checked in lib/http.js.
    const guardOf = (kind, options) => cinder.protectors(kind === "edit" ? EDIT : SEND).find(g => !g.files || kind === "send" && filesOf(options).length > 0);

    // The files of a message. Discord takes their names from here when it makes the request.
    const filesOf = o => o && Array.isArray(o.attachmentsToUpload) ? o.attachmentsToUpload.filter(f => f && typeof f.filename === "string") : [];

    // What a plugin sees is the body of the request (as on desktop); options is Discord's name for the rest.
    // Without the text and the names of the files, unless a plugin that is on reads messages. As long as the runtime hasn't
    // said so, none does.
    const bodyOf = (kind, message, options) => {
        const o = options || {}, bare = cinder.contents() !== true && !guardOf(kind, options);
        const body = bare ? { bare, tts: !!message.tts } : { content: message.content, tts: !!message.tts };
        if (o.messageReference) body.message_reference = o.messageReference;
        if (o.allowedMentions) body.allowed_mentions = o.allowedMentions;
        if (o.stickerIds) body.sticker_ids = o.stickerIds;
        if (o.flags) body.flags = o.flags;
        const files = filesOf(o);
        if (files.length && !bare) body.attachments = files.map((f, i) => ({ id: String(i), filename: f.filename }));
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
        // A message that doesn't go out is in the box again. One that Discord sent by itself, for example once more after
        // an error, goes there too: it is nowhere else.
        const from = fromBox || namesOnly && written({ text: message.content, params: { channel: { id: channelId } } });
        const files = options && options.attachmentsToUpload || [];
        const back = () => { if (from) putBack(cinder, from, files); return new Promise(() => { }); };
        sendAnew(filesOf(options));   // what the user has allowed was for another message
        // Nobody wants to see it: then it isn't shown to anybody. The runtime said so, and nothing in it is protected.
        const unseen = listening && !listening.includes(kind) && !guardOf(kind, options), before = unseen ? { bare: true } : bodyOf(kind, message, options);
        if (unseen || namesOnly && before.bare) return go(message, options);
        if (namesOnly) Object.assign(before, { content: "", tts: false });
        // What a plugin protects in it would go out without that. The message is in the box again while the user is asked, so
        // nothing is lost whatever happens meanwhile, and goes on from there.
        const hold = (guard, why) => {
            cinder.report("held-message");
            back();
            // One question at a time in a chat. What comes meanwhile stays in the box.
            const place = `message ${channelId}`;
            if (isAsked(guard, place)) return new Promise(() => { });
            return question(cinder, guard, why, place, !!from).then(answer => {
                if (answer === "no" || from && !takeBack(cinder, from, files)) return new Promise(() => { });
                if (answer === "again") return attempt();
                // This one, as it was typed, and its files with their names.
                cinder.report("anyway-message");
                const allowed = pass(filesOf(options), channelId);
                handled.add(message);
                const sent = go(message, options);
                follow(allowed, sent);
                return sent;
            });
        };
        function use(answer) {
            const after = answer && answer.body;
            // An answer that makes no sense is none: nobody knows what a plugin protected in it.
            const out = answer && typeof answer === "object" && (after === undefined || after && (before.bare || typeof after.content === "string")) ? answer : undefined;
            if (!out) {
                const guard = guardOf(kind, options);
                if (guard) return hold(guard, "silent");
                cinder.report("unanswered");
            } else if (out.cancel) {
                const guard = out.failed && guardOf(kind, options);
                if (guard) return hold(guard, "failed");
                cinder.report("cancelled");
                return back();
            }
            // An answer, but not from the plugin that protects the files.
            const guard = out && fresh() && guardOf(kind, options);
            if (guard && guard.files && !(out.saw || []).includes(guard.name)) {
                // It may be starting: switched on just now, or with the app. Once.
                const run = !waited && filesRun();
                waited = true;
                return typeof run === "boolean" ? hold(guard, "idle") : run.then(yes => yes || !guardOf(kind, options) ? ask() : hold(guard, "idle"));
            }
            const names = after && Array.isArray(after.attachments) ? after.attachments : [];
            filesOf(options).forEach((f, i) => {
                const name = names[i] && names[i].filename;
                if (typeof name === "string" && name && name !== f.filename) try { rename(f, name); } catch (e) { cinder.report("name"); }
            });
            if (!out || !after) { handled.add(message); return go(message, options); }
            if (namesOnly) { handled.add(message); return go(message, options); }
            const changed = Object.assign({}, message, { content: before.bare ? message.content : after.content, tts: !!after.tts });
            let rest = options;
            for (const [field, name] of FIELDS)
                if (JSON.stringify(after[field]) !== JSON.stringify(before[field])) rest = Object.assign({}, rest, { [name]: after[field] });
            handled.add(changed);
            return go(changed, rest);
        }
        let waited;
        // Files that are uploaded have been asked about already.
        const fresh = () => !areUploaded(filesOf(options));
        function attempt() {
            const guard = guardOf(kind, options), why = guard && cinder.whyNot(guard);
            waited = false;
            return why && !(guard.files && !fresh()) ? hold(guard, why) : ask();
        }
        function ask() {
            const out = cinder.call("message", { kind, channelId, messageId, body: before, asks: true });
            return out && out.pending !== undefined ? cinder.later(out.pending).then(use) : use(out);
        }
        return attempt();
    }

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

    // Discord has renamed something, so no message comes through here, and each upload would have a question of its own.
    // This only notes which files Discord sends together: its function gets the very same objects. When this part is left
    // out after a crash, that isn't there either: such a start stays as close to plain Discord as it can.
    function note(actions) {
        const { sendMessage } = actions;
        actions.sendMessage = function (channelId, message, wait, options) {
            let noted;
            try {
                const files = filesOf(options);
                if (files.length > 1 && cinder.protectors().some(g => g.names)) noted = together(files, channelId);
            } catch (e) { cinder.report("files"); }
            const sent = sendMessage.apply(this, arguments);
            if (noted) follow(noted, sent);
            return sent;
        };
    }

    // The message box must depend on a module we hooked. Until it does, whatever looks like the
    // message module is hooked as well: an object that only resembles it may load first.
    const hooked = [];
    let composerDeps;
    const check = () => { if (composerDeps && hooked.some(id => Array.prototype.includes.call(composerDeps, id))) cinder.ready(); };
    return {
        late: true,   // the message box's part loads with the first message
        on: {
            listening(kinds) { listening = kinds; },
        },
        module(exports, { id, path, deps }) {
            const actions = cinder.value(exports, "default");
            if (actions && NAMES.every(k => typeof cinder.value(actions, k) === "function")) {
                hook(actions);
                hooked.push(id);
                cinder.report("messages");
                check();
            } else if (path === ACTIONS && typeof cinder.value(actions, "sendMessage") === "function") note(actions);
            if (cinder.own(exports, "chatInputHandleSendText")) {
                composerDeps = deps;
                check();
                // The message box is there, and what it sends with isn't what we know: then it won't come any more.
                setTimeout(() => cinder.overdue("message.send"), 10000);
            }
        },
    };
};
