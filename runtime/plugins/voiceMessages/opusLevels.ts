/*
 * Loudness of Opus audio without decoding it, for VoiceMessages' waveform.
 *
 * A CELT frame (Opus's music/general mode) starts with the energy of each of its frequency bands at
 * 6 dB resolution ("coarse energy", RFC 6716 4.3.2.1). This reads that much of each frame, exactly
 * as libopus's decoder does, and turns the band energies back into the decoded audio's mean square:
 * CELT's pre-emphasis and pitch pre-filter are undone, and a constant fitted against libopus's own
 * decode sets the scale (it holds to about 1 dB across encoders, bitrates, frame sizes and content).
 * The rest of each frame is skipped.
 *
 * SILK frames (Opus's speech mode) carry their level only through the whole excitation and LPC
 * filter, so they are decoded (silk.ts) and their samples measured. A hybrid frame is a SILK frame
 * (up to 8 kHz) followed by CELT bands from 8 kHz up: the two levels add.
 *
 * Ported from libopus (Xiph.Org, Skype, CSIRO and others; BSD-3-Clause): celt/entdec.c (the range
 * decoder), celt/laplace.c, celt/quant_bands.c (coarse energy and its tables), celt/celt_decoder.c
 * (the frame header), celt/modes.c (band edges).
 */

import { silkDecodeFrame, silkDecoder, silkReset } from "./silk";

// ---- Opus packet framing (RFC 6716 3.2) ---------------------------------------------------------
export function opusFrames(p: Uint8Array): Uint8Array[] {
    if (!p.length) return [];
    const code = p[0] & 3;
    let i = 1;
    const size = () => {
        if (i >= p.length) throw new Error("truncated");
        const a = p[i++];
        if (a < 252) return a;
        if (i >= p.length) throw new Error("truncated");
        return a + 4 * p[i++];
    };
    try {
        if (code === 0) return [p.subarray(1)];
        if (code === 1) { const n = (p.length - 1) >> 1; return [p.subarray(1, 1 + n), p.subarray(1 + n, 1 + 2 * n)]; }
        if (code === 2) { const n = size(); return i + n > p.length ? [] : [p.subarray(i, i + n), p.subarray(i + n)]; }
        const fc = p[i++], count = fc & 0x3f;
        let pad = 0;
        if (fc & 0x40) { let b; do { b = p[i++]; pad += b === 255 ? 254 : b; } while (b === 255); }
        const end = p.length - pad, out: Uint8Array[] = [];
        if (fc & 0x80) {
            const sizes: number[] = [];
            for (let k = 0; k < count - 1; k++) sizes.push(size());
            for (const n of sizes) { out.push(p.subarray(i, i + n)); i += n; }
            out.push(p.subarray(i, end));
        } else {
            const n = Math.floor((end - i) / (count || 1));
            for (let k = 0; k < count; k++) { out.push(p.subarray(i, i + n)); i += n; }
        }
        return out;
    } catch {
        return [];
    }
}

// ---- range decoder (celt/entdec.c, celt/laplace.c) -----------------------------------------------
// One decoder, reset for each frame. Its state lives in these variables, which QuickJS reaches
// faster than an object's properties.
const ilog = (x: number) => 32 - Math.clz32(x);
let buf = new Uint8Array(0), offs = 0, endOffs = 0, endWindow = 0, nendBits = 0, nbitsTotal = 0, rng = 0, rem = 0, val = 0, ext = 0;

function normalize() {
    while (rng <= 0x800000) {
        if (rng <= 0) throw new Error("range decoder stuck");   // never on valid tables, but this reads user files
        nbitsTotal += 8;
        rng *= 256;
        const next = offs < buf.length ? buf[offs++] : 0;
        const sym = ((rem << 8) | next) >> 1;
        rem = next;
        val = ((val << 8) + (255 & ~sym)) & 0x7fffffff;
    }
}
export function decInit(frame: Uint8Array) {
    buf = frame; offs = 0; endOffs = 0; endWindow = 0; nendBits = 0; nbitsTotal = 9; rng = 128; ext = 0;
    rem = offs < buf.length ? buf[offs++] : 0;
    val = rng - 1 - (rem >> 1);
    normalize();
}
export const ecTell = () => nbitsTotal - ilog(rng);
function decode(ft: number) {
    ext = (rng / ft) >>> 0;
    return ft - Math.min(((val / ext) >>> 0) + 1, ft);
}
function update(fl: number, fh: number, ft: number) {
    const s = ext * (ft - fh);
    val -= s;
    rng = fl > 0 ? ext * (fh - fl) : rng - s;
    normalize();
}
export function bitLogp(logp: number) {
    const s = rng >>> logp, ret = val < s;
    if (!ret) val -= s;
    rng = ret ? s : rng - s;
    normalize();
    return ret ? 1 : 0;
}
export function icdf(table: ArrayLike<number>, ftb: number, off = 0) {
    const r = rng >>> ftb;
    let s = rng, t, ret = -1;
    do { t = s; s = r * table[off + ++ret]; } while (val < s);
    val -= s;
    rng = t - s;
    normalize();
    return ret;
}
function bits(n: number) {
    let window = endWindow, available = nendBits;
    if (available < n) {
        do {
            window = (window | ((endOffs < buf.length ? buf[buf.length - ++endOffs] : 0) << available)) >>> 0;
            available += 8;
        } while (available <= 24);
    }
    const ret = (window & ((1 << n) - 1)) >>> 0;
    endWindow = window >>> n;
    nendBits = available - n;
    nbitsTotal += n;
    return ret;
}
export function uint(ft: number) {
    ft--;
    let ftb = ilog(ft);
    if (ftb > 8) {
        ftb -= 8;
        const f = (ft >>> ftb) + 1, s = decode(f);
        update(s, s + 1, f);
        const t = s * (1 << ftb) + bits(ftb);
        return t <= ft ? t : ft;
    }
    const s = decode(ft + 1);
    update(s, s + 1, ft + 1);
    return s;
}
// ec_laplace_decode, with LAPLACE_MINP 1 and LAPLACE_NMIN 16.
function laplace(fs: number, decay: number) {
    let v = 0, fl = 0;
    ext = rng >>> 15;
    const fm = 32768 - Math.min(((val / ext) >>> 0) + 1, 32768);
    if (fm >= fs) {
        v++;
        fl = fs;
        fs = (((32768 - 32 - fs) * (16384 - decay)) >> 15) + 1;
        while (fs > 1 && fm >= fl + 2 * fs) {
            fs *= 2;
            fl += fs;
            fs = (((fs - 2) * decay) >> 15) + 1;
            v++;
        }
        if (fs <= 1) { const di = (fm - fl) >> 1; v += di; fl += 2 * di; }
        if (fm < fl + fs) v = -v;
        else fl += fs;
    }
    update(fl, Math.min(fl + fs, 32768), 32768);
    return v;
}

// ---- CELT coarse energy (celt/quant_bands.c, celt/celt_decoder.c) --------------------------------
const NB_BANDS = 21;
const E_MEANS = [6.4375, 6.25, 5.75, 5.3125, 5.0625, 4.8125, 4.5, 4.375, 4.875, 4.6875, 4.5625, 4.4375, 4.875, 4.625, 4.3125, 4.5, 4.375, 4.625, 4.75, 4.4375, 3.75];
const E_BANDS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24, 28, 34, 40, 48, 60, 78, 100];   // in 200 Hz steps
const PRED_COEF = [29440 / 32768, 26112 / 32768, 21248 / 32768, 16384 / 32768];
const BETA_COEF = [30147 / 32768, 22282 / 32768, 12124 / 32768, 6554 / 32768];
const BETA_INTRA = 4915 / 32768;
const SMALL_ENERGY_ICDF = [2, 1, 0], TAPSET_ICDF = [2, 1, 0];
// e_prob_model[frame size][inter, intra]: probability of 0 and decay of each band, in Q8.
const E_PROB_MODEL = [
    [[72, 127, 65, 129, 66, 128, 65, 128, 64, 128, 62, 128, 64, 128, 64, 128, 92, 78, 92, 79, 92, 78, 90, 79, 116, 41, 115, 40, 114, 40, 132, 26, 132, 26, 145, 17, 161, 12, 176, 10, 177, 11],
        [24, 179, 48, 138, 54, 135, 54, 132, 53, 134, 56, 133, 55, 132, 55, 132, 61, 114, 70, 96, 74, 88, 75, 88, 87, 74, 89, 66, 91, 67, 100, 59, 108, 50, 120, 40, 122, 37, 97, 43, 78, 50]],
    [[83, 78, 84, 81, 88, 75, 86, 74, 87, 71, 90, 73, 93, 74, 93, 74, 109, 40, 114, 36, 117, 34, 117, 34, 143, 17, 145, 18, 146, 19, 162, 12, 165, 10, 178, 7, 189, 6, 190, 8, 177, 9],
        [23, 178, 54, 115, 63, 102, 66, 98, 69, 99, 74, 89, 71, 91, 73, 91, 78, 89, 86, 80, 92, 66, 93, 64, 102, 59, 103, 60, 104, 60, 117, 52, 123, 44, 138, 35, 133, 31, 97, 38, 77, 45]],
    [[61, 90, 93, 60, 105, 42, 107, 41, 110, 45, 116, 38, 113, 38, 112, 38, 124, 26, 132, 27, 136, 19, 140, 20, 155, 14, 159, 16, 158, 18, 170, 13, 177, 10, 187, 8, 192, 6, 175, 9, 159, 10],
        [21, 178, 59, 110, 71, 86, 75, 85, 84, 83, 91, 66, 88, 73, 87, 72, 92, 75, 98, 72, 105, 58, 107, 54, 115, 52, 114, 55, 112, 56, 129, 51, 132, 40, 150, 33, 140, 29, 98, 35, 77, 42]],
    [[42, 121, 96, 66, 108, 43, 111, 40, 117, 44, 123, 32, 120, 36, 119, 33, 127, 33, 134, 34, 139, 21, 147, 23, 152, 20, 158, 25, 154, 26, 166, 21, 173, 16, 184, 13, 184, 10, 150, 13, 139, 15],
        [22, 178, 63, 114, 74, 82, 84, 83, 92, 82, 103, 62, 96, 72, 96, 67, 101, 73, 107, 72, 113, 55, 118, 52, 125, 52, 118, 52, 117, 55, 135, 49, 137, 39, 157, 32, 145, 29, 97, 33, 77, 40]],
];
const END_BAND = [13, 17, 17, 19, 21];   // by bandwidth: NB, MB, WB, SWB, FB

// CELT codes the spectrum of pre-emphasised audio (1 - 0.85 z^-1, celt/celt.h); the decoder's
// de-emphasis gives this power back to each band (taken at the band's middle frequency).
const DEEMPH_POWER = E_BANDS.slice(0, NB_BANDS).map((lo, i) => {
    const w = Math.PI * (lo + E_BANDS[i + 1]) / 2 * 200 / 24000;
    return 1 / (1 - 1.7 * Math.cos(w) + 0.7225);
});

const CELT_SCALE = 2 ** -10.65;   // decoded RMS / sqrt(band power / N), fitted against libopus
const FRAME_SAMPLES = (config: number) =>
    config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
// 2^(2x) * DEEMPH_POWER[i] * CELT_SCALE^2, as e^(LN4 x + BAND_LOG[i])
const LN4 = 2 * Math.LN2, BAND_LOG = DEEMPH_POWER.map(p => Math.log(p * CELT_SCALE * CELT_SCALE));

// The mean square of one CELT frame's decoded samples (channel 0, as Vencord reads channel 0),
// from its coarse band energies; 0 for a silent or empty frame. `old` is libopus's oldBandE for
// 2 channels, carried between frames. A hybrid frame's CELT part starts at band 17, read on from
// where SILK left the range decoder, within its first `total` bits.
function celtFrameMeanSquare(old: Float64Array, frame: Uint8Array, toc: number, N: number, start = 0, total = frame.length * 8): number {
    const config = toc >> 3, C = toc & 4 ? 2 : 1, LM = config < 12 ? 3 : config < 16 ? (config & 1) + 2 : config & 3;
    const end = END_BAND[config < 12 ? 2 : config < 14 ? 3 : config < 16 ? 4 : config < 20 ? 0 : config < 24 ? 2 : config < 28 ? 3 : 4];
    if (frame.length <= 1) return 0;
    if (start === 0) decInit(frame);
    if (C === 1) for (let i = 0; i < NB_BANDS; i++) old[i] = Math.max(old[i], old[NB_BANDS + i]);
    let tell = ecTell();
    const silence = tell >= total ? 1 : tell === 1 ? bitLogp(15) : 0;
    if (silence) { old.fill(-28); return 0; }
    // The pitch post-filter (celt.c comb_filter: recursive, its taps sum to 1) gives back what the
    // encoder's pre-filter took from the harmonics, 1 / (1 - gain) there.
    let postGain = 0;
    if (start === 0 && tell + 16 <= total) {
        if (bitLogp(1)) {
            const octave = uint(6);
            bits(4 + octave);
            postGain = 0.09375 * (bits(3) + 1);
            if (ecTell() + 2 <= total) icdf(TAPSET_ICDF, 2);
        }
        tell = ecTell();
    }
    if (LM > 0 && tell + 3 <= total) { bitLogp(3); tell = ecTell(); }   // transient
    const intra = tell + 3 <= total ? bitLogp(3) : 0;
    const prob = E_PROB_MODEL[LM][intra], coef = intra ? 0 : PRED_COEF[LM], beta = intra ? BETA_INTRA : BETA_COEF[LM];
    const prev = [0, 0];
    for (let i = start; i < end; i++) {
        for (let c = 0; c < C; c++) {
            const left = total - ecTell();
            let qi;
            if (left >= 15) { const pi = 2 * Math.min(i, 20); qi = laplace(prob[pi] << 7, prob[pi + 1] << 6); }
            else if (left >= 2) { qi = icdf(SMALL_ENERGY_ICDF, 2); qi = (qi >> 1) ^ -(qi & 1); }
            else if (left >= 1) qi = -bitLogp(1);
            else qi = -1;
            const k = i + c * NB_BANDS;
            old[k] = coef * Math.max(-9, old[k]) + prev[c] + qi;
            prev[c] += qi - beta * qi;
        }
    }
    for (let c = 0; c < 2; c++) {
        for (let i = 0; i < start; i++) old[c * NB_BANDS + i] = 0;
        for (let i = end; i < NB_BANDS; i++) old[c * NB_BANDS + i] = 0;
    }
    if (C === 1) for (let i = 0; i < NB_BANDS; i++) old[NB_BANDS + i] = old[i];
    let sum = 0;
    for (let i = start; i < end; i++) sum += Math.exp(LN4 * (old[i] + E_MEANS[i]) + BAND_LOG[i]);
    return sum / N / ((1 - postGain) * (1 - postGain));
}

// ---- the decoded audio's level -------------------------------------------------------------------
export type Timeline = { t: number; N: number; ms: number; }[];

// The mean square of each frame along the decoded audio (sample 0 is the first after pre-skip), or
// null when the file can't be read.
export function opusTimeline(packets: Uint8Array[], preSkip: number): Timeline | null {
    try {
        const it = readTimeline(packets, preSkip);
        let r = it.next();
        while (!r.done) r = it.next();
        return r.value;
    } catch {
        return null;
    }
}

// The same, letting other work run between packets: decoding SILK takes about 13 ms per second of
// audio in QuickJS (CELT about 0.6 ms).
export async function opusTimelineAsync(packets: Uint8Array[], preSkip: number): Promise<Timeline | null> {
    try {
        const it = readTimeline(packets, preSkip);
        let r = it.next();
        while (!r.done) {
            await new Promise(res => setTimeout(res, 0));
            r = it.next();
        }
        return r.value;
    } catch {
        return null;
    }
}

const SILK_RATE = [8, 12, 16];   // kHz, by bandwidth: NB, MB, WB (hybrid: 16)

// Pauses (yields) between packets after each 50 SILK frames (a second of audio or so).
function* readTimeline(packets: Uint8Array[], preSkip: number): Generator<void, Timeline | null> {
    const old = new Float64Array(2 * NB_BANDS), out: Timeline = [];
    const silk = silkDecoder();
    let t = -preSkip, prevCelt = true, first = true, work = 0;
    for (const p of packets) {
        if (work >= 50) { work = 0; yield; }
        if (!p.length) continue;
        const toc = p[0], config = toc >> 3;
        const N = FRAME_SAMPLES(config), celtOnly = config >= 16;
        // libopus resets SILK when coming from CELT, and CELT when the mode changes to or from CELT.
        if (!celtOnly && prevCelt && !first) silkReset(silk);
        if (celtOnly !== prevCelt && !first) old.fill(0);
        prevCelt = celtOnly; first = false;
        for (const frame of opusFrames(p)) {
            if (celtOnly) {
                out.push({ t, N, ms: celtFrameMeanSquare(old, frame, toc, N) });
                t += N;
                continue;
            }
            const fs = config < 12 ? SILK_RATE[config >> 2] : 16, ms = N / 48;
            if (frame.length <= 1) {   // DTX: nothing sent (libopus fills in comfort noise), silence
                out.push({ t, N, ms: 0 });
                t += N;
                continue;
            }
            decInit(frame);
            const parts = ms > 20 ? ms / 20 : 1;
            work += parts;
            const frameStart = out.length;
            for (let f = 0; f < parts; f++) {
                // SILK gives the samples: a level per millisecond, so a sharp start or stop stays sharp.
                const left = silkDecodeFrame(silk, fs, ms, f === 0, toc & 4 ? 2 : 1), L = fs * ms / parts;
                for (let i = 1; i <= L; i += fs) {
                    let sq = 0;
                    for (let j = i; j < i + fs; j++) sq += left[j] * left[j];
                    out.push({ t, N: 48, ms: sq / fs / (32768 * 32768) });
                    t += 48;
                }
            }
            if (config >= 12) {
                // Hybrid: CELT's bands above SILK's, after the redundancy flags (opus_decoder.c).
                let total = frame.length * 8;
                if (ecTell() + 37 <= total && bitLogp(12)) {
                    bitLogp(1);
                    total -= (uint(256) + 2) * 8;
                }
                const high = ecTell() <= total ? celtFrameMeanSquare(old, frame, toc, N, 17, total) : 0;
                for (let k = frameStart; k < out.length; k++) out[k].ms += high;
            }
        }
    }
    return out;
}

// Vencord's bins: the RMS of `length` samples cut into equal slices (one per 100 ms, 32 to 256), as
// bytes, then normalised with Vencord's easing.
export function waveformFrom(timeline: Timeline, length: number) {
    const nBins = Math.min(Math.max(Math.floor(length / 48000 * 10), Math.min(32, length)), 256);
    const per = Math.floor(length / nBins), bins = new Uint8Array(nBins);
    let f = 0;
    for (let b = 0; b < nBins; b++) {
        const lo = b * per, hi = lo + per;
        while (f < timeline.length && timeline[f].t + timeline[f].N <= lo) f++;
        let sum = 0;
        for (let k = f; k < timeline.length && timeline[k].t < hi; k++) {
            const { t, N, ms } = timeline[k];
            sum += ms * (Math.min(hi, t + N) - Math.max(lo, t));
        }
        bins[b] = ~~(Math.sqrt(sum / per) * 0xFF);
    }
    const maxBin = Math.max(...bins);
    const ratio = 1 + (0xFF / maxBin - 1) * Math.min(1, 100 * (maxBin / 0xFF) ** 3);
    for (let i = 0; i < nBins; i++) bins[i] = Math.min(0xFF, ~~(bins[i] * ratio));
    return bins;
}
