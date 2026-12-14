/*
 * Cinder port of Vencord's VoiceMessages (Devs.Ven, Devs.Vap, Devs.Nickyux).
 *
 * Phoenix has no attach menu to extend, so the plugin adds a /voicemessage command: it opens the
 * Windows file picker and sends the chosen Ogg Opus file as a voice message (flag 1 << 13, the
 * waveform and duration in the attachment, as Vencord sends it). Recording is not available yet
 * (Vencord records through the browser or Discord's native voice module, which Phoenix lacks).
 *
 * The duration is read from the Ogg stream. Vencord computes the waveform from the decoded audio;
 * Phoenix gives plugins no audio decoder, so here it is estimated from the Opus packet sizes (the
 * bitrate rises with loudness), binned and normalised the same way.
 */

import { ApplicationCommandInputType, sendBotMessage } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { openFile, sendFiles } from "@api/Upload";
import { Devs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { FluxDispatcher, MessageActions, PendingReplyStore, showToast, Toasts } from "@webpack/common";

const settings = definePluginSettings({
    noiseSuppression: {
        type: OptionType.BOOLEAN,
        description: "Noise Suppression (for recording, not on Cinder yet)",
        default: true,
    },
    echoCancellation: {
        type: OptionType.BOOLEAN,
        description: "Echo Cancellation (for recording, not on Cinder yet)",
        default: true,
    },
});

type AudioMetadata = {
    waveform: string,
    duration: number,
};
const EMPTY_META: AudioMetadata = {
    waveform: "AAAAAAAAAAAA",
    duration: 1,
};

// Opus frame length in ms from the TOC byte's config (RFC 6716, 3.1).
function frameMs(config: number) {
    if (config < 12) return [10, 20, 40, 60][config & 3];
    if (config < 16) return [10, 20][config & 1];
    return [2.5, 5, 10, 20][config & 3];
}

function packetMs(p: Uint8Array) {
    if (!p.length) return 0;
    const code = p[0] & 3;
    const frames = code === 0 ? 1 : code < 3 ? 2 : p.length > 1 ? p[1] & 0x3f : 0;
    return frames * frameMs(p[0] >> 3);
}

// Reads an Ogg Opus file: its packets (with their length in ms) and its duration in seconds.
// Returns null when the file is not Ogg Opus.
export function readOggOpus(bytes: Uint8Array) {
    const packets: Uint8Array[] = [];
    let partial: number[] = [];
    let lastGranule = 0n, preSkip = 0, isOpus = false, pos = 0;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (pos + 27 <= bytes.length) {
        if (bytes[pos] !== 0x4f || bytes[pos + 1] !== 0x67 || bytes[pos + 2] !== 0x67 || bytes[pos + 3] !== 0x53) return null;   // "OggS"
        const granule = view.getBigInt64(pos + 6, true);
        const nsegs = bytes[pos + 26];
        let body = pos + 27 + nsegs;
        for (let i = 0; i < nsegs; i++) {
            const len = bytes[pos + 27 + i];
            for (let k = 0; k < len && body + k < bytes.length; k++) partial.push(bytes[body + k]);
            body += len;
            if (len < 255) { packets.push(Uint8Array.from(partial)); partial = []; }
        }
        if (granule >= 0n) lastGranule = granule;
        pos = body;
    }
    const head = packets[0];
    if (head && head.length >= 19 && String.fromCharCode(...head.slice(0, 8)) === "OpusHead") {
        isOpus = true;
        preSkip = head[10] | (head[11] << 8);
    }
    if (!isOpus) return null;
    const audio = packets.slice(2);   // OpusHead, OpusTags, then audio
    return { audio, duration: Math.max(0, Number(lastGranule) - preSkip) / 48000 };
}

export function estimateMeta(bytes: Uint8Array): AudioMetadata | null {
    const ogg = readOggOpus(bytes);
    if (!ogg) return null;
    if (!ogg.audio.length || ogg.duration <= 0) return { ...EMPTY_META, duration: Math.max(ogg.duration, EMPTY_META.duration) };

    // Bytes per ms of each packet stand in for its loudness; spread over time.
    const timeline: { t: number, rate: number; }[] = [];
    let t = 0;
    for (const p of ogg.audio) {
        const ms = packetMs(p);
        if (ms > 0) timeline.push({ t, rate: p.length / ms });
        t += ms;
    }
    const total = t || 1;

    // average the samples into much lower resolution bins, maximum of 256 total bins
    const bins = new Uint8Array(Math.min(256, Math.max(Math.min(32, timeline.length), Math.floor(ogg.duration * 10))));
    const sums = new Float64Array(bins.length), counts = new Uint32Array(bins.length);
    for (const { t, rate } of timeline) {
        const b = Math.min(bins.length - 1, Math.floor(t / total * bins.length));
        sums[b] += rate; counts[b]++;
    }
    const rates = Array.from(sums, (s, i) => counts[i] ? s / counts[i] : 0);
    const floor = Math.min(...rates.filter(r => r > 0));   // silence still costs a few bytes
    const top = Math.max(...rates);
    for (let i = 0; i < bins.length; i++)
        bins[i] = top > floor ? ~~((Math.max(0, rates[i] - floor) / (top - floor)) * 0xFF) : 0;

    // Normalize bins with easing
    const maxBin = Math.max(...bins) || 1;
    const ratio = 1 + (0xFF / maxBin - 1) * Math.min(1, 100 * (maxBin / 0xFF) ** 3);
    for (let i = 0; i < bins.length; i++) bins[i] = Math.min(0xFF, ~~(bins[i] * ratio));

    return {
        waveform: btoa(String.fromCharCode(...bins)),
        duration: ogg.duration,
    };
}

async function sendAudio(channelId: string, data: Uint8Array, meta: AudioMetadata) {
    const reply = PendingReplyStore.getPendingReply(channelId);
    if (reply) FluxDispatcher.dispatch({ type: "DELETE_PENDING_REPLY", channelId });

    try {
        await sendFiles(channelId, [{
            name: "voice-message.ogg",
            data,
            contentType: "audio/ogg",
            extra: { waveform: meta.waveform, duration_secs: meta.duration },
        }], "", {
            flags: 1 << 13,
            message_reference: reply ? MessageActions.getSendMessageOptionsForReply(reply)?.messageReference : null,
        });
    } catch (e) {
        console.error("[VoiceMessages] send failed", e);
        showToast("Failed to upload voice message", Toasts.Type.FAILURE);
    }
}

export default definePlugin({
    name: "VoiceMessages",
    description: "Allows you to send voice messages like on mobile. To do so, type /voicemessage and choose an Ogg Opus file",
    tags: ["Voice"],
    authors: [Devs.Ven, Devs.Vap, Devs.Nickyux],
    settings,
    commands: [{
        name: "voicemessage",
        description: "Send an audio file (Ogg Opus) as a voice message",
        inputType: ApplicationCommandInputType.BUILT_IN,
        options: [],
        async execute(_args: any[], { channel }: any) {
            const file = await openFile({ title: "Choose a voice message (.ogg)" });
            if (!file) return;
            const data = new Uint8Array(file.data);
            const meta = estimateMeta(data);
            if (!meta)
                return sendBotMessage(channel.id, { content: "Voice messages have to be OggOpus to be playable on iOS. This file is not, so it was not sent." });
            await sendAudio(channel.id, data, meta);
        },
    }],
});
