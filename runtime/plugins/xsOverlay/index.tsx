/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's XSOverlay (Devs.Nyako).
 * Messages that would notify you (and incoming calls) are sent to XSOverlay, for viewing in VR,
 * as Vencord sends them: over XSOverlay's local WebSocket API, or by UDP for older XSOverlay
 * builds. Phoenix has no WebSocket or UDP for plugins, so the plugin's native.cpp sends them.
 * Vencord asks Discord's own "should this notify" function; Phoenix's isn't reachable, so this
 * checks the same things from Cinder's stores: your own and blocked users' messages, suppressed
 * notifications (@silent), muted servers and channels, and the server's and channel's notification
 * level with the mentions it counts (you, @everyone/@here and your roles unless suppressed, replies
 * to you). Vencord's test button is a setting component (Cinder has no settingsAboutComponent).
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { makeRange, OptionType } from "@utils/types";
import { hideSpoilers } from "cinder/markdown";
import { accountCertain, accountGeneration, currentLogin } from "cinder/stores";
import { ChannelStore, GuildMemberStore, GuildRoleStore, GuildStore, MessageStore, RelationshipStore, UserGuildSettingsStore, UserStore } from "@webpack/common";

const logger = new Logger("XSOverlay");

const ChannelTypes = { DM: 1, GROUP_DM: 3 };
const SUPPRESS_NOTIFICATIONS = 1 << 12;
const IS_SPOILER = 1 << 3;   // MessageAttachmentFlags
const fileName = (file: any) => ((file.flags ?? 0) & IS_SPOILER) !== 0 || String(file.filename ?? "").startsWith("SPOILER_")
    ? "spoiler attachment" : file.filename;

interface ApiObject {
    sender: string,
    target: string,
    command: string,
    jsonData: string,
    rawData: string | null,
}

interface NotificationObject {
    type: number;
    timeout: number;
    height: number;
    opacity: number;
    volume: number;
    audioPath: string;
    title: string;
    content: string;
    useBase64Icon: boolean;
    icon: string;
    sourceApp: string;
}

// native.cpp. A platform whose build has none (macOS) gives an empty helper object: undefined then.
type OverlayNative = {
    sendToOverlay(data: any): boolean;
    wsConnect(port: number): boolean;
    wsSend(port: number, text: string): boolean;
    closeSocket(): void;
};
const Native = (): OverlayNative | undefined => {
    const h = VencordNative.pluginHelpers.XSOverlay as Partial<OverlayNative> | undefined;
    return typeof h?.wsSend === "function" && typeof h.sendToOverlay === "function" ? h as OverlayNative : undefined;
};

const settings = definePluginSettings({
    webSocketPort: {
        type: OptionType.NUMBER,
        description: "Websocket port",
        default: 42070,
        min: 1,
        max: 65535,
        onChange() {
            start();
        }
    },
    preferUDP: {
        type: OptionType.BOOLEAN,
        displayName: "Prefer UDP",
        description: "Enable if you use an older build of XSOverlay unable to connect through websockets",
        default: false,
    },
    botNotifications: {
        type: OptionType.BOOLEAN,
        description: "Allow bot notifications",
        default: false
    },
    serverNotifications: {
        type: OptionType.BOOLEAN,
        description: "Allow server notifications",
        default: true
    },
    dmNotifications: {
        type: OptionType.BOOLEAN,
        displayName: "DM Notifications",
        description: "Allow Direct Message notifications",
        default: true
    },
    groupDmNotifications: {
        type: OptionType.BOOLEAN,
        displayName: "Group DM Notifications",
        description: "Allow Group DM notifications",
        default: true
    },
    callNotifications: {
        type: OptionType.BOOLEAN,
        description: "Allow call notifications",
        default: true
    },
    pingColor: {
        type: OptionType.STRING,
        description: "User mention color",
        default: "#7289da"
    },
    channelPingColor: {
        type: OptionType.STRING,
        description: "Channel mention color",
        default: "#8a2be2"
    },
    soundPath: {
        type: OptionType.STRING,
        description: "Notification sound (default/warning/error)",
        default: "default"
    },
    timeout: {
        type: OptionType.NUMBER,
        description: "Notification duration (secs)",
        default: 3,
        min: 0
    },
    lengthBasedTimeout: {
        type: OptionType.BOOLEAN,
        description: "Extend duration with message length",
        default: true
    },
    opacity: {
        type: OptionType.SLIDER,
        description: "Notif opacity",
        default: 1,
        markers: makeRange(0, 1, 0.1)
    },
    volume: {
        type: OptionType.SLIDER,
        description: "Volume",
        default: 0.2,
        markers: makeRange(0, 1, 0.1)
    },
    testNotification: {
        type: OptionType.COMPONENT,
        description: "",
        component: () => (
            <Button onClick={() => sendOtherNotif("This is a test notification! explode", "Hello from Cinder!")}>
                Send test notification
            </Button>
        ),
    },
});

// Vencord opens the WebSocket at start (and again when the port changes); here native.cpp keeps it.
function start() {
    if (!settings.store.preferUDP) Native()?.wsConnect(settings.store.webSocketPort ?? 42070);
}

let warnedNoNative = false;
function sendToOverlay(notif: NotificationObject) {
    const native = Native();
    if (!native) {
        if (!warnedNoNative) logger.warn("XSOverlay can't be reached on this platform");
        warnedNoNative = true;
        return;
    }
    if (settings.store.preferUDP) {
        native.sendToOverlay(notif);
        return;
    }
    const apiObject: ApiObject = {
        sender: "Cinder",
        target: "xsoverlay",
        command: "SendNotification",
        jsonData: JSON.stringify(notif),
        rawData: null
    };
    native.wsSend(settings.store.webSocketPort ?? 42070, JSON.stringify(apiObject));
}

export default definePlugin({
    name: "XSOverlay",
    description: "Forwards discord notifications to XSOverlay, for easy viewing in VR",
    tags: ["Notifications"],
    authors: [Devs.Nyako],
    privacy: [
        { text: "Sends your notifications, with the message text, to the XSOverlay program on this computer.",
          contacts: ["127.0.0.1"] },
    ],
    security: [],
    searchTerms: ["vr", "notify"],
    settings,

    flux: {
        // Vencord listens to CALL_UPDATE alone; a call's first ring comes as CALL_CREATE, so both,
        // once per ring.
        CALL_CREATE(call: CallAction) { onCall(call); },
        CALL_UPDATE(call: CallAction) { onCall(call); },
        CALL_DELETE({ channelId }: CallAction) { ringingFor.delete(channelId); },
        MESSAGE_CREATE({ message, optimistic }: { message: any; optimistic: boolean; }) {
            if (optimistic || !accountCertain()) return;
            const channel = ChannelStore.getChannel(message.channel_id);
            if (!channel || !shouldNotify(message, channel)) return;

            const pingColor = settings.store.pingColor.replaceAll("#", "").trim();
            const channelPingColor = settings.store.channelPingColor.replaceAll("#", "").trim();
            let finalMsg = hideSpoilers(message.content ?? "", "[spoiler]");
            let titleString = "";

            if (channel.guild_id) {
                const guild = GuildStore.getGuild(channel.guild_id);
                titleString = `${message.author.username} (${guild?.name}, #${channel.name})`;
            }

            switch (channel.type) {
                case ChannelTypes.DM:
                    titleString = message.author.username.trim();
                    break;
                case ChannelTypes.GROUP_DM:
                    titleString = `${message.author.username} (${channelName(channel)})`;
                    break;
            }

            if (message.referenced_message) {
                titleString += " (reply)";
            }

            if (message.embeds?.length > 0) {
                finalMsg += " [embed] ";
                if (message.content === "") {
                    finalMsg = "sent message embed(s)";
                }
            }

            if (message.sticker_items) {
                finalMsg += " [sticker] ";
                if (message.content === "") {
                    finalMsg = "sent a sticker";
                }
            }

            const attachments: any[] = message.attachments ?? [];
            const images = attachments.filter(e =>
                typeof e?.content_type === "string"
                && e?.content_type.startsWith("image")
            );

            images.forEach(img => {
                finalMsg += ` [image: ${fileName(img)}] `;
            });

            attachments.filter(a => a && !a.content_type?.startsWith("image")).forEach(a => {
                finalMsg += ` [attachment: ${fileName(a)}] `;
            });

            // make mentions readable
            if (message.mentions?.length > 0) {
                finalMsg = finalMsg.replace(/<@!?(\d{17,20})>/g, (_, id) => `<color=#${pingColor}><b>@${UserStore.getUser(id)?.username || "unknown-user"}</color></b>`);
            }

            // color role mentions (unity styling btw lol)
            if (message.mention_roles?.length > 0) {
                for (const roleId of message.mention_roles) {
                    const role = GuildRoleStore.getRole(channel.guild_id, roleId);
                    if (!role) continue;
                    const roleColor = role.colorString ?? `#${pingColor}`;
                    finalMsg = finalMsg.replace(`<@&${roleId}>`, `<b><color=${roleColor}>@${role.name}</color></b>`);
                }
            }

            // make emotes and channel mentions readable
            const emoteMatches = finalMsg.match(new RegExp("(<a?:\\w+:\\d+>)", "g"));
            const channelMatches = finalMsg.match(new RegExp("<(#\\d+)>", "g"));

            if (emoteMatches) {
                for (const eMatch of emoteMatches) {
                    finalMsg = finalMsg.replace(new RegExp(`${eMatch}`, "g"), `:${eMatch.split(":")[1]}:`);
                }
            }

            // color channel mentions
            if (channelMatches) {
                for (const cMatch of channelMatches) {
                    let channelId = cMatch.split("<#")[1];
                    channelId = channelId.substring(0, channelId.length - 1);
                    finalMsg = finalMsg.replace(new RegExp(`${cMatch}`, "g"), `<b><color=#${channelPingColor}>#${ChannelStore.getChannel(channelId)?.name ?? "unknown-channel"}</color></b>`);
                }
            }

            sendMsgNotif(titleString, finalMsg, message);
        }
    },

    start,

    stop() {
        revision++;
        ringingFor.clear();
        Native()?.closeSocket();
    },
});

interface CallAction { channelId: string; ringing?: string[]; }

// Channels whose call is ringing you now, so a CALL_UPDATE of the same ring isn't sent twice.
const ringingFor = new Set<string>();
let revision = 0;
let ringAccount = -1;
function onCall({ channelId, ringing }: CallAction) {
    if (!accountCertain()) return;
    if (ringAccount !== accountGeneration()) {
        ringAccount = accountGeneration();
        ringingFor.clear();
    }
    const ringsMe = !!ringing?.includes(UserStore.getCurrentUser()?.id);
    if (!ringsMe) { ringingFor.delete(channelId); return; }
    if (ringingFor.has(channelId)) return;
    ringingFor.add(channelId);
    if (settings.store.callNotifications) {
        const channel = ChannelStore.getChannel(channelId);
        sendOtherNotif("Incoming call", `${channelName(channel)} is calling you...`);
    }
}

function channelName(channel: any) {
    if (!channel) return "Someone";
    const name = (channel.name ?? "").trim();
    if (name) return name;
    const recipients: any[] = channel.rawRecipients ?? channel.recipients ?? [];
    return recipients.map(e => typeof e === "string" ? UserStore.getUser(e)?.username : e?.username).filter(Boolean).join(", ");
}

// Each message type has its own switch. Calls use the separate call setting.
function shouldIgnoreForChannelType(channel: any) {
    if (channel.type === ChannelTypes.DM) return !settings.store.dmNotifications;
    if (channel.type === ChannelTypes.GROUP_DM) return !settings.store.groupDmNotifications;
    return !settings.store.serverNotifications;
}

// The avatar as a PNG, base64 (Vencord: IconUtils.getUserAvatarURL(author, false, 128) read as a data URL).
function avatarUrl(user: any) {
    if (user?.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`;
    const index = user?.discriminator && user.discriminator !== "0"
        ? Number(user.discriminator) % 5
        : Number((BigInt(user?.id ?? 0) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function toBase64(buf: ArrayBuffer) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

function notification(titleString: string, content: string, icon: string | null): NotificationObject {
    return {
        type: 1,
        timeout: settings.store.lengthBasedTimeout ? calculateTimeout(content) : settings.store.timeout,
        height: calculateHeight(content),
        opacity: settings.store.opacity,
        volume: settings.store.volume,
        audioPath: settings.store.soundPath,
        title: titleString,
        content: content,
        useBase64Icon: icon != null,
        icon: icon ?? "default",
        sourceApp: "Cinder"
    };
}

function sendMsgNotif(titleString: string, content: string, message: any) {
    const login = currentLogin(), version = revision;
    fetch(avatarUrl(message.author))
        .then(response => {
            if (!response.ok) throw new Error(`avatar: HTTP ${response.status}`);
            return response.arrayBuffer();
        })
        .then(toBase64)
        .catch(e => {
            logger.warn("could not load the avatar, sending without it", e);
            return null;
        })
        .then(icon => {
            // The account, mute settings or notification preferences can change during the fetch.
            if (version !== revision || login !== currentLogin() || !accountCertain()) return;
            const channel = ChannelStore.getChannel(message.channel_id);
            const current = MessageStore.getMessage(message.channel_id, message.id);
            if (!current || current.deleted || current.content !== message.content
                || current.editedTimestamp !== (message.edited_timestamp ?? null)) return;
            if (channel && shouldNotify(current, channel)) sendToOverlay(notification(titleString, content, icon));
        });
}

function sendOtherNotif(content: string, titleString: string) {
    sendToOverlay(notification(titleString, content, null));
}

// Discord's "should this message notify" (Vencord finds it by ".SUPPRESS_NOTIFICATIONS))return!1"),
// from Cinder's stores.
export function shouldNotify(message: any, channel: any) {
    const currentUser = UserStore.getCurrentUser();
    if (!currentUser || !message?.author || shouldIgnoreForChannelType(channel)) return false;
    if (message.author.id === currentUser.id) return false;
    if (message.author.bot && !settings.store.botNotifications) return false;
    if ((message.flags ?? 0) & SUPPRESS_NOTIFICATIONS) return false;
    if (RelationshipStore.isBlocked(message.author.id)) return false;

    const guildId = channel.guild_id ?? message.guild_id;
    if (UserGuildSettingsStore.isChannelMuted(guildId ?? null, channel.id)) return false;
    if (!guildId) return true;   // DMs and group DMs notify for every message
    if (UserGuildSettingsStore.isMuted(guildId)) return false;

    let level = UserGuildSettingsStore.getChannelMessageNotifications(guildId, channel.id);
    if (level === 3) level = UserGuildSettingsStore.getMessageNotifications(guildId);
    if (level === 0) return true;
    if (level === 2) return false;
    return isMentioned(message, guildId, currentUser.id);
}

function isMentioned(message: any, guildId: string, myId: string) {
    if (message.mentions?.some((u: any) => (u?.id ?? u) === myId)) return true;
    if (message.mention_everyone && !UserGuildSettingsStore.isSuppressEveryoneEnabled(guildId)) return true;
    if (message.mention_roles?.length && !UserGuildSettingsStore.isSuppressRolesEnabled(guildId)) {
        const myRoles: string[] = GuildMemberStore.getMember(guildId, myId)?.roles ?? [];
        if (message.mention_roles.some((r: string) => myRoles.includes(r))) return true;
    }
    return false;
}

function calculateHeight(content: string) {
    if (content.length <= 100) return 100;
    if (content.length <= 200) return 150;
    if (content.length <= 300) return 200;
    return 250;
}

function calculateTimeout(content: string) {
    if (content.length <= 100) return 3;
    if (content.length <= 200) return 4;
    if (content.length <= 300) return 5;
    return 6;
}
