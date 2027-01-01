/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

/*
 * Cinder port of Vencord's VcNarrator (Devs.Ven).
 * Says who joins, leaves or moves in your voice channel, and your own mute and deafen, with the
 * system's narrator. Vencord speaks with the browser's speechSynthesis; Phoenix has none, so the
 * plugin's native.cpp speaks through Windows' speech API (SAPI 5, the voices Narrator uses), or
 * speech-dispatcher's spd-say on Linux. Voice changes come from Cinder's VOICE_STATE_UPDATES,
 * built like Discord's (with oldChannelId). Vencord hears your own mute and deafen from Discord's
 * AUDIO_TOGGLE_SELF_MUTE/DEAF; Phoenix sends those toggles to the gateway as a voice state update,
 * which this reads instead (gatewaySend). Vencord's settings text and example buttons are a
 * setting component here (Cinder has no settingsAboutComponent).
 */

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { ErrorCard } from "@components/ErrorCard";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { Devs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";
import { AuthenticationStore, ChannelStore, GuildMemberStore, SearchableSelect, SelectedChannelStore, SelectedGuildStore, useMemo, UsernameUtils, UserStore, VoiceStateStore } from "@webpack/common";

const logger = new Logger("VcNarrator");

interface NarratorVoice {
    name: string;
    voiceURI: string;
    lang: string;
    default: boolean;
}

interface VoiceStateChangeEvent {
    userId: string;
    channelId?: string;
    oldChannelId?: string;
    deaf: boolean;
    mute: boolean;
    selfDeaf: boolean;
    selfMute: boolean;
    sessionId: string;
}

// The native narrator (native.cpp). A platform whose build has none (macOS) gives an empty
// helper object: undefined then.
type NarratorNative = {
    speak(text: string, voiceURI: string | null, volume: number, rate: number): boolean;
    voices(): NarratorVoice[];
    stop?(): boolean;   // what is queued and being said is dropped (older builds have none)
};
const Native = (): NarratorNative | undefined => {
    const h = VencordNative.pluginHelpers.VcNarrator as Partial<NarratorNative> | undefined;
    return typeof h?.speak === "function" && typeof h.voices === "function" ? h as NarratorNative : undefined;
};

let voiceCache: NarratorVoice[] | null = null;
function getVoices(): NarratorVoice[] {
    if (!voiceCache) {
        try { voiceCache = Native()?.voices() ?? []; } catch (e) { logger.error("could not list the narrator voices", e); voiceCache = []; }
    }
    return voiceCache!;
}

export const getDefaultVoice = () => getVoices().find(v => v.default);

export function getCurrentVoice(voices = getVoices()) {
    if (!voices.length) return undefined;

    if (settings.store.voice) {
        const voice = voices.find(v => v.voiceURI === settings.store.voice);
        if (voice) return voice;

        logger.error(`Voice "${settings.store.voice}" not found. Resetting to default.`);
    }

    const voice = voices.find(v => v.default) ?? voices[0];
    settings.store.voice = voice?.voiceURI;
    return voice;
}

function VoicePicker() {
    const { voice } = settings.use(["voice"]);
    const voices = useMemo(() => getVoices(), []);
    const options = useMemo(() => voices.map(v => ({
        label: v.lang ? `${v.name} (${v.lang})` : v.name,
        value: v.voiceURI,
        default: v.default,
    })), [voices]);

    if (!voices.length) return null;
    return (
        <section className={Margins.bottom16}>
            <Heading className={Margins.bottom8}>Voice</Heading>
            <SearchableSelect
                placeholder="Select a voice"
                maxVisibleItems={5}
                options={options}
                value={options.find(o => o.value === (voice ?? getCurrentVoice()?.voiceURI))?.value}
                onChange={v => settings.store.voice = v}
                closeOnSelect
            />
        </section>
    );
}

const wordsToTitle = (words: string[]) => words.map(w => w[0].toUpperCase() + w.slice(1)).join(" ");

function About() {
    const [hasVoices, hasEnglishVoices] = useMemo(() => {
        const voices = getVoices();
        return [voices.length !== 0, voices.some(v => v.lang.startsWith("en"))];
    }, []);

    const types = useMemo(
        () => Object.keys(settings.def).filter(k => k.endsWith("Message")).map(k => k.slice(0, -7)),
        [],
    );

    let errorComponent: any = null;
    if (!hasVoices) {
        let error = "No narrator voices found. ";
        error += !Native()
            ? "Cinder has no narrator on this platform yet"
            : "Try installing some in the Narrator settings of your Operating System (on Linux: speech-dispatcher with a voice such as espeak-ng)";
        errorComponent = <ErrorCard>{error}</ErrorCard>;
    } else if (!hasEnglishVoices) {
        errorComponent = <ErrorCard>You don't have any English voices installed, so the narrator might sound weird</ErrorCard>;
    }

    return (
        <section>
            <Paragraph>
                You can customise the spoken messages above. You can disable specific messages by setting them to nothing
            </Paragraph>
            <Paragraph>
                The special placeholders {"{{USER}}"}, {"{{DISPLAY_NAME}}"}, {"{{NICKNAME}}"} and {"{{CHANNEL}}"}{" "}
                will be replaced with the user's name (nothing if it's yourself), the user's display name, the user's nickname on current server and the channel's name respectively
            </Paragraph>
            {hasEnglishVoices && (
                <>
                    <Heading className={Margins.top20 + " " + Margins.bottom8}>Play Example Sounds</Heading>
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {types.map(t => (
                            <Button key={t} onClick={() => playSample(t)}>
                                {wordsToTitle([t])}
                            </Button>
                        ))}
                    </div>
                </>
            )}
            {errorComponent}
        </section>
    );
}

const settings = definePluginSettings({
    voice: {
        type: OptionType.COMPONENT,
        description: "",
        component: VoicePicker,
    },
    volume: {
        type: OptionType.SLIDER,
        description: "Narrator Volume",
        default: 1,
        markers: [0, 0.25, 0.5, 0.75, 1],
        stickToMarkers: false
    },
    rate: {
        type: OptionType.SLIDER,
        description: "Narrator Speed",
        default: 1,
        markers: [0.1, 0.5, 1, 2, 5, 10],
        stickToMarkers: false
    },
    sayOwnName: {
        description: "Say own name",
        type: OptionType.BOOLEAN,
        default: false
    },
    latinOnly: {
        description: "Strip non latin characters from names before saying them",
        type: OptionType.BOOLEAN,
        default: false
    },
    joinMessage: {
        type: OptionType.STRING,
        description: "Join Message",
        default: "{{USER}} joined"
    },
    leaveMessage: {
        type: OptionType.STRING,
        description: "Leave Message",
        default: "{{USER}} left"
    },
    moveMessage: {
        type: OptionType.STRING,
        description: "Move Message",
        default: "{{USER}} moved to {{CHANNEL}}"
    },
    muteMessage: {
        type: OptionType.STRING,
        description: "Mute Message (only self for now)",
        default: "{{USER}} muted"
    },
    unmuteMessage: {
        type: OptionType.STRING,
        description: "Unmute Message (only self for now)",
        default: "{{USER}} unmuted"
    },
    deafenMessage: {
        type: OptionType.STRING,
        description: "Deafen Message (only self for now)",
        default: "{{USER}} deafened"
    },
    undeafenMessage: {
        type: OptionType.STRING,
        description: "Undeafen Message (only self for now)",
        default: "{{USER}} undeafened"
    },
    about: {
        type: OptionType.COMPONENT,
        description: "",
        component: About,
    },
});

// Mute/Deaf for other people than you is left out, as in Vencord: otherwise someone can spam it.

let warnedNoNarrator = false;
function speak(text: string) {
    if (!text) return;

    const { volume, rate } = settings.store;
    const native = Native();
    if (!native) {
        if (!warnedNoNarrator) logger.warn("No narrator on this platform, so nothing is said");
        warnedNoNarrator = true;
        return;
    }
    native.speak(text, getCurrentVoice()?.voiceURI ?? null, volume, rate);
}

function clean(str: string) {
    const replacer = settings.store.latinOnly
        ? /[^\p{Script=Latin}\p{Number}\p{Punctuation}\s]/gu
        : /[^\p{Letter}\p{Number}\p{Punctuation}\s]/gu;

    return str.normalize("NFKC")
        .replace(replacer, "")
        .replace(/_{2,}/g, "_")
        .trim();
}

function formatText(str: string, user: string, channel: string, displayName: string, nickname: string) {
    // Names may look like placeholders. Only read placeholders from the template.
    const values: Record<string, string> = {
        USER: clean(user) || (user ? "Someone" : ""),
        CHANNEL: clean(channel) || "channel",
        DISPLAY_NAME: clean(displayName) || (displayName ? "Someone" : ""),
        NICKNAME: clean(nickname) || (nickname ? "Someone" : ""),
    };
    return str.replace(/\{\{(USER|CHANNEL|DISPLAY_NAME|NICKNAME)\}\}/g, (_, field) => values[field]);
}

// For every user, channelId and oldChannelId will differ when moving channel.
// Only for the local user, channelId and oldChannelId will be the same when moving channel,
// for some ungodly reason (on Discord; kept as Vencord has it)
let myLastChannelId: string | undefined;

function getTypeAndChannelId({ channelId, oldChannelId }: VoiceStateChangeEvent, isMe: boolean) {
    if (isMe && channelId !== myLastChannelId) {
        oldChannelId = myLastChannelId;
        myLastChannelId = channelId;
    }

    if (channelId !== oldChannelId) {
        if (channelId) return [oldChannelId ? "move" : "join", channelId];
        if (oldChannelId) return ["leave", oldChannelId];
    }
    return ["", ""];
}

function playSample(type: string) {
    const currentUser = UserStore.getCurrentUser();
    const myGuildId = SelectedGuildStore.getGuildId();

    speak(formatText(
        settings.store[type + "Message"],
        currentUser.username,
        "general",
        UsernameUtils.getName(currentUser),
        GuildMemberStore.getNick(myGuildId!, currentUser.id) ?? currentUser.username
    ));
}

// The mute and deafen this client last sent with a voice state update (gatewaySend).
let lastSent: { channelId: string | null; selfMute: boolean; selfDeaf: boolean; } | null = null;

export default definePlugin({
    name: "VcNarrator",
    description: "Announces when users join, leave, or move voice channels via narrator",
    tags: ["Voice", "Accessibility"],
    authors: [Devs.Ven],
    privacy: [],
    security: [
        { text: "Starts your system's speech program on Linux to read names aloud." },
    ],

    settings,

    flux: {
        VOICE_STATE_UPDATES({ voiceStates }: { voiceStates: VoiceStateChangeEvent[]; }) {
            const myGuildId = SelectedGuildStore.getGuildId();
            const myChanId = SelectedChannelStore.getVoiceChannelId();
            const myId = UserStore.getCurrentUser()?.id;
            if (!myId) return;

            if (ChannelStore.getChannel(myChanId!)?.type === 13 /* Stage Channel */) return;

            for (const state of voiceStates) {
                const { userId, channelId, oldChannelId } = state;
                const isMe = userId === myId;
                if (isMe && state.sessionId !== AuthenticationStore.getSessionId()) continue;
                // Moved by someone else: the next mute toggle is sent with the new channel, so
                // lastSent follows (its mute and deafen stay what this client last sent).
                if (isMe) lastSent = channelId ? { selfMute: !!state.selfMute, selfDeaf: !!state.selfDeaf, ...lastSent, channelId } : null;
                if (!isMe) {
                    if (!myChanId) continue;
                    if (channelId !== myChanId && oldChannelId !== myChanId) continue;
                }

                const [type, id] = getTypeAndChannelId(state, isMe);
                if (!type) continue;

                const template = settings.store[type + "Message"];
                const userObj = UserStore.getUser(userId);
                const user = isMe && !settings.store.sayOwnName ? "" : userObj?.username ?? "Someone";
                const displayName = user && (UsernameUtils.getName(userObj) ?? user);
                const nickname = user && (GuildMemberStore.getNick(myGuildId!, userId) ?? displayName);
                const channel = ChannelStore.getChannel(id)?.name ?? "";

                speak(formatText(template, user, channel, displayName, nickname));
            }
        },
    },

    // Vencord: AUDIO_TOGGLE_SELF_MUTE / AUDIO_TOGGLE_SELF_DEAF. Phoenix sends a mute or deafen
    // toggle in a voice channel as a voice state update with the same channel.
    gatewaySend: {
        VOICE_STATE_UPDATE(d: any) {
            const now = { channelId: d?.channel_id ?? null, selfMute: !!d?.self_mute, selfDeaf: !!d?.self_deaf };
            const before = lastSent;
            lastSent = now;
            if (!before || !now.channelId || before.channelId !== now.channelId) return;

            let event = "";
            if (before.selfDeaf !== now.selfDeaf) event = now.selfDeaf ? "deafen" : "undeafen";
            else if (before.selfMute !== now.selfMute) event = now.selfMute ? "mute" : "unmute";
            if (!event) return;

            // Inside the send: Phoenix waits for this, so the speech is queued for later.
            const channel = ChannelStore.getChannel(now.channelId)?.name ?? "";
            setTimeout(() => speak(formatText(settings.store[event + "Message"], "", channel, "", "")), 0);
        },
    },

    start() {
        voiceCache = null;
        lastSent = null;
        myLastChannelId = SelectedChannelStore.getVoiceChannelId();
        const s = myLastChannelId ? VoiceStateStore.getVoiceStateForChannel(myLastChannelId) : undefined;
        if (s) lastSent = { channelId: myLastChannelId!, selfMute: !!s.selfMute, selfDeaf: !!s.selfDeaf };
        if (getVoices().length === 0) {
            logger.warn(
                "SpeechSynthesis not supported or no Narrator voices found. Thus, this plugin will not work. Check my Settings for more info"
            );
        }
    },

    // Turned off: announcements still queued or being said stop, as speechSynthesis.cancel() would.
    stop() {
        try { Native()?.stop?.(); } catch (e) { logger.error("could not stop the narrator", e); }
    },
});
