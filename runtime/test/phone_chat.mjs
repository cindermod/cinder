// A chat of Discord's React Native client for the fake phone: the modules that make the rows of messages, with
// the paths, exports, arguments and fields they have in Discord 359.0, written anew and only as deep as
// Cinder looks. The native list is on the other side of JSON text, as in the app: it shows what it was sent.
//
//   const chat = makeChat({ without: ["path"], files: { ... } })     startPhone({ discord: chat.files })
//   chat.open(phone, "1", [message(...)])     a chat on screen; oldest first, the list has the newest first
//   chat.set([...])                           other messages. Like in Discord, every row is made again, and only
//                                             those whose record is another one are sent.
//   chat.close()
//   chat.row("10")                            what the native list has for a message
//   chat.list                                 the native list
//   chat.sent                                 the ids of the rows sent, one list for each update
//   chat.blocked = true                       Discord holds back changes
//   chat.tap("handleTapLink", event)          a function of MessagesHandlers
//   chat.log                                  what Discord did: ["react", id], ["reply", id], ["edit", id], ["link", data], ["image", id]
export const R = "modules/messages/native/renderer/", N = "modules/messages/native/";
const UPDATE = 2, NOOP = 0, INSERT = 1, REMOVE = 3, MESSAGE = 1, SEPARATOR = 0;

// A MessageRecord: a new object for every change of a message.
export const message = (id, more = {}) => ({
    id, channel_id: "1", type: 0, content: "hi", state: "SENT", nonce: null, timestamp: new Date(1000), editedTimestamp: null, flags: 0,
    mentions: [], mentionRoles: [], attachments: [], embeds: [], reactions: [], stickerItems: [], interaction: null, webhookId: null, answers: null, gone: false,
    author: { id: "5", username: "ann", globalName: "Ann", discriminator: "0", avatar: null, bot: false, email: "not for plugins", token: "not for plugins", getAvatarSource() { } },
    hasFlag(f) { return (this.flags & f) === f; }, ...more,
});

export function makeChat({ without = [], files = {}, guildId = "2" } = {}) {
    let screen;
    const chat = {
        list: [], sent: [], log: [], blocked: false, route: "channel-1", covered: false, generated: 0, theme: "dark",
        row: id => chat.list.find(r => r.message?.id === id)?.message,
    };
    // The native side: { rows } as JSON text. A row it is told to change must be there.
    function native(text) {
        const rows = JSON.parse(text);
        for (const r of rows) {
            if (r.changeType === REMOVE) { chat.list.splice(r.index, 1); continue; }
            if (r.changeType !== INSERT && r.changeType !== UPDATE) throw Error(`changeType ${r.changeType}`);
            if (r.changeType === INSERT) chat.list.splice(r.index, 0, r);
            else if (!chat.list[r.index] || chat.list[r.index].message?.id !== r.message?.id) throw Error(`row ${r.index} isn't ${r.message?.id}`);
            else chat.list[r.index] = r;
        }
        chat.sent.push(rows.filter(r => r.changeType !== REMOVE && r.message).map(r => r.message.id));
    }

    const COLORS = ["textColor", "linkColor", "timestampColor", "embedProviderColor", "embedBorderLeftColor", "embedBodyTextColor", "embedHeaderTextColor", "embedBackgroundColor"];
    const markup = new WeakMap();   // Discord keeps the parsed text of a message
    // What is drawn of files, stickers and buttons. Cinder doesn't touch these fields, so their names are made up here.
    const media = m => ({
        ...(m.attachments?.length && { files: m.attachments.map(a => ({ url: a.url, spoiler: ((a.flags ?? 0) & 8) !== 0 || a.filename.startsWith("SPOILER_"), says: a.description ?? a.filename })) }),
        ...(m.stickerItems?.length && { stickers: m.stickerItems.map(x => x.name) }), ...(m.components?.length && { buttons: m.components.length }),
    });
    const all = {
        [`${R}RowGeneratorConstants.tsx`]: () => ({ Changeset: { NOOP, INSERT, UPDATE, REMOVE, 0: "NOOP" }, RowType: { SEPARATOR, MESSAGE, 1: "MESSAGE" } }),
        [`${R}resolveMessageContentColors.tsx`]: () => ({ default: (theme, alternate = false) => Object.fromEntries(COLORS.map(c => [c, `${theme} ${c}${alternate ? " 2" : ""}`])) }),
        [`${R}MessageWithContent.tsx`]: () => ({
            generateMessageRowData(item, options, theme) {
                const m = item.message, head = item.isFirst && !item.renderContentOnly;
                chat.generated++;
                if (m.type === 7) return { type: MESSAGE, changeType: item.changeType, message: { id: m.id, channelId: m.channel_id, type: m.type, timestamp: "Today at 1:00", content: [{ type: "text", content: `${m.author.username} joined` }] } };
                if (!markup.has(m)) markup.set(m, Object.freeze(m.content ? [Object.freeze(/^```.*```$/.test(m.content) ? { type: "codeBlock", content: m.content.slice(3, -3) } : { type: "text", content: m.content })] : []));
                return {
                    type: MESSAGE, changeType: item.changeType, swipeActions: options.enableSwipeActions ? 2 : 0, backgroundHighlight: m.mentioned ? { backgroundColor: 1, gutterColor: 2 } : undefined,
                    message: {
                        id: m.id, channelId: m.channel_id, guildId: guildId ?? undefined, type: m.type, state: m.state,
                        username: head ? m.author.globalName : undefined, timestamp: head ? "Today at 1:00" : undefined, timestampAccessibilityLabel: head ? "Today, 1 o'clock" : undefined,
                        content: markup.get(m).length ? markup.get(m) : undefined, textColor: `${theme} textColor`,
                        referencedMessage: m.answers ? { state: 0, message: Object.freeze({ id: m.answers.id, channelId: m.channel_id, authorId: m.answers.author.id, username: m.answers.author.globalName, content: "short" }) } : m.gone ? { state: 1, content: "deleted" } : undefined,
                        embeds: m.embeds.length ? m.embeds.map(e => ({ id: e.id ?? "", type: e.type, spoiler: "", fields: [], url: e.url, ...(e.rawTitle && { title: e.rawTitle }), ...(e.thumbnail && { picture: e.thumbnail.proxyURL }) })) : undefined,
                        ...media(m),
                        ...(m.messageSnapshots?.length && { forwarded: m.messageSnapshots.map(s => media(s.message)) }),
                    },
                };
            },
        }),
        [`${R}RowGenerator.tsx`]: r => ({ default: class {
            constructor() { this.options = { enableSwipeActions: true }; }
            generate(item) { return item.rowType === MESSAGE ? r(`${R}MessageWithContent.tsx`).generateMessageRowData(item, this.options, chat.theme) : { type: SEPARATOR, changeType: item.changeType, id: item.id, text: item.text }; }
        } }),
        [`${R}ChatManager.tsx`]: () => ({ default: class {
            constructor() { this._messages = null; this._rows = []; }
            getPreviousMessages() { return this._messages; }
            getPreviousRows() { return this._rows; }
            clear() { this._messages = null; this._rows = []; }
            changeType(m) { const was = this._messages?._map[m.id]; return !was ? INSERT : was === m ? NOOP : UPDATE; }
            // What has to be sent for the list to show rows: first what goes, from the end, then the others.
            changeset(messages, rows) {
                const id = r => r.message?.id ?? r.id, kept = new Set(rows.map(id)), had = new Set(this._rows.map(id)), out = [];
                this._rows.forEach((r, index) => { if (!kept.has(id(r))) out.unshift({ changeType: REMOVE, index }); });
                rows.forEach((r, index) => {
                    if (!had.has(id(r))) r.changeType = INSERT;
                    if (r.changeType !== NOOP) out.push({ ...r, index });
                    r.index = -1;   // Discord counts removed rows too: what is left in a row isn't its place
                });
                this._messages = messages;
                this._rows = rows;
                return out;
            }
        } }),
        [`${N}hooks/useRelativeTimestampUpdates.tsx`]: () => ({ default: ({ isActive, chatManager, onRefresh }) => {
            if (typeof isActive !== "boolean" || !chatManager || !onRefresh) throw Error("useRelativeTimestampUpdates");
            return () => { };
        } }),
        // React Navigation: says when another screen comes on top. What a chat below one is sent gets lost.
        "modules/main_tabs_v2/RootNavigationRef.native.tsx": () => ({ getRootNavigationRef: () => ({ getCurrentRoute: () => ({ key: chat.route }), addListener: (what, fn) => { if (what === "state") chat.moved = fn; } }) }),
        [`${N}MessagesHandlers.tsx`]: () => ({ MessagesHandlers: class MessagesHandlers {
            constructor(getParams) {
                this.getParams = getParams;
                const find = id => { const m = this.params.getMessage(id); return m ? { message: m, messageChannel: { id: m.channel_id, guild_id: guildId } } : null; };
                const has = e => { const d = find(e.nativeEvent.messageId); return d && d.message; };
                this.getMessageData = find;
                this.handleDoubleTapMessage = e => { const m = has(e); if (m) chat.log.push(["react", m.id]); };
                this.handleInitiateReply = e => { const m = has(e); if (m) chat.log.push(["reply", m.id]); };
                this.handleInitiateEdit = e => { const m = has(e); if (m?.author.id === "me") chat.log.push(["edit", m.id]); };
                this.handleLongPressMessage = e => { chat.log.push(["sheet", has(e).id]); };
                this.handleTapLink = e => { chat.log.push(["link", e.nativeEvent.data]); };
                // Discord looks the picture up in the record.
                this.handleTapImage = ({ nativeEvent: e }) => { chat.log.push(["image", find(e.id).message.embeds[e.index].url]); };
            }
            get params() { return this.getParams(); }
            replaceCorrectMessageParams() { }
        } }),
        [`${N}MessagesRenderer.tsx`]: r => ({ default: {
            mount(messages) {
                const manager = new (r(`${R}ChatManager.tsx`).default)(), generator = new (r(`${R}RowGenerator.tsx`).default)();
                const self = { messages, manager, waiting: [] };
                const send = rows => { if (rows.length && !chat.covered) native(JSON.stringify(rows)); };
                self.handlers = new (r(`${N}MessagesHandlers.tsx`).MessagesHandlers)(() => ({ getMessage: id => self.messages.find(m => m.id === id) }));
                self.render = () => {   // React draws the chat, then the rows
                    r(`${N}hooks/useRelativeTimestampUpdates.tsx`).default({ isActive: !chat.covered, chatManager: manager, onRefresh: rows => { if (chat.blocked) return false; send(rows); return true; } });
                    const items = [];
                    self.messages.forEach((m, i) => {
                        const before = self.messages[i - 1], isFirst = !before || before.author.id !== m.author.id;
                        if (!i) items.push({ rowType: "day", id: "day", text: "today", changeType: manager._rows.length ? NOOP : INSERT });
                        items.push({ rowType: MESSAGE, message: m, isFirst, roleStyle: "username", changeType: manager.changeType(m) });
                    });
                    const rows = items.reverse().map(i => generator.generate(i));
                    const update = manager.changeset({ _map: Object.fromEntries(self.messages.map(m => [m.id, m])) }, rows);
                    if (chat.blocked) self.waiting.push(update); else send(update);
                };
                self.flush = () => { for (const u of self.waiting.splice(0)) send(u); };
                self.unmount = () => { manager.clear(); chat.list = []; };
                self.render();
                return self;
            },
        } }),
    };
    const lazy = (path, make) => [path, [make, [], "lazy"]];   // Discord loads a chat when one is opened
    chat.files = { ...files, ...Object.fromEntries(Object.entries(all).filter(([p]) => !without.includes(p)).map(([p, make]) => lazy(p, make))) };

    let renderer;
    chat.open = (phone, channel, messages) => {
        for (const p of Object.keys(all)) if (!without.includes(p)) phone.discord.r(p);
        renderer = phone.discord.r(`${N}MessagesRenderer.tsx`).default;
        screen = renderer.mount(messages);
        return screen;
    };
    chat.set = messages => { screen.messages = messages; screen.render(); };
    // Another channel in the same chat.
    chat.go = messages => { screen.manager.clear(); chat.list = []; chat.set(messages); };
    chat.release = () => { chat.blocked = false; screen.flush(); };
    chat.close = () => screen.unmount();
    chat.tap = (name, nativeEvent) => screen.handlers[name]({ nativeEvent });
    chat.screen = () => screen;
    return chat;
}
