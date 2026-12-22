// Discord's message box for the phone tests: the modules lib/composer.js, commands.js and slot.chatbar.js look for,
// with the exports and the order of things of Discord 359.0, written anew. Sending first empties the box, its
// files and its reply, and only then calls sendMessage, like Discord does.
//   const box = makeBox();  startPhone({ discord: { ...makeDiscord().files, ...box.files } })
//   box.open(phone, "1")      the chat of a channel on screen: { root, type(text), send(), text() }
//   box.sent                  what Discord would send: [channelId, message, options]
import { React, jsxRuntime, mount } from "./phone_react.mjs";

const { jsx, jsxs } = jsxRuntime;
const IN = "modules/chat_input/native/";
export const PATHS = { send: `${IN}accessories/ChatInputSendUtils.tsx`, refs: `${IN}useChatInputRefs.tsx`, actions: `${IN}action_buttons/ChatInputActions.tsx`, builtIns: "modules/application_commands/ApplicationCommandBuiltIns.tsx" };

export function makeBox() {
    const sent = [], drafts = new Map(), uploads = new Map(), replies = new Map(), changes = new Set();
    const store = make => () => ({ default: new (class { constructor() { Object.assign(this.constructor.prototype, make); } })() });
    const files = {
        "stores/DraftStore.tsx": () => ({ DraftType: { ChannelMessage: 0, SlashCommand: 5 }, ...store({ getDraft: (id, type) => type === 0 ? drafts.get(id) ?? "" : "", addChangeListener(f) { changes.add(f); } })() }),
        "actions/DraftActionCreators.tsx": () => ({ default: { saveDraft(id, text, type) { if (type === 0) { if (text) drafts.set(id, text); else drafts.delete(id); for (const f of changes) f(); } } } }),
        "stores/UploadAttachmentStore.tsx": store({ getUploadCount: id => (uploads.get(id) ?? []).length, getUploads: id => uploads.get(id) ?? [] }),
        "actions/UploadAttachmentActionCreators.tsx": [() => ({ default: { clearAll(id) { uploads.delete(id); }, setUploads({ channelId, uploads: list, draftType }) { if (draftType === 0) uploads.set(channelId, list); } } }), [], "lazy"],
        "modules/replies/PendingReplyStore.tsx": store({ getPendingReply: id => replies.get(id) }),
        "modules/replies/PendingReplyActionCreators.tsx": [() => ({ createPendingReply(r) { replies.set(r.channel.id, r); }, deletePendingReply(id) { replies.delete(id); } }), [], "lazy"],
        "actions/MessageActionCreators.tsx": () => ({ default: { _sendMessage() { }, getSendMessageOptions() { }, editMessage() { }, sendMessage(channelId, message, wait, options) { sent.push([channelId, message, options]); return Promise.resolve(); } } }),
        // As in the app, it depends on the module that sends.
        [PATHS.send]: [r => ({
            chatInputHandleSendText({ text, params: { channel, chatInputRef, pendingReply, hasAttachmentsToUpload } }) {
                if (!text.length && !hasAttachmentsToUpload) return;
                r("actions/DraftActionCreators.tsx").default.saveDraft(channel.id, "", 0);
                chatInputRef.current?.clearText();
                const files = r("stores/UploadAttachmentStore.tsx").default.getUploads(channel.id);
                r("actions/UploadAttachmentActionCreators.tsx").default.clearAll(channel.id);
                r("modules/replies/PendingReplyActionCreators.tsx").deletePendingReply(channel.id);
                if (self.upsell) return;   // Discord asks something first, and then doesn't send
                r("actions/MessageActionCreators.tsx").default.sendMessage(channel.id, { content: text, tts: false }, undefined, { location: "chat_input", attachmentsToUpload: files,
                    ...(pendingReply ? { messageReference: { channel_id: channel.id, message_id: pendingReply.message.id } } : {}) });
            },
        }), ["actions/MessageActionCreators.tsx"]],
        [PATHS.refs]: () => ({
            default({ chatInputProps, ref }) {
                const text = React.useRef({ text: drafts.get(chatInputProps.channel.id) ?? "" }), channel = React.useRef(null);
                if (channel.current !== chatInputProps.channel.id) { channel.current = chatInputProps.channel.id; text.current.text = drafts.get(channel.current) ?? ""; }
                const methods = React.useMemo(() => ({
                    getText: () => text.current.text, setText(t) { text.current.text = t; }, clearText() { text.current.text = ""; },
                    insertText(t) { text.current.text += t; }, focus() { },
                }), []);
                const chatInputRef = React.useRef(methods);
                ref.current = methods;
                return React.useMemo(() => ({ container: { current: null }, chatInputRef, channel }), []);
            },
        }),
        [`${IN}action_buttons/ChatInputActionButton.tsx`]: () => ({ default: { $$typeof: Symbol.for("react.memo"), type: ({ IconComponent, onPress }) => jsx("ActionButton", { onPress, children: jsx(IconComponent, { style: [{ width: 20 }, undefined, { tintColor: "tint" }] }) }) } }),
        [PATHS.actions]: r => ({ default: { $$typeof: Symbol.for("react.memo"), type: ({ channel }) => { React.useState(0); return jsx("Actions", { children: jsx(r(`${IN}action_buttons/ChatInputActionButton.tsx`).default, { onPress() { }, IconComponent: () => jsx("Icon", { name: `photos-${channel.id}` }) }) }); } } }),
        [PATHS.builtIns]: () => {
            const own = [{ id: "-1", name: "shrug", type: 1, inputType: 1, applicationId: "-1", execute() { } }, { id: "-2", name: "nick", type: 1, inputType: 0, applicationId: "-1", execute() { } }, { id: "-3", name: "menu", type: 3, inputType: 0, applicationId: "-1", execute() { } }];
            return { BUILT_IN_COMMANDS: own, getBuiltInCommands: (types, all, onlyText) => own.filter(c => types.includes(c.type) && (!onlyText || c.inputType === 1)) };
        },
        [`${IN}ChatInput.tsx`]: [r => ({
            default(props) {
                const ref = React.useRef(null);
                self.refs = r(PATHS.refs).default({ chatInputProps: props, ref });
                const Actions = r(PATHS.actions).default;
                return jsxs("Bar", { children: [jsx(Actions, { channel: props.channel }), jsx("Input", {})] });
            },
        }), [PATHS.send, "actions/MessageActionCreators.tsx"]],
    };
    const self = {
        files, sent, drafts, uploads, replies, refs: undefined, upsell: false,
        open(p, channelId) {
            let id = channelId;
            const Chat = () => { const [, again] = React.useState(0); self.again = () => again(n => n + 1); return jsx(p.discord.r(`${IN}ChatInput.tsx`).default, { channel: { id } }); };
            const root = mount(jsx(Chat, {}));
            const { chatInputRef } = self.refs;
            return {
                root, text: () => chatInputRef.current.getText(),
                type(text) { chatInputRef.current.setText(text); p.discord.r("actions/DraftActionCreators.tsx").default.saveDraft(id, text, 0); },
                send() {
                    p.discord.r(PATHS.send).chatInputHandleSendText({ text: chatInputRef.current.getText(), params: { channel: { id }, chatInputRef, pendingReply: replies.get(id), hasAttachmentsToUpload: (uploads.get(id) ?? []).length > 0 } });
                },
                go(other) { id = other; self.again(); root.tree(); },
            };
        },
        // Discord's list while "/" is typed, and picking one of it.
        list: p => p.discord.r(PATHS.builtIns).getBuiltInCommands([1], true, false),
        pick: (p, name, args, channelId = "1") => p.discord.r(PATHS.builtIns).getBuiltInCommands([1], true, false).find(c => c.name === name).execute(args, { channel: { id: channelId }, guild: null }),
    };
    return self;
}
