// definePlugin: what each part gets and gives back.
import { ApplicationCommandInputType, ApplicationCommandOptionType, findOption, sendBotMessage } from "@api/Commands";
import { findGroupChildrenByChildId } from "@api/ContextMenu";
import definePlugin, { type IconComponent } from "@utils/types";
import type { Channel, Message, User } from "@vencord/discord-types";
import type { CSSProperties, ReactNode } from "react";
import { type Same, is } from "./same";

const Icon: IconComponent = ({ width = 20 }) => <svg width={width} viewBox="0 0 24 24"><path d="M0 0h24v24H0z" /></svg>;

const plugin = definePlugin({
    name: "Example",
    description: "Tries every part.",
    authors: [{ name: "Alice", id: 100000000000000001n }, { name: "Bob" }],
    privacy: [{ text: "Asks example.com for a picture.", contacts: ["example.com"] }],
    tags: ["Fun", "My own"],
    requires: ["menu.message", "hook.something", ["text.memberRow", "text.dmRow"]],
    count: 0,
    add(by: number) { this.count += by; },
    start() { this.add(1); },
    flux: {
        MESSAGE_CREATE({ message }) { console.log(message.content); },
        async TYPING_START() { },
    },
    contextMenus: {
        "message"(children, props) {
            is<Same<typeof props.message, Message>>(true);
            is<Same<typeof props.channel, Channel>>(true);
            // @ts-expect-error a message's menu has no "user"
            void props.user;
            const group = findGroupChildrenByChildId(["copy-link", "copy-text"], children) ?? children;
            group.push(<div key="a" />);
        },
        "user-context": (children, { user, guildId }) => {
            is<Same<typeof user, User>>(true);
            is<Same<typeof guildId, string | undefined>>(true);
            children.splice(0, 0, null);
        },
        "some-other-menu": (children, props) => { children.push(props.anything); },
    },
    commands: [{
        name: "hello",
        description: "Says hello",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [{ name: "who", description: "To whom", type: ApplicationCommandOptionType.STRING, required: true }],
        execute(args, { channel, guild }) {
            const who = findOption(args, "who", "everybody");
            is<Same<typeof who, string>>(true);
            sendBotMessage(channel.id, { content: `Hello ${who} in ${guild?.name}` });
        },
    }],
    onBeforeMessageSend(channelId, message, options, { channel }) {
        is<Same<typeof channelId, string>>(true);
        is<Same<typeof message.content, string>>(true);
        message.content = message.content.trim();
        return { cancel: !message.content || channel.id === options.messageReference?.channel_id };
    },
    async onBeforeMessageEdit(channelId, messageId, message) { message.content += channelId + messageId; },
    onMessageClick(message, channel, event) {
        if (event.detail === 2 && event.cinderKeys.backspace && message.channel_id === channel.id) event.preventDefault();
    },
    chatBarButton: { icon: Icon, render: ({ isMainChat, channel }) => isMainChat && channel.id ? <Icon /> : null },
    renderMessageAccessory: ({ message, compact }) => compact ? null : <span>{message.content}</span>,
    renderMemberListDecorator(props) {
        if (props.type === "dm") return <b>{props.channel.id}</b>;
        is<Same<typeof props.guildId, string>>(true);
        return props.isOwner && "owner";
    },
    keybinds: [{ key: "k", primary: true }],
    onKeyDown(event) { if (event.key === "k") event.preventDefault(); },
    userColor(where, { userId }) { return where === "author" && userId ? "#ff0000" : null; },
    gateway: { TYPING_START: () => null },
    httpResponse: { "GET /users/:id/profile": (body, { status, path }) => status === 200 && path ? body : undefined },
    protects: ["typing", "that you are there"],
});
is<Same<typeof plugin.count, number>>(true);
plugin.add(2);

// @ts-expect-error a plugin needs a description
definePlugin({ name: "A", authors: [] });
// @ts-expect-error a name is a text
definePlugin({ name: 1, description: "b", authors: [] });
// @ts-expect-error a plain number loses its last digits
definePlugin({ name: "A", description: "b", authors: [{ name: "Alice", id: 1000 }] });
// @ts-expect-error authors are a list
definePlugin({ name: "A", description: "b", authors: { name: "Alice" } });
// @ts-expect-error "start" is a function
definePlugin({ name: "A", description: "b", authors: [], start: true });
// @ts-expect-error the menu of a message has no "guild"
definePlugin({ name: "A", description: "b", authors: [], contextMenus: { "message": (_, { guild }) => { void guild; } } });
// @ts-expect-error a command needs "execute"
definePlugin({ name: "A", description: "b", authors: [], commands: [{ name: "a", description: "b" }] });
// @ts-expect-error onBeforeMessageSend doesn't give back a text
definePlugin({ name: "A", description: "b", authors: [], onBeforeMessageSend: (_, message) => message.content });

// ---- elements ----

const style: CSSProperties = { color: "red", fontSize: 12, padding: "4px 8px", opacity: 0.5 };
const nodes: ReactNode[] = [<div style={style}>a{1}{null}{false}</div>, "b", 3, undefined, [<br />]];
const Box = ({ title, children }: { title: string; children?: ReactNode }) => <section aria-label={title}>{children}</section>;
void [nodes, <Box title="a"><i>b</i></Box>, <Box key="1" title="a" />, <></>, <input value="a" onChange={e => { const v: string = e.currentTarget.value; void v; }} />];
void <button onClick={e => { is<Same<typeof e.button, number>>(true); }}>x</button>;
// @ts-expect-error "title" is missing
void <Box />;
// @ts-expect-error there is no such tag
void <dvi />;
// @ts-expect-error a click runs a function
void <div onClick="go()" />;
// @ts-expect-error an object isn't something to draw
void <div>{{ a: 1 }}</div>;
// @ts-expect-error a colour is a text
void <div style={{ color: 3 }} />;
