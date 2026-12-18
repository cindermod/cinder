// Makes the VoiceMessages waveform fixtures (needs ffmpeg with libopus): a synthetic voice-like
// signal (voiced harmonics with a moving formant, a noise burst, pauses, loud and quiet parts),
// encoded in Opus's SILK and hybrid modes, and expected.json: Vencord's waveform of each file,
// computed as Vencord does (RMS of 100 ms slices, eased) from ffmpeg's libopus decode.
// Run: node runtime/test/fixtures/voicemessages/make.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vm-fixtures-"));

// 3.2 s at 48 kHz, two channels (right: the left at half level, 3 ms later).
const rate = 48000, n = Math.round(3.2 * rate);
let seed = 1;
const noise = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 31 - 1);
const left = new Float32Array(n);
let phase = 0;
for (let i = 0; i < n; i++) {
    const t = i / rate;
    let v = 0;
    if (t < 0.9 || (t > 1.5 && t < 2.4)) {               // voiced: 110-180 Hz, 12 harmonics
        const f0 = 140 + 40 * Math.sin(2 * Math.PI * 1.3 * t);
        phase += 2 * Math.PI * f0 / rate;
        const formant = 500 + 400 * Math.sin(2 * Math.PI * 2.1 * t);
        for (let h = 1; h <= 12; h++) v += Math.sin(h * phase) / (1 + ((h * f0 - formant) / 300) ** 2);
        v *= 0.12 * (0.3 + 0.7 * Math.abs(Math.sin(2 * Math.PI * 1.7 * t)));
        if (t > 1.5) v *= 2.5;                            // louder second phrase
    } else if (t > 1.0 && t < 1.3) v = 0.08 * noise();    // unvoiced burst
    left[i] = Math.max(-1, Math.min(1, v));
}
const right = new Float32Array(n);
for (let i = 144; i < n; i++) right[i] = 0.5 * left[i - 144];
const wav = (chans) => {
    const C = chans.length, data = Buffer.alloc(n * C * 2);
    for (let i = 0; i < n; i++) for (let c = 0; c < C; c++) data.writeInt16LE(Math.round(chans[c][i] * 32767), (i * C + c) * 2);
    const h = Buffer.alloc(44);
    h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
    h.writeUInt16LE(C, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * C * 2, 28); h.writeUInt16LE(C * 2, 32); h.writeUInt16LE(16, 34);
    h.write("data", 36); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
};
fs.writeFileSync(path.join(tmp, "src.wav"), wav([left, right]));

const ff = (...a) => execFileSync("ffmpeg", ["-loglevel", "error", "-y", ...a]);
const files = {
    // SILK only: narrowband, 10 ms frames; wideband, 60 ms frames with redundant (LBRR) copies;
    // stereo, 40 ms frames with LBRR. Then hybrid (SILK and CELT in one frame).
    "silk-nb-10ms.ogg": ["-ac", "1", "-ar", "8000", "-b:a", "8k", "-frame_duration", "10"],
    "silk-wb-60ms-fec.ogg": ["-ac", "1", "-ar", "16000", "-b:a", "20k", "-frame_duration", "60", "-fec", "1", "-packet_loss", "30"],
    "silk-stereo-40ms-fec.ogg": ["-ac", "2", "-ar", "16000", "-b:a", "32k", "-frame_duration", "40", "-fec", "1", "-packet_loss", "30"],
    "hybrid.ogg": ["-ac", "1", "-b:a", "28k", "-frame_duration", "20"],
};
const vencord = pcm => {   // VoiceMessages' waveform, as Vencord computes it from the decoded channel 0
    const bins = new Uint8Array(Math.min(Math.max(Math.floor(pcm.length / 48000 * 10), Math.min(32, pcm.length)), 256));
    const per = Math.floor(pcm.length / bins.length);
    for (let b = 0; b < bins.length; b++) {
        let sq = 0;
        for (let o = 0; o < per; o++) sq += pcm[b * per + o] ** 2;
        bins[b] = ~~(Math.sqrt(sq / per) * 0xFF);
    }
    const max = Math.max(...bins), ratio = 1 + (0xFF / max - 1) * Math.min(1, 100 * (max / 0xFF) ** 3);
    for (let i = 0; i < bins.length; i++) bins[i] = Math.min(0xFF, ~~(bins[i] * ratio));
    return [...bins];
};
const expected = {};
for (const [name, args] of Object.entries(files)) {
    const out = path.join(here, name), raw = path.join(tmp, name + ".f32");
    ff("-i", path.join(tmp, "src.wav"), ...args, "-c:a", "libopus", "-application", "voip", "-map_metadata", "-1", "-fflags", "+bitexact", out);
    ff("-c:a", "libopus", "-i", out, "-af", "pan=mono|c0=c0", "-ar", "48000", "-f", "f32le", raw);
    const b = fs.readFileSync(raw);
    expected[name] = vencord(new Float32Array(b.buffer, b.byteOffset, b.length / 4));
}
fs.writeFileSync(path.join(here, "expected.json"), JSON.stringify(expected, null, 0).replace(/\],/g, "],\n") + "\n");
fs.rmSync(tmp, { recursive: true, force: true });
console.log("wrote", Object.keys(files).join(", "), "and expected.json");
