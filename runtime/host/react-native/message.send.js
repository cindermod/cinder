// Messages the user types or edits go through the plugins before Discord makes a request of them.
// Discord: modules/messages' action creators (sendMessage, editMessage), used by the chat input.

// Where Discord says a message comes from when the user didn't type its text: one that failed and
// is sent again (it went through the plugins the first time), links, and things without text.
const NOT_TYPED = new Set(["explicit_retry", "gif_reply", "sticker_reply", "voice_message", "poll_creation",
    "app_command", "activity_share", "gifting", "greet", "send_wave"]);
import { putBack, takeSent } from "./lib/composer.js";
import { note, offer } from "./lib/note.js";

const SEND = "POST /channels/:id/messages";
const NAMES = ["sendMessage", "editMessage", "_sendMessage", "getSendMessageOptions"];

const stem = name => name.replace(/^.*\//, "").replace(/\.[^.]*$/, "");   // "<id>/a.png" -> "a"
// Discord converts pictures and videos while it uploads them, which can be after this, and then names the file
// anew by what it was called on the device. What a plugin named it stays; only the ending follows.
function rename(file, name) {
    const dot = name.lastIndexOf("."), base = dot > 0 ? name.slice(0, dot) : name, device = file.filename;
    let now = name;
    Object.defineProperty(file, "filename", {
        configurable: true, enumerable: true, get: () => now,
        set(next) {
            const ending = typeof next === "string" && next !== device && /\.[A-Za-z0-9]{1,8}$/.exec(next);
            if (ending) now = base + ending[0];
        },
    });
}

export default cinder => {
    // The first message to someone is sent twice by Discord: it makes the channel, then calls
    // sendMessage again with the same message. Each message object goes through the plugins once.
    const handled = new WeakSet();
    const renamed = new Map();   // "channel/name" -> the name a file was uploaded under, for a message nobody looks at any more
    let listening;   // the kinds that plugins want to see. undefined: the runtime hasn't said yet
    // Without an answer a message goes out as Discord wrote it: a broken Cinder must not keep anyone from using
    // Discord. Only when a plugin that is on protects something in messages it is held. The runtime says that too
    // (guarded), but when it is what fails, only the saved settings are right.
    const isGuarded = () => cinder.isOn("Cinder") && cinder.guarded().length > 0;

    // The files of a message. Discord takes their names from here when it makes the request.
    const filesOf = o => o && Array.isArray(o.attachmentsToUpload) ? o.attachmentsToUpload.filter(f => f && typeof f.filename === "string") : [];

    // What a plugin sees is the body of the request (as on desktop); options is Discord's name for the rest.
    // While no plugin that is on reads messages, without the text and the names of the files.
    const bodyOf = (message, options) => {
        const o = options || {}, bare = cinder.contents() === false && !isGuarded();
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
        // Nobody wants to see it: then it isn't shown to anybody. The runtime said so, and nothing has crashed.
        const unseen = listening && !listening.includes(kind) && !isGuarded(), before = unseen ? { bare: true } : bodyOf(message, options);
        if (before.bare) for (const f of filesOf(options)) {
            // By what it was uploaded as, where Discord says so: a file that it converted can have another name here.
            const up = typeof f.uploadedFilename === "string" ? stem(f.uploadedFilename) : undefined;
            const key = up && [...renamed.keys()].find(k => k.startsWith(`${channelId}/`) && stem(renamed.get(k)) === up) || `${channelId}/${f.filename}`;
            if (renamed.has(key)) { rename(f, renamed.get(key)); renamed.delete(key); }
        }
        if (unseen) return go(message, options);
        if (namesOnly && before.bare) return go(message, options);
        if (namesOnly) Object.assign(before, { content: "", tts: false });
        const use = answer => {
            const after = answer && answer.body;
            // An answer that makes no sense is none: nobody knows what a plugin protected in it.
            const out = answer && typeof answer === "object" && (after === undefined || after && (before.bare || typeof after.content === "string")) ? answer : undefined;
            const held = !out && isGuarded();
            if (!out) cinder.report(held ? "held" : "unanswered");
            if (held) note(cinder);
            if (out ? out.cancel : held) {
                if (out) cinder.report("cancelled");
                back();
                return new Promise(() => { });
            }
            if (!out || !after) { handled.add(message); return go(message, options); }
            const files = filesOf(options), names = Array.isArray(after.attachments) ? after.attachments : [];
            files.forEach((f, i) => {
                const name = names[i] && names[i].filename;
                if (typeof name === "string" && name && name !== f.filename) rename(f, name);
            });
            if (namesOnly) { handled.add(message); return go(message, options); }
            const changed = Object.assign({}, message, { content: before.bare ? message.content : after.content, tts: !!after.tts });
            let rest = options;
            for (const [field, name] of FIELDS)
                if (JSON.stringify(after[field]) !== JSON.stringify(before[field])) rest = Object.assign({}, rest, { [name]: after[field] });
            handled.add(changed);
            return go(changed, rest);
        };
        const out = cinder.call("message", { kind, channelId, messageId, body: before });
        return out && out.pending !== undefined ? cinder.later(out.pending).then(use) : use(out);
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

    // The message box must depend on a module we hooked. Until it does, whatever looks like the
    // message module is hooked as well: an object that only resembles it may load first.
    const hooked = [];
    let composerDeps;
    const check = () => { if (composerDeps && hooked.some(id => Array.prototype.includes.call(composerDeps, id))) cinder.ready(); };
    return {
        late: true,   // the message box's part loads with the first message
        on: {
            listening(kinds) { listening = kinds; },
            renamed(list) { for (const [channel, name, now] of list) renamed.set(`${channel}/${name}`, now); },
        },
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
