/*
 * Vencord, a Discord client mod
 * Copyright (c) 2022 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder's MessageLogger (after Vencord's MessageLogger): temporarily logs deleted and edited
 * messages. Deleted messages stay in chat marked in red, each message's earlier versions are drawn
 * with it, dimmed, each with a small "(edited)" (Vencord's look), and both can be written to
 * msglog.jsonl.
 *
 * Logging happens on Phoenix's gateway task and in its message painting, so it is native
 * (logger.cpp, render.cpp, run by core while the plugin is enabled). The edit history is drawn
 * from that cache above the message's text, or as a message accessory under it where that place
 * isn't found (ui/message_top.cpp). It is never written into the message's text, so Phoenix's edit box and whatever
 * it sends to Discord never contain it; logger.cpp's guard also takes any history text Cinder ever
 * wrote out of an outgoing message. The context menus are Vencord's: the message menu ("Toggle
 * Deleted Highlight", "Clear Message History") and the channel menu's "Clear Message Log". They
 * call logger.cpp through VencordNative.pluginHelpers, as a Vencord plugin calls its native.ts.
 */

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { addMessageAccessory, removeMessageAccessory } from "@api/MessageAccessories";
import { definePluginSettings } from "@api/Settings";
import { PhoenixIcon } from "@components/PhoenixIcon";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { Button, ChannelStore, GuildStore, Menu, Modal, openModal, TabBar, Timestamp, UserStore, useState } from "@webpack/common";
import { hideSpoilers } from "cinder/markdown";

interface Entry {
    edits: { content: string; timestamp?: string; }[];
    content?: string;              // the message's current text
    timestamp?: string;            // when it was sent
    firstEditTimestamp?: string;   // when the oldest logged version was written (Vencord's MLMessage)
    deleted: boolean;
    deletedAttachments?: number;   // what an edit took out and nothing shows: files, and pictures where they aren't drawn grey
    label: boolean;   // draw "deleted" (nothing in the message is red: no text, no paint hook, or macOS)
}

const Native = VencordNative.pluginHelpers.MessageLogger as {
    toggleHighlight(messageId: string): boolean;
    clearHistory(messageId: string): boolean;
    historyIds(channelId: string): string[];
    entries(channelId: string): Record<string, Entry> | undefined;
    entriesVersion?(shownChannelId: string): string;   // another one when entries() may give something else, for any channel
    ownDelete(messageId: string): void;
    ownDeleted?(messageId: string): void;
    remember(messages: any[], direct: boolean): void;
    guardOutgoing(method: string, path: string, body: string): any;
};

// Vencord's settings, names and defaults (collapseDeleted is not available on Phoenix yet), plus
// Cinder's own two at the end. The native side reads deleteStyle when it draws (logger.cpp's
// msglog_overlay): macOS can't tint a message's row and keeps the "deleted" label.
const settings = definePluginSettings({
    deleteStyle: {
        type: OptionType.SELECT,
        description: "The style of deleted messages",
        options: [
            { label: "Red text", value: "text", default: true },
            { label: "Red overlay", value: "overlay" },
        ],
        onChange: () => redraw(),
    },
    logDeletes: {
        type: OptionType.BOOLEAN,
        description: "Whether to log deleted messages",
        default: true,
    },
    logEdits: {
        type: OptionType.BOOLEAN,
        description: "Whether to log edited messages",
        default: true,
    },
    logDeletedAttachments: {
        type: OptionType.BOOLEAN,
        description: "Whether to log deleted attachments",
        default: true,
    },
    inlineEdits: {
        type: OptionType.BOOLEAN,
        description: "Whether to display edit history as part of message content",
        default: true,
    },
    ignoreBots: {
        type: OptionType.BOOLEAN,
        description: "Whether to ignore messages by bots",
        default: true,
    },
    ignoreSelf: {
        type: OptionType.BOOLEAN,
        description: "Whether to ignore messages by yourself",
        default: false,
        ifUnreadable: true,
    },
    ignoreUsers: {
        type: OptionType.STRING,
        description: "List of user IDs to ignore, separated by commas or lines",
        default: "",
        multiline: true,
    },
    ignoreChannels: {
        type: OptionType.STRING,
        description: "List of channel IDs to ignore, separated by commas or lines",
        default: "",
        multiline: true,
    },
    ignoreGuilds: {
        type: OptionType.STRING,
        description: "List of guild IDs to ignore, separated by commas or lines",
        default: "",
        multiline: true,
    },
    logToFile: {
        type: OptionType.BOOLEAN,
        description: "Save deleted and edited messages, including DMs, to msglog.jsonl on this device (the newest 10 to 20 MB)",
        default: false,
    },
    editsInContent: {
        type: OptionType.BOOLEAN,
        description: "Fallback: write other people's edit history into their message text (above it, as Vencord draws it) instead of drawing it under the message. Never used for your own messages.",
        default: false,
    },
});

// ---- Drawing the history ----------------------------------------------------------------------
// Vencord: each old version, parsed as markdown, in .messagelogger-edited (dark theme:
// brightness 80%), then a small "(edited)". Phoenix has no such filter: the theme's next weaker colour
// is about as much, in a light theme too. Behind each name: where the theme can't be read.
const EDITED_DIM = "var(--text-subtle, #afb2b4)";
const TEXT = "var(--text-default, #dbdee1)";
const EDITED_MUTED = "var(--icon-muted, #767c83)";   // the "(edited)" label; as --text-muted
const CODE_BG = "var(--background-code, #232428)";
const DANGER = "var(--red-400, #da3e44)";   // --status-danger, render.cpp's red; by its web name, which has no colour of its own without a theme

// The entries of the channels on screen (an open one and a thread beside it), looked at once per drawing pass
// (MessageAccessories asks for every message, once a second too) and read only when there is something new: in a
// channel where much is deleted they are long.
const cache = new Map<string, { at: number; version: string; data: Record<string, Entry>; }>();
function entries(channelId: string) {
    const now = Date.now(), had = cache.get(channelId);
    if (had && now - had.at <= 20) return had.data;
    let version: string, data: Record<string, Entry> = {};
    try {
        version = Native.entriesVersion?.(channelId) ?? "";   // (before the entries: what changes in between is read the next time)
        data = had && version && version === had.version ? had.data : Native.entries(channelId) ?? {};
    } catch { version = ""; }
    cache.delete(channelId);
    if (cache.size > 1) cache.delete(cache.keys().next().value!);   // the one not asked for longest
    cache.set(channelId, { at: now, version, data });
    return data;
}
function redraw() {
    cache.clear();
    (globalThis as any).__cinder?.uiSchedule?.(true);
}

const userName = (id: string) => {
    const u: any = UserStore.getUser(id);
    return u ? (u.globalName ?? u.username ?? id) : id;
};

// Discord's markup in a line, made readable: <@id> -> @name, <#id> -> #channel, <:e:id> -> :e:,
// <t:...> -> a date. Then **bold**, `code` and ||spoilers|| become runs; ~~ __ * _ markers go.
function inline(text: string, guildId: string | undefined, key: string) {
    const t = text
        .replace(/<@!?(\d+)>/g, (_, id) => "@" + userName(id))
        .replace(/<@&(\d+)>/g, (_, id) => "@" + ((GuildStore.getGuild(guildId as any) as any)?.roles?.[id]?.name ?? "role"))
        .replace(/<#(\d+)>/g, (_, id) => "#" + ((ChannelStore.getChannel(id) as any)?.name ?? "channel"))
        .replace(/<a?:(\w+):\d+>/g, ":$1:")
        .replace(/<t:(-?\d+)(?::\w)?>/g, (_, s) => new Date(+s * 1000).toLocaleString());
    const out: any[] = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`|\|\|[^|]+\|\|)/g;
    let last = 0, m: RegExpExecArray | null, n = 0;
    const plain = (s: string) => s.replace(/~~|__/g, "").replace(/(^|\W)[*_](\S(?:[^*_]*\S)?)[*_](?=\W|$)/g, "$1$2");
    while ((m = re.exec(t))) {
        if (m.index > last) out.push(plain(t.slice(last, m.index)));
        const s = m[0];
        if (s.startsWith("**")) out.push(<strong key={key + n++}>{s.slice(2, -2)}</strong>);
        else if (s.startsWith("`")) out.push(<code key={key + n++} style={{ background: CODE_BG, borderRadius: 3, padding: "0 2px" }}>{s.slice(1, -1)}</code>);
        else out.push(<span key={key + n++} style={{ background: CODE_BG, borderRadius: 3 }}>{s.slice(2, -2)}</span>);
        last = m.index + s.length;
    }
    if (last < t.length) out.push(plain(t.slice(last)));
    return out;
}

// One old version: line by line (headings, -# subtext, > quotes, code blocks), the "(edited)" label
// after its last line. onEdited: clicking "(edited)" (Vencord's EditMarker opens the history modal).
// plain: the history modal's look (not dimmed, no label).
function EditedVersion({ content, guildId, k, onEdited, plain }: { content: string; guildId?: string; k: string; onEdited?: () => void; plain?: boolean; }) {
    const lines = content.split("\n");
    const rows: any[] = [];
    let fence = false;
    const EDITED = plain ? TEXT : EDITED_DIM;
    lines.forEach((line, i) => {
        const last = i === lines.length - 1;
        const label = last && !plain ? <span style={{ color: EDITED_MUTED, fontSize: 10 }} onClick={onEdited}> (edited)</span> : null;
        if (/^\s*```/.test(line)) { fence = !fence; if (last) rows.push(<div key={k + i}>{label}</div>); return; }
        let style: any = { color: EDITED };
        let text = line;
        if (fence) style = { ...style, background: CODE_BG, padding: "0 4px" };
        else if (/^#{1,3} /.test(line)) {
            const level = line.indexOf(" ");
            style = { ...style, fontSize: [0, 20, 18, 16][level], fontWeight: 700 };
            text = line.slice(level + 1);
        } else if (line.startsWith("-# ")) { style = { ...style, fontSize: 12, color: EDITED_MUTED }; text = line.slice(3); }
        else if (/^>>?>? /.test(line)) text = "\u258e " + line.replace(/^>>?>? /, "");
        rows.push(<div key={k + i} style={style}>{fence ? text : inline(text, guildId, k + i + ":")}{label}</div>);
    });
    return <div style={{ display: "flex", flexDirection: "column" }}>{rows}</div>;
}

function entryOf(message: any) {
    const channelId = message?.channel_id ?? message?.channelId;
    if (!channelId || !message.id) return null;
    return entries(channelId)[message.id] ?? null;
}

// The old versions, oldest first. Drawn above the message text, under the author, as Vencord
// does (MessageAccessories' { top: true }; under the message where this build can't).
// showEdits: Cinder's old name for inlineEdits, still honoured when turned off.
const inlineEdits = () => settings.store.inlineEdits && (settings.store as any).showEdits !== false;

function renderEdits({ message }: { message: any; }) {
    const entry = entryOf(message);
    if (!entry?.edits.length || !inlineEdits()) return null;
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {entry.edits.map((edit, i) => <EditedVersion key={"e" + i} k={message.id + ":" + i + ":"} content={hideSpoilers(edit.content ?? "", "[spoiler]")} guildId={message.guild_id}
                onEdited={() => openHistoryModal(message, entry)} />)}
        </div>
    );
}

// Vencord's HistoryModal: a tab per logged version, labelled with when it was written, opening on
// the current one; a disabled first tab when the message had been edited before it was logged.
function openHistoryModal(message: any, entry: Entry) {
    openModal(props => <HistoryModal modalProps={props} message={message} entry={entry} />);
}

// Vencord's tabs: timestamps = [firstEditTimestamp, ...editHistory times], contents = [...editHistory
// contents, current], so each version is shown with the time it was written. unlogged: the message
// was edited before Cinder saw it (its sent time gets a disabled tab).
export function historyTabs(message: any, entry: Entry) {
    const sent = entry.timestamp ?? message.timestamp;
    const first = entry.firstEditTimestamp ?? sent;
    return {
        sent,
        unlogged: !!sent && !!first && new Date(first).getTime() !== new Date(sent).getTime(),
        timestamps: [first, ...entry.edits.map(e => e.timestamp ?? first)],
        contents: [...entry.edits.map(e => e.content ?? ""), entry.content ?? message.content ?? ""],
    };
}

function HistoryModal({ modalProps, message, entry }: { modalProps: any; message: any; entry: Entry; }) {
    const [currentTab, setCurrentTab] = useState(entry.edits.length);
    const [revealed, setRevealed] = useState(false);
    const { sent, unlogged, timestamps, contents } = historyTabs(message, entry);
    const original = contents[currentTab] ?? "";
    // Mask the whole version before splitting it into lines. A spoiler can cross a line break.
    const masked = hideSpoilers(original, "[spoiler]");
    return (
        <Modal {...modalProps} size="lg" title="Message Edit History">
            <TabBar type="top" look="brand" selectedItem={currentTab} onItemSelect={(tab: number) => { setRevealed(false); setCurrentTab(tab); }}>
                {unlogged && (
                    // Vencord's tooltip: "This edit state was not logged so it can't be displayed."
                    <TabBar.Item id={-1} disabled>
                        <Timestamp timestamp={new Date(sent)} />
                    </TabBar.Item>
                )}
                {timestamps.map((timestamp, index) => (
                    <TabBar.Item key={index} id={index}>
                        <Timestamp timestamp={new Date(timestamp)} />
                    </TabBar.Item>
                ))}
            </TabBar>
            {masked !== original && (
                <Button size="small" variant="secondary" data-click-revision={currentTab} onClick={() => setRevealed(!revealed)}>
                    {revealed ? "Hide spoilers" : "Show spoilers"}
                </Button>
            )}
            <div style={{ paddingTop: 20 }}>
                <EditedVersion k={"h" + currentTab + ":"} content={revealed ? original : masked} guildId={message.guild_id} plain />
            </div>
        </Modal>
    );
}

// Vencord marks a deleted picture itself, and on Linux Cinder can too (ui/grey_images.h). Where nothing shows it, a line under it
// says so.
function renderDeleted({ message }: { message: any; }) {
    const entry = entryOf(message);
    const files = entry?.deletedAttachments ?? 0;
    const text = entry?.label ? "deleted" : files && !entry!.deleted ? (files === 1 ? "1 attachment deleted" : `${files} attachments deleted`) : null;
    return text && <div style={{ color: DANGER, fontSize: 12 }}>{"\u{1F5D1}\uFE0F " + text}</div>;
}

// Phoenix may send a message whose text Cinder once rewrote: the guard takes Cinder's text out.
function guard(method: string, body: any, path: string) {
    if (typeof body?.content !== "string") return undefined;
    try { return Native.guardOutgoing(method, path, JSON.stringify(body)) ?? undefined; } catch { return undefined; }
}

// Same list and ids as Vencord: a deleted message cannot be edited, replied to, pinned...
const buttonsToRemove = [
    "edit",
    "reply",
    "forward",
    "thread",
    "pin",
    "delete",
    "mark-unread",
    "apps",
    "bookmark",
    "reminder"
];

const REMOVE_HISTORY_ID = "ml-remove-history";
const EDIT_HISTORY_ID = "ml-edit-history";
const TOGGLE_DELETE_STYLE_ID = "ml-toggle-style";

const hasHistory = (message: any) => !!message.deleted || !!message.editHistory?.length || Native.historyIds(message.channel_id).includes(message.id);
const clearMessageHistory = (id: string) => { Native.clearHistory(id); redraw(); };
const HistoryIcon = ({ width = 20 }: { width?: number; }) => <PhoenixIcon name="Clock" size={width} />;

const patchMessageContextMenu: NavContextMenuPatchCallback = (children, { message }) => {
    const { deleted, id } = message;

    if (!hasHistory(message)) return;

    if (deleted) {
        for (const id of buttonsToRemove) {
            const group = findGroupChildrenByChildId(id, children);
            if (group) {
                const index = group.findIndex(c => c?.props?.id === id);
                group.splice(index, 1);
            }
        }

        children.push((
            <Menu.MenuItem
                id={TOGGLE_DELETE_STYLE_ID}
                key={TOGGLE_DELETE_STYLE_ID}
                label="Toggle Deleted Highlight"
                icon="Eye"
                freshMessageAction
                action={() => { Native.toggleHighlight(id); redraw(); }}
            />
        ));
    }

    // Vencord opens the history with a click on Discord's own "(edited)", which plugins can't see here. The one Cinder draws
    // under the old versions does it, so without those it is in the menu.
    const entry = inlineEdits() ? null : entryOf(message);
    if (entry?.edits.length) children.push((
        <Menu.MenuItem
            id={EDIT_HISTORY_ID}
            key={EDIT_HISTORY_ID}
            label="View Edit History"
            icon="Clock"
            freshMessageAction
            action={() => openHistoryModal(message, entry)}
        />
    ));

    children.push((
        <Menu.MenuItem
            id={REMOVE_HISTORY_ID}
            key={REMOVE_HISTORY_ID}
            label="Clear Message History"
            icon="Clock"
            color="danger"
            freshMessageAction
            action={() => clearMessageHistory(id)}
        />
    ));
};

const patchChannelContextMenu: NavContextMenuPatchCallback = (children, { channel }) => {
    if (!channel?.id) return;
    const ids = Native.historyIds(channel.id);
    if (!ids.length) return;

    const group = findGroupChildrenByChildId("mark-channel-read", children) ?? children;
    group.push(
        <Menu.MenuItem
            id="vc-ml-clear-channel"
            label="Clear Message Log"
            icon="Clock"
            color="danger"
            freshNavAction action={() => {
                for (const id of Native.historyIds(channel.id)) Native.clearHistory(id);
                redraw();
            }}
        />
    );
};

export default definePlugin({
    name: "MessageLogger",
    description: "Temporarily logs deleted and edited messages",
    authors: [Devs.rushii, Devs.Ven, Devs.AutumnVN, Devs.Nickyux, Devs.Kyuuhachi, Devs.sadan, Devs.f3tch, Devs.Cinder],
    privacy: [
        { text: "Saves deleted and edited messages, private ones included, to a file on this computer if you turn that on." },
    ],
    security: [],
    settings,
    hidesMenuItems: buttonsToRemove,

    // Vencord keeps your own deleted messages too (unless ignoreSelf). Phoenix removes its copy as
    // soon as the delete request succeeds, so tell the native side to keep it, or to add it back.
    // Channel history Phoenix loads: cached too, so deleting or editing an older message is logged.
    httpResponse: {
        "GET /channels/:id/messages"(body: any, { status }: { status: number }) {
            if (status === 200 && Array.isArray(body)) Native.remember(body, !!(ChannelStore.getChannel(body[0]?.channel_id) as any)?.isPrivate());
        },
        // Phoenix drops its copy right after this.
        "DELETE /channels/:id/messages/:id"(_: any, { status, path }: any) {
            if (status >= 200 && status < 300) setTimeout(() => Native.ownDeleted?.(path.split("?")[0].split("/").pop()!), 300);
        },
    },

    httpRequest: {
        "DELETE /channels/:id/messages/:id"(_, { path }) {
            Native.ownDelete(path.split("?")[0].split("/").pop()!);
        },
        // Defence in depth (Windows also checks natively in core/http.cpp, after every plugin).
        "PATCH /channels/:id/messages/:id"(body, { path }) { return guard("PATCH", body, path); },
        "POST /channels/:id/messages"(body, { path }) { return guard("POST", body, path); },
    },

    // Edits above the text; the deleted label above Translate's (4) and other accessories, right
    // under the message (the edits too where they can't go above).
    start() {
        addMessageAccessory("MessageLogger", renderEdits, -1, { top: true });
        addMessageAccessory("MessageLoggerDeleted", renderDeleted, -1);
    },
    stop() {
        removeMessageAccessory("MessageLogger");
        removeMessageAccessory("MessageLoggerDeleted");
    },

    contextMenus: {
        "message": patchMessageContextMenu,
        "channel-context": patchChannelContextMenu,
        "thread-context": patchChannelContextMenu,
        "user-context": patchChannelContextMenu,
        "gdm-context": patchChannelContextMenu
    },

    messagePopoverButton: {
        icon: HistoryIcon,
        render(message: any) {
            if (!hasHistory(message)) return null;
            return { label: "Clear history", icon: HistoryIcon, onClick: () => clearMessageHistory(message.id) };
        },
    },
});
