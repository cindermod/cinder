/*
 * SILK decoding (Opus's speech mode), for VoiceMessages' waveform: the decoded level of each SILK
 * frame, which only the whole decode gives (a SILK gain is the quantiser's step, not the level).
 *
 * The bitstream is read exactly as libopus reads it (side information, pulses, gains, NLSFs to LPC
 * coefficients, pitch lags and LTP filters, all in libopus's integer arithmetic). The synthesis
 * (LTP and LPC filters) runs in floating point on the output scale: the level comes out the same
 * as libopus's to well under 0.1 dB, without its fixed-point state rescaling. Packet loss
 * concealment and comfort noise are left out (a file has no lost packets). Stereo frames give the
 * left channel, which is what Vencord measures.
 *
 * Ported from libopus (Xiph.Org, Skype Limited and others; BSD-3-Clause): silk/dec_API.c,
 * decode_frame.c, decode_indices.c, decode_pulses.c, shell_coder.c, code_signs.c,
 * decode_parameters.c, gain_quant.c, log2lin.c, NLSF_decode.c, NLSF_unpack.c, NLSF_stabilize.c,
 * NLSF2A.c, LPC_fit.c, LPC_inv_pred_gain.c, bwexpander_32.c, decode_pitch.c, decode_core.c,
 * decoder_set_fs.c, stereo_decode_pred.c, stereo_MS_to_LR.c. Tables in silkTables.ts.
 */

import { bitLogp, icdf } from "./opusLevels";
import * as T from "./silkTables";

const TYPE_NO_VOICE_ACTIVITY = 0, TYPE_VOICED = 2;
const CODE_INDEPENDENTLY = 0, CODE_INDEPENDENTLY_NO_LTP_SCALING = 1, CODE_CONDITIONALLY = 2;
const MAX_LPC_ORDER = 16, LTP_ORDER = 5, SHELL = 16, MAX_PULSES = 16;

type NLSFCodebook = {
    nVectors: number; order: number; quantStepSize_Q16: number; CB1_NLSF_Q8: Uint8Array; CB1_Wght_Q9: Int16Array;
    CB1_iCDF: Uint8Array; pred_Q8: Uint8Array; ec_sel: Uint8Array; ec_iCDF: Uint8Array; deltaMin_Q15: Int16Array;
};
const CB_NB_MB: NLSFCodebook = {
    nVectors: 32, order: 10, quantStepSize_Q16: 11796, CB1_NLSF_Q8: T.NLSF_CB1_NB_MB_Q8, CB1_Wght_Q9: T.NLSF_CB1_Wght_Q9,
    CB1_iCDF: T.NLSF_CB1_iCDF_NB_MB, pred_Q8: T.NLSF_PRED_NB_MB_Q8, ec_sel: T.NLSF_CB2_SELECT_NB_MB, ec_iCDF: T.NLSF_CB2_iCDF_NB_MB,
    deltaMin_Q15: T.NLSF_DELTA_MIN_NB_MB_Q15,
};
const CB_WB: NLSFCodebook = {
    nVectors: 32, order: 16, quantStepSize_Q16: 9830, CB1_NLSF_Q8: T.NLSF_CB1_WB_Q8, CB1_Wght_Q9: T.NLSF_CB1_WB_Wght_Q9,
    CB1_iCDF: T.NLSF_CB1_iCDF_WB, pred_Q8: T.NLSF_PRED_WB_Q8, ec_sel: T.NLSF_CB2_SELECT_WB, ec_iCDF: T.NLSF_CB2_iCDF_WB,
    deltaMin_Q15: T.NLSF_DELTA_MIN_WB_Q15,
};
const LTP_GAIN_ICDF = [T.LTP_gain_iCDF_0, T.LTP_gain_iCDF_1, T.LTP_gain_iCDF_2];
const LTP_VQ_Q7 = [T.LTP_gain_vq_0, T.LTP_gain_vq_1, T.LTP_gain_vq_2];
const SHELL_TABLES = [T.shell_code_table0, T.shell_code_table1, T.shell_code_table2, T.shell_code_table3];

// Integer helpers: values stay far below 2^53, so doubles hold the C products exactly.
const rshiftRound = (a: number, s: number) => s === 1 ? (a >> 1) + (a & 1) : ((a >> (s - 1)) + 1) >> 1;
const rshiftRound64 = (a: number, s: number) => Math.floor((Math.floor(a / 2 ** (s - 1)) + 1) / 2);
const smulww = (a: number, b: number) => Math.floor(a * b / 65536);
const smlawb = (a: number, b: number, c: number) => a + Math.floor(b * ((c << 16) >> 16) / 65536);
const sat16 = (x: number) => x > 32767 ? 32767 : x < -32768 ? -32768 : x;

type Indices = {
    GainsIndices: number[]; LTPIndex: number[]; NLSFIndices: number[]; lagIndex: number; contourIndex: number;
    signalType: number; quantOffsetType: number; NLSFInterpCoef_Q2: number; PERIndex: number; LTP_scaleIndex: number; Seed: number;
};

type SilkState = ReturnType<typeof channelState>;

function channelState() {
    return {
        fs_kHz: 0, nb_subfr: 0, subfr_length: 0, frame_length: 0, ltp_mem_length: 0, LPC_order: 0,
        nFramesPerPacket: 0, nFramesDecoded: 0, CB: CB_WB, pitch_contour_iCDF: T.pitch_contour_iCDF, pitch_lag_low_bits_iCDF: T.uniform8_iCDF,
        first_frame_after_reset: 1, lagPrev: 100, LastGainIndex: 10, prevSignalType: 0, prev_gain_Q16: 65536,
        ec_prevSignalType: 0, ec_prevLagIndex: 0, VAD_flags: [0, 0, 0], LBRR_flag: 0, LBRR_flags: [0, 0, 0],
        prevNLSF_Q15: new Int16Array(MAX_LPC_ORDER),
        outBuf: new Float64Array(480),          // the last ltp_mem_length output samples (int16 scale), and room for 2 subframes
        sLPC: new Float64Array(MAX_LPC_ORDER),  // the LPC filter's last outputs (int16 scale, unclamped)
        indices: { GainsIndices: [0, 0, 0, 0], LTPIndex: [0, 0, 0, 0], NLSFIndices: new Array(MAX_LPC_ORDER + 1).fill(0), lagIndex: 0, contourIndex: 0,
            signalType: 0, quantOffsetType: 0, NLSFInterpCoef_Q2: 4, PERIndex: 0, LTP_scaleIndex: 0, Seed: 0 } as Indices,
    };
}

// The decoder: a state per channel (mid and side in stereo) and the stereo predictor's.
export type SilkDecoder = ReturnType<typeof silkDecoder>;
export function silkDecoder() {
    return {
        ch: [channelState(), channelState()], nChannels: 0, prevMidOnly: 0,
        predPrev: [0, 0], sMid: [0, 0], sSide: [0, 0],
        bufs: [new Float64Array(322), new Float64Array(322)],   // two samples of history, then a frame
    };
}

// silk_ResetDecoder, for a switch back from CELT.
export function silkReset(d: SilkDecoder) {
    Object.assign(d, silkDecoder());
}

// decoder_set_fs.c
function setFs(st: SilkState, fs_kHz: number) {
    st.subfr_length = 5 * fs_kHz;
    const frame_length = st.nb_subfr * st.subfr_length;
    if (st.fs_kHz !== fs_kHz || frame_length !== st.frame_length) {
        st.pitch_contour_iCDF = fs_kHz === 8
            ? st.nb_subfr === 4 ? T.pitch_contour_NB_iCDF : T.pitch_contour_10_ms_NB_iCDF
            : st.nb_subfr === 4 ? T.pitch_contour_iCDF : T.pitch_contour_10_ms_iCDF;
        if (st.fs_kHz !== fs_kHz) {
            st.ltp_mem_length = 20 * fs_kHz;
            st.LPC_order = fs_kHz === 16 ? 16 : 10;
            st.CB = fs_kHz === 16 ? CB_WB : CB_NB_MB;
            st.pitch_lag_low_bits_iCDF = fs_kHz === 16 ? T.uniform8_iCDF : fs_kHz === 12 ? T.uniform6_iCDF : T.uniform4_iCDF;
            st.first_frame_after_reset = 1;
            st.lagPrev = 100;
            st.LastGainIndex = 10;
            st.prevSignalType = TYPE_NO_VOICE_ACTIVITY;
            st.outBuf.fill(0);
            st.sLPC.fill(0);
        }
        st.fs_kHz = fs_kHz;
        st.frame_length = frame_length;
    }
}

// ---- side information (decode_indices.c) ---------------------------------------------------------
function decodeIndices(st: SilkState, FrameIndex: number, decode_LBRR: number, condCoding: number) {
    const ix = st.indices;
    const Ix = decode_LBRR || st.VAD_flags[FrameIndex] ? icdf(T.type_offset_VAD_iCDF, 8) + 2 : icdf(T.type_offset_no_VAD_iCDF, 8);
    ix.signalType = Ix >> 1;
    ix.quantOffsetType = Ix & 1;
    if (condCoding === CODE_CONDITIONALLY) ix.GainsIndices[0] = icdf(T.delta_gain_iCDF, 8);
    else {
        ix.GainsIndices[0] = icdf(T.gain_iCDF, 8, ix.signalType * 8) << 3;
        ix.GainsIndices[0] += icdf(T.uniform8_iCDF, 8);
    }
    for (let i = 1; i < st.nb_subfr; i++) ix.GainsIndices[i] = icdf(T.delta_gain_iCDF, 8);

    const CB = st.CB;
    ix.NLSFIndices[0] = icdf(CB.CB1_iCDF, 8, (ix.signalType >> 1) * CB.nVectors);
    const ec_ix = new Int16Array(MAX_LPC_ORDER), pred_Q8 = new Uint8Array(MAX_LPC_ORDER);
    nlsfUnpack(ec_ix, pred_Q8, CB, ix.NLSFIndices[0]);
    for (let i = 0; i < CB.order; i++) {
        let v = icdf(CB.ec_iCDF, 8, ec_ix[i]);
        if (v === 0) v -= icdf(T.NLSF_EXT_iCDF, 8);
        else if (v === 8) v += icdf(T.NLSF_EXT_iCDF, 8);
        ix.NLSFIndices[i + 1] = v - 4;
    }
    ix.NLSFInterpCoef_Q2 = st.nb_subfr === 4 ? icdf(T.NLSF_interpolation_factor_iCDF, 8) : 4;

    if (ix.signalType === TYPE_VOICED) {
        let absolute = 1;
        if (condCoding === CODE_CONDITIONALLY && st.ec_prevSignalType === TYPE_VOICED) {
            const delta = icdf(T.pitch_delta_iCDF, 8);
            if (delta > 0) { ix.lagIndex = st.ec_prevLagIndex + delta - 9; absolute = 0; }
        }
        if (absolute) {
            ix.lagIndex = icdf(T.pitch_lag_iCDF, 8) * (st.fs_kHz >> 1);
            ix.lagIndex += icdf(st.pitch_lag_low_bits_iCDF, 8);
        }
        st.ec_prevLagIndex = ix.lagIndex;
        ix.contourIndex = icdf(st.pitch_contour_iCDF, 8);
        ix.PERIndex = icdf(T.LTP_per_index_iCDF, 8);
        for (let k = 0; k < st.nb_subfr; k++) ix.LTPIndex[k] = icdf(LTP_GAIN_ICDF[ix.PERIndex], 8);
        ix.LTP_scaleIndex = condCoding === CODE_INDEPENDENTLY ? icdf(T.LTPscale_iCDF, 8) : 0;
    }
    st.ec_prevSignalType = ix.signalType;
    ix.Seed = icdf(T.uniform4_iCDF, 8);
}

// ---- excitation (decode_pulses.c, shell_coder.c, code_signs.c) -----------------------------------
function decodeSplit(out: Int16Array, i1: number, i2: number, p: number, table: Uint8Array) {
    if (p > 0) {
        out[i1] = icdf(table, 8, T.shell_code_table_offsets[p]);
        out[i2] = p - out[i1];
    } else { out[i1] = 0; out[i2] = 0; }
}
const p3 = new Int16Array(2), p2 = new Int16Array(4), p1 = new Int16Array(8), cdf2 = new Uint8Array(2);
function shellDecoder(out: Int16Array, o: number, pulses4: number) {
    const [t0, t1, t2, t3] = SHELL_TABLES;
    decodeSplit(p3, 0, 1, pulses4, t3);
    decodeSplit(p2, 0, 1, p3[0], t2);
    decodeSplit(p1, 0, 1, p2[0], t1);
    decodeSplit(out, o, o + 1, p1[0], t0);
    decodeSplit(out, o + 2, o + 3, p1[1], t0);
    decodeSplit(p1, 2, 3, p2[1], t1);
    decodeSplit(out, o + 4, o + 5, p1[2], t0);
    decodeSplit(out, o + 6, o + 7, p1[3], t0);
    decodeSplit(p2, 2, 3, p3[1], t2);
    decodeSplit(p1, 4, 5, p2[2], t1);
    decodeSplit(out, o + 8, o + 9, p1[4], t0);
    decodeSplit(out, o + 10, o + 11, p1[5], t0);
    decodeSplit(p1, 6, 7, p2[3], t1);
    decodeSplit(out, o + 12, o + 13, p1[6], t0);
    decodeSplit(out, o + 14, o + 15, p1[7], t0);
}

const sum_pulses = new Int32Array(20), nLshifts = new Int32Array(20);
function decodePulses(pulses: Int16Array, signalType: number, quantOffsetType: number, frame_length: number) {
    const RateLevelIndex = icdf(T.rate_levels_iCDF, 8, (signalType >> 1) * 9);
    let iter = frame_length >> 4;
    if (iter * SHELL < frame_length) iter++;
    sum_pulses.fill(0); nLshifts.fill(0);
    for (let i = 0; i < iter; i++) {
        sum_pulses[i] = icdf(T.pulses_per_block_iCDF, 8, RateLevelIndex * 18);
        while (sum_pulses[i] === MAX_PULSES + 1) {
            nLshifts[i]++;
            sum_pulses[i] = icdf(T.pulses_per_block_iCDF, 8, 9 * 18 + (nLshifts[i] === 10 ? 1 : 0));
            if (nLshifts[i] > 30) throw new Error("bad pulses");
        }
    }
    for (let i = 0; i < iter; i++) {
        if (sum_pulses[i] > 0) shellDecoder(pulses, i * SHELL, sum_pulses[i]);
        else pulses.fill(0, i * SHELL, i * SHELL + SHELL);
    }
    for (let i = 0; i < iter; i++) {
        const nLS = nLshifts[i];
        if (nLS > 0) {
            for (let k = 0; k < SHELL; k++) {
                let abs_q = pulses[i * SHELL + k];
                for (let j = 0; j < nLS; j++) abs_q = abs_q * 2 + icdf(T.lsb_iCDF, 8);
                pulses[i * SHELL + k] = abs_q;
            }
            sum_pulses[i] |= nLS << 5;
        }
    }
    // signs
    const sign = 7 * (quantOffsetType + 2 * signalType);
    const blocks = (frame_length + SHELL / 2) >> 4;
    for (let i = 0; i < blocks; i++) {
        const p = sum_pulses[i];
        if (p > 0) {
            cdf2[0] = T.sign_iCDF[sign + Math.min(p & 0x1f, 6)];
            for (let j = i * SHELL; j < i * SHELL + SHELL; j++) if (pulses[j] > 0) pulses[j] *= 2 * icdf(cdf2, 8) - 1;
        }
    }
}

// ---- parameters (decode_parameters.c and what it calls) -------------------------------------------
function log2lin(inLog_Q7: number) {
    if (inLog_Q7 < 0) return 0;
    if (inLog_Q7 >= 3967) return 0x7fffffff;
    let out = 2 ** (inLog_Q7 >> 7);
    const frac = inLog_Q7 & 0x7f, poly = smlawb(frac, frac * (128 - frac), -174);
    if (inLog_Q7 < 2048) out = out + ((out * poly) >> 7);
    else out = out + (out >> 7) * poly;
    return out;
}

const INV_SCALE_Q16 = Math.floor(65536 * Math.floor((88 - 2) * 128 / 6) / 63), GAIN_OFFSET = Math.floor(2 * 128 / 6) + 16 * 128;
function gainsDequant(gain_Q16: Int32Array, ind: number[], st: SilkState, conditional: boolean) {
    for (let k = 0; k < st.nb_subfr; k++) {
        if (k === 0 && !conditional) st.LastGainIndex = Math.max(ind[k], st.LastGainIndex - 16);
        else {
            const ind_tmp = ind[k] - 4, threshold = 2 * 36 - 64 + st.LastGainIndex;
            st.LastGainIndex += ind_tmp > threshold ? 2 * ind_tmp - threshold : ind_tmp;
        }
        st.LastGainIndex = Math.min(63, Math.max(0, st.LastGainIndex));
        gain_Q16[k] = log2lin(Math.min(Math.floor(INV_SCALE_Q16 * st.LastGainIndex / 65536) + GAIN_OFFSET, 3967));
    }
}

function nlsfUnpack(ec_ix: Int16Array, pred_Q8: Uint8Array, CB: NLSFCodebook, CB1_index: number) {
    const sel = CB1_index * CB.order / 2;
    for (let i = 0; i < CB.order; i += 2) {
        const entry = CB.ec_sel[sel + i / 2];
        ec_ix[i] = ((entry >> 1) & 7) * 9;
        pred_Q8[i] = CB.pred_Q8[i + (entry & 1) * (CB.order - 1)];
        ec_ix[i + 1] = ((entry >> 5) & 7) * 9;
        pred_Q8[i + 1] = CB.pred_Q8[i + ((entry >> 4) & 1) * (CB.order - 1) + 1];
    }
}

function nlsfStabilize(NLSF: Int16Array, dMin: Int16Array, L: number) {
    let loops = 0;
    for (; loops < 20; loops++) {
        let min_diff = NLSF[0] - dMin[0], I = 0;
        for (let i = 1; i <= L - 1; i++) {
            const diff = NLSF[i] - (NLSF[i - 1] + dMin[i]);
            if (diff < min_diff) { min_diff = diff; I = i; }
        }
        const last = 32768 - (NLSF[L - 1] + dMin[L]);
        if (last < min_diff) { min_diff = last; I = L; }
        if (min_diff >= 0) return;
        if (I === 0) NLSF[0] = dMin[0];
        else if (I === L) NLSF[L - 1] = 32768 - dMin[L];
        else {
            let min_center = 0;
            for (let k = 0; k < I; k++) min_center += dMin[k];
            min_center += dMin[I] >> 1;
            let max_center = 32768;
            for (let k = L; k > I; k--) max_center -= dMin[k];
            max_center -= dMin[I] >> 1;
            const center = Math.min(max_center, Math.max(min_center, rshiftRound(NLSF[I - 1] + NLSF[I], 1)));
            NLSF[I - 1] = center - (dMin[I] >> 1);
            NLSF[I] = NLSF[I - 1] + dMin[I];
        }
    }
    const sorted = Array.from(NLSF.subarray(0, L)).sort((a, b) => a - b);
    for (let i = 0; i < L; i++) NLSF[i] = sorted[i];
    NLSF[0] = Math.max(NLSF[0], dMin[0]);
    for (let i = 1; i < L; i++) NLSF[i] = Math.max(NLSF[i], Math.min(32767, NLSF[i - 1] + dMin[i]));
    NLSF[L - 1] = Math.min(NLSF[L - 1], 32768 - dMin[L]);
    for (let i = L - 2; i >= 0; i--) NLSF[i] = Math.min(NLSF[i], NLSF[i + 1] - dMin[i + 1]);
}

function nlsfDecode(NLSF: Int16Array, idx: number[], CB: NLSFCodebook) {
    const ec_ix = new Int16Array(MAX_LPC_ORDER), pred_Q8 = new Uint8Array(MAX_LPC_ORDER), res_Q10 = new Int32Array(MAX_LPC_ORDER);
    nlsfUnpack(ec_ix, pred_Q8, CB, idx[0]);
    let out_Q10 = 0;
    for (let i = CB.order - 1; i >= 0; i--) {
        const pred_Q10 = (out_Q10 * pred_Q8[i]) >> 8;
        out_Q10 = idx[i + 1] * 1024;
        if (out_Q10 > 0) out_Q10 -= 102;
        else if (out_Q10 < 0) out_Q10 += 102;
        out_Q10 = smlawb(pred_Q10, out_Q10, CB.quantStepSize_Q16);
        res_Q10[i] = out_Q10;
    }
    const base = idx[0] * CB.order;
    for (let i = 0; i < CB.order; i++) {
        const tmp = Math.trunc(res_Q10[i] * 16384 / CB.CB1_Wght_Q9[base + i]) + CB.CB1_NLSF_Q8[base + i] * 128;
        NLSF[i] = Math.min(32767, Math.max(0, tmp));
    }
    nlsfStabilize(NLSF, CB.deltaMin_Q15, CB.order);
}

// LPC_inv_pred_gain.c, in floating point: whether the filter is stable enough (a nonzero result).
function lpcStable(a_Q12: Int16Array, order: number) {
    let dc = 0;
    const A = new Float64Array(order);
    for (let k = 0; k < order; k++) { dc += a_Q12[k]; A[k] = a_Q12[k] / 4096; }
    if (dc >= 4096) return false;
    let invGain = 1;
    for (let k = order - 1; k >= 0; k--) {
        if (A[k] > 0.99975 || A[k] < -0.99975) return false;
        const rc = -A[k], mult1 = 1 - rc * rc;
        invGain *= mult1;
        if (invGain < 1e-4) return false;
        for (let n = 0; n < (k + 1) >> 1; n++) {
            const t1 = A[n], t2 = A[k - n - 1];
            A[n] = (t1 - t2 * rc) / mult1;
            A[k - n - 1] = (t2 - t1 * rc) / mult1;
        }
    }
    return true;
}

function bwexpander32(ar: Float64Array, d: number, chirp_Q16: number) {
    const minus1 = chirp_Q16 - 65536;
    for (let i = 0; i < d - 1; i++) {
        ar[i] = smulww(chirp_Q16, ar[i]);
        chirp_Q16 += rshiftRound(chirp_Q16 * minus1, 16);
    }
    ar[d - 1] = smulww(chirp_Q16, ar[d - 1]);
}

const ORDERING16 = [0, 15, 8, 7, 4, 11, 12, 3, 2, 13, 10, 5, 6, 9, 14, 1], ORDERING10 = [0, 9, 6, 3, 4, 5, 8, 1, 2, 7];
function findPoly(out: Float64Array, c: Float64Array, o: number, dd: number) {
    out[0] = 65536;
    out[1] = -c[o];
    for (let k = 1; k < dd; k++) {
        const ftmp = c[o + 2 * k];
        out[k + 1] = 2 * out[k - 1] - rshiftRound64(ftmp * out[k], 16);
        for (let n = k; n > 1; n--) out[n] += out[n - 2] - rshiftRound64(ftmp * out[n - 1], 16);
        out[1] -= ftmp;
    }
}
function nlsf2a(a_Q12: Int16Array, NLSF: Int16Array, d: number) {
    const ordering = d === 16 ? ORDERING16 : ORDERING10, cos = new Float64Array(d);
    for (let k = 0; k < d; k++) {
        const f_int = NLSF[k] >> 8, f_frac = NLSF[k] - (f_int << 8);
        const cv = T.LSFCosTab_FIX_Q12[f_int], delta = T.LSFCosTab_FIX_Q12[f_int + 1] - cv;
        cos[ordering[k]] = rshiftRound(cv * 256 + delta * f_frac, 4);
    }
    const dd = d >> 1, P = new Float64Array(dd + 1), Q = new Float64Array(dd + 1), a32 = new Float64Array(d);
    findPoly(P, cos, 0, dd);
    findPoly(Q, cos, 1, dd);
    for (let k = 0; k < dd; k++) {
        const Ptmp = P[k + 1] + P[k], Qtmp = Q[k + 1] - Q[k];
        a32[k] = -Qtmp - Ptmp;
        a32[d - k - 1] = Qtmp - Ptmp;
    }
    // LPC_fit: QA+1 = 17 to Q12
    let i = 0;
    for (; i < 10; i++) {
        let maxabs = 0, idx = 0;
        for (let k = 0; k < d; k++) { const v = Math.abs(a32[k]); if (v > maxabs) { maxabs = v; idx = k; } }
        maxabs = rshiftRound64(maxabs, 5);
        if (maxabs > 32767) {
            maxabs = Math.min(maxabs, 163838);
            const chirp = 65470 - Math.trunc((maxabs - 32767) * 16384 / ((maxabs * (idx + 1)) >> 2));
            bwexpander32(a32, d, chirp);
        } else break;
    }
    for (let k = 0; k < d; k++) {
        a_Q12[k] = i === 10 ? sat16(rshiftRound64(a32[k], 5)) : rshiftRound64(a32[k], 5);
        if (i === 10) a32[k] = a_Q12[k] * 32;
    }
    for (let j = 0; !lpcStable(a_Q12, d) && j < 16; j++) {
        bwexpander32(a32, d, 65536 - (2 << j));
        for (let k = 0; k < d; k++) a_Q12[k] = rshiftRound64(a32[k], 5);
    }
}

type Ctrl = { pitchL: Int32Array; Gains_Q16: Int32Array; PredCoef_Q12: [Int16Array, Int16Array]; LTPCoef_Q14: Int16Array; LTP_scale_Q14: number; };

function decodeParameters(st: SilkState, ctrl: Ctrl, condCoding: number) {
    const ix = st.indices;
    gainsDequant(ctrl.Gains_Q16, ix.GainsIndices, st, condCoding === CODE_CONDITIONALLY);
    const NLSF = new Int16Array(MAX_LPC_ORDER), NLSF0 = new Int16Array(MAX_LPC_ORDER);
    nlsfDecode(NLSF, ix.NLSFIndices, st.CB);
    nlsf2a(ctrl.PredCoef_Q12[1], NLSF, st.LPC_order);
    if (st.first_frame_after_reset === 1) ix.NLSFInterpCoef_Q2 = 4;
    if (ix.NLSFInterpCoef_Q2 < 4) {
        for (let i = 0; i < st.LPC_order; i++)
            NLSF0[i] = st.prevNLSF_Q15[i] + ((ix.NLSFInterpCoef_Q2 * (NLSF[i] - st.prevNLSF_Q15[i])) >> 2);
        nlsf2a(ctrl.PredCoef_Q12[0], NLSF0, st.LPC_order);
    } else ctrl.PredCoef_Q12[0].set(ctrl.PredCoef_Q12[1]);
    st.prevNLSF_Q15.set(NLSF.subarray(0, st.LPC_order));

    if (ix.signalType === TYPE_VOICED) {
        // decode_pitch.c
        const fs = st.fs_kHz, four = st.nb_subfr === 4;
        const [cb, size] = fs === 8
            ? four ? [T.CB_lags_stage2, 11] : [T.CB_lags_stage2_10_ms, 3]
            : four ? [T.CB_lags_stage3, 34] : [T.CB_lags_stage3_10_ms, 12];
        const min_lag = 2 * fs, max_lag = 18 * fs, lag = min_lag + ix.lagIndex;
        for (let k = 0; k < st.nb_subfr; k++)
            ctrl.pitchL[k] = Math.min(max_lag, Math.max(min_lag, lag + (cb as Int8Array)[k * (size as number) + ix.contourIndex]));
        const vq = LTP_VQ_Q7[ix.PERIndex];
        for (let k = 0; k < st.nb_subfr; k++)
            for (let i = 0; i < LTP_ORDER; i++) ctrl.LTPCoef_Q14[k * LTP_ORDER + i] = vq[ix.LTPIndex[k] * LTP_ORDER + i] << 7;
        ctrl.LTP_scale_Q14 = T.LTPScales_table_Q14[ix.LTP_scaleIndex];
    } else {
        ctrl.pitchL.fill(0);
        ctrl.LTPCoef_Q14.fill(0);
        ix.PERIndex = 0;
        ctrl.LTP_scale_Q14 = 0;
    }
}

// ---- synthesis (decode_core.c), in floating point on the output's int16 scale ---------------------
// (the filters are unrolled: QuickJS runs straight-line code on local variables several times
// faster than loops over arrays)
// The LPC synthesis filter, order 16: y = res + sum a[j] y[-1-j]; `mem` holds the last 16 outputs (newest last).
function synth16(A: Float64Array, res: Float64Array, r0: number, len: number, mem: Float64Array, xq: Float64Array, o: number) {
    const a0 = A[0], a1 = A[1], a2 = A[2], a3 = A[3], a4 = A[4], a5 = A[5], a6 = A[6], a7 = A[7], a8 = A[8], a9 = A[9], a10 = A[10], a11 = A[11], a12 = A[12], a13 = A[13], a14 = A[14], a15 = A[15];
    let s0 = mem[15], s1 = mem[14], s2 = mem[13], s3 = mem[12], s4 = mem[11], s5 = mem[10], s6 = mem[9], s7 = mem[8], s8 = mem[7], s9 = mem[6], s10 = mem[5], s11 = mem[4], s12 = mem[3], s13 = mem[2], s14 = mem[1], s15 = mem[0];
    for (let i = 0; i < len; i++) {
        const y = res[r0 + i] + a0 * s0 + a1 * s1 + a2 * s2 + a3 * s3 + a4 * s4 + a5 * s5 + a6 * s6 + a7 * s7 + a8 * s8 + a9 * s9 + a10 * s10 + a11 * s11 + a12 * s12 + a13 * s13 + a14 * s14 + a15 * s15;
        s15 = s14; s14 = s13; s13 = s12; s12 = s11; s11 = s10; s10 = s9; s9 = s8; s8 = s7; s7 = s6; s6 = s5; s5 = s4; s4 = s3; s3 = s2; s2 = s1; s1 = s0; s0 = y;
        xq[o + i] = y > 32767 ? 32767 : y < -32768 ? -32768 : y;
    }
    mem[15] = s0; mem[14] = s1; mem[13] = s2; mem[12] = s3; mem[11] = s4; mem[10] = s5; mem[9] = s6; mem[8] = s7; mem[7] = s8; mem[6] = s9; mem[5] = s10; mem[4] = s11; mem[3] = s12; mem[2] = s13; mem[1] = s14; mem[0] = s15;
}

// The LPC synthesis filter, order 10: y = res + sum a[j] y[-1-j]; `mem` holds the last 16 outputs (newest last).
function synth10(A: Float64Array, res: Float64Array, r0: number, len: number, mem: Float64Array, xq: Float64Array, o: number) {
    const a0 = A[0], a1 = A[1], a2 = A[2], a3 = A[3], a4 = A[4], a5 = A[5], a6 = A[6], a7 = A[7], a8 = A[8], a9 = A[9];
    let s0 = mem[15], s1 = mem[14], s2 = mem[13], s3 = mem[12], s4 = mem[11], s5 = mem[10], s6 = mem[9], s7 = mem[8], s8 = mem[7], s9 = mem[6];
    for (let i = 0; i < len; i++) {
        const y = res[r0 + i] + a0 * s0 + a1 * s1 + a2 * s2 + a3 * s3 + a4 * s4 + a5 * s5 + a6 * s6 + a7 * s7 + a8 * s8 + a9 * s9;
        s9 = s8; s8 = s7; s7 = s6; s6 = s5; s5 = s4; s4 = s3; s3 = s2; s2 = s1; s1 = s0; s0 = y;
        xq[o + i] = y > 32767 ? 32767 : y < -32768 ? -32768 : y;
    }
    mem[15] = s0; mem[14] = s1; mem[13] = s2; mem[12] = s3; mem[11] = s4; mem[10] = s5; mem[9] = s6; mem[8] = s7; mem[7] = s8; mem[6] = s9;
}

// LPC analysis (silk_LPC_analysis_filter), order 16: out[i] = x[i] - sum a[j] x[i-1-j], for i from 16 to len.
function analysis16(A: Float64Array, x: Float64Array, xo: number, out: Float64Array, oo: number, len: number) {
    const a0 = A[0], a1 = A[1], a2 = A[2], a3 = A[3], a4 = A[4], a5 = A[5], a6 = A[6], a7 = A[7], a8 = A[8], a9 = A[9], a10 = A[10], a11 = A[11], a12 = A[12], a13 = A[13], a14 = A[14], a15 = A[15];
    let s0 = x[xo + 15], s1 = x[xo + 14], s2 = x[xo + 13], s3 = x[xo + 12], s4 = x[xo + 11], s5 = x[xo + 10], s6 = x[xo + 9], s7 = x[xo + 8], s8 = x[xo + 7], s9 = x[xo + 6], s10 = x[xo + 5], s11 = x[xo + 4], s12 = x[xo + 3], s13 = x[xo + 2], s14 = x[xo + 1], s15 = x[xo + 0];
    for (let i = 16; i < len; i++) {
        const v = x[xo + i];
        out[oo + i] = v - a0 * s0 - a1 * s1 - a2 * s2 - a3 * s3 - a4 * s4 - a5 * s5 - a6 * s6 - a7 * s7 - a8 * s8 - a9 * s9 - a10 * s10 - a11 * s11 - a12 * s12 - a13 * s13 - a14 * s14 - a15 * s15;
        s15 = s14; s14 = s13; s13 = s12; s12 = s11; s11 = s10; s10 = s9; s9 = s8; s8 = s7; s7 = s6; s6 = s5; s5 = s4; s4 = s3; s3 = s2; s2 = s1; s1 = s0; s0 = v;
    }
}

// LPC analysis (silk_LPC_analysis_filter), order 10: out[i] = x[i] - sum a[j] x[i-1-j], for i from 10 to len.
function analysis10(A: Float64Array, x: Float64Array, xo: number, out: Float64Array, oo: number, len: number) {
    const a0 = A[0], a1 = A[1], a2 = A[2], a3 = A[3], a4 = A[4], a5 = A[5], a6 = A[6], a7 = A[7], a8 = A[8], a9 = A[9];
    let s0 = x[xo + 9], s1 = x[xo + 8], s2 = x[xo + 7], s3 = x[xo + 6], s4 = x[xo + 5], s5 = x[xo + 4], s6 = x[xo + 3], s7 = x[xo + 2], s8 = x[xo + 1], s9 = x[xo + 0];
    for (let i = 10; i < len; i++) {
        const v = x[xo + i];
        out[oo + i] = v - a0 * s0 - a1 * s1 - a2 * s2 - a3 * s3 - a4 * s4 - a5 * s5 - a6 * s6 - a7 * s7 - a8 * s8 - a9 * s9;
        s9 = s8; s8 = s7; s7 = s6; s6 = s5; s5 = s4; s4 = s3; s3 = s2; s2 = s1; s1 = s0; s0 = v;
    }
}

const exc = new Float64Array(320), res = new Float64Array(640), sLTP = new Float64Array(320);
const A = new Float64Array(MAX_LPC_ORDER), B = new Float64Array(LTP_ORDER);

function decodeCore(st: SilkState, ctrl: Ctrl, xq: Float64Array, pulses: Int16Array) {
    const ix = st.indices, L = st.frame_length, sub = st.subfr_length, order = st.LPC_order, mem = st.ltp_mem_length;
    const offset_Q10 = T.Quantization_Offsets_Q10[(ix.signalType >> 1) * 2 + ix.quantOffsetType];
    const interp = ix.NLSFInterpCoef_Q2 < 4;
    const synth = order === 16 ? synth16 : synth10, analysis = order === 16 ? analysis16 : analysis10;
    // Excitation, in units of the quantiser step (the gain).
    let seed = ix.Seed;
    for (let i = 0; i < L; i++) {
        seed = (Math.imul(seed, 196314165) + 907633515) | 0;
        let e = pulses[i] * 16384;
        if (e > 0) e -= 80 << 4;
        else if (e < 0) e += 80 << 4;
        e += offset_Q10 << 4;
        if (seed < 0) e = -e;
        exc[i] = e / 16384;
        seed = (seed + pulses[i]) | 0;
    }
    // res: the LPC filter's input (the LTP residual) on the output scale, after mem samples of LTP history.
    let bufIdx = mem;
    for (let k = 0; k < st.nb_subfr; k++) {
        const a_Q12 = ctrl.PredCoef_Q12[k >> 1];
        for (let j = 0; j < order; j++) A[j] = a_Q12[j] / 4096;
        for (let j = 0; j < LTP_ORDER; j++) B[j] = ctrl.LTPCoef_Q14[k * LTP_ORDER + j] / 16384;
        const gain = ctrl.Gains_Q16[k] / 65536;
        st.prev_gain_Q16 = ctrl.Gains_Q16[k];
        const o = k * sub;
        if (ix.signalType === TYPE_VOICED) {
            const lag = ctrl.pitchL[k];
            if (k === 0 || (k === 2 && interp)) {
                // Re-whitening: the past output through the current A, as the LTP history.
                const start = mem - lag - order - 2;   // LTP_ORDER / 2, in C's integer division
                if (start < 0) throw new Error("bad lag");
                if (k === 2) st.outBuf.set(xq.subarray(0, 2 * sub), mem);
                analysis(A, st.outBuf, start + k * sub, sLTP, start, mem - start);
                const scale = k === 0 ? ctrl.LTP_scale_Q14 / 16384 : 1;
                for (let i = 0; i < lag + 2; i++) res[bufIdx - i - 1] = sLTP[mem - i - 1] * scale;
            }
            const b0 = B[0], b1 = B[1], b2 = B[2], b3 = B[3], b4 = B[4];
            for (let i = 0; i < sub; i++) {
                const p = bufIdx - lag + 2;
                res[bufIdx++] = gain * exc[o + i] + b0 * res[p] + b1 * res[p - 1] + b2 * res[p - 2] + b3 * res[p - 3] + b4 * res[p - 4];
            }
        } else {
            for (let i = 0; i < sub; i++) res[bufIdx++] = gain * exc[o + i];
        }
        synth(A, res, bufIdx - sub, sub, st.sLPC, xq, o);
    }
}

// ---- stereo (stereo_decode_pred.c, stereo_MS_to_LR.c) --------------------------------------------
function stereoDecodePred(pred_Q13: number[]) {
    const n = icdf(T.stereo_pred_joint_iCDF, 8);
    const ix = [[0, 0, Math.trunc(n / 5)], [0, 0, 0]];
    ix[1][2] = n - 5 * ix[0][2];
    for (let k = 0; k < 2; k++) {
        ix[k][0] = icdf(T.uniform3_iCDF, 8);
        ix[k][1] = icdf(T.uniform5_iCDF, 8);
    }
    for (let k = 0; k < 2; k++) {
        ix[k][0] += 3 * ix[k][2];
        const low = T.stereo_pred_quant_Q13[ix[k][0]];
        const step = Math.floor((T.stereo_pred_quant_Q13[ix[k][0] + 1] - low) * 6554 / 65536);
        pred_Q13[k] = low + step * (2 * ix[k][1] + 1);
    }
    pred_Q13[0] -= pred_Q13[1];
}

// Mid (x1) and side (x2), each with two samples of history first, to left in x1 (from index 1).
function msToL(d: SilkDecoder, x1: Float64Array, x2: Float64Array, pred_Q13: number[], fs_kHz: number, L: number) {
    x1[0] = d.sMid[0]; x1[1] = d.sMid[1]; x2[0] = d.sSide[0]; x2[1] = d.sSide[1];
    d.sMid[0] = x1[L]; d.sMid[1] = x1[L + 1]; d.sSide[0] = x2[L]; d.sSide[1] = x2[L + 1];
    let pred0 = d.predPrev[0], pred1 = d.predPrev[1];
    const interp = 8 * fs_kHz, denom = Math.trunc(65536 / interp);
    const delta0 = rshiftRound((pred_Q13[0] - pred0) * denom, 16), delta1 = rshiftRound((pred_Q13[1] - pred1) * denom, 16);
    for (let n = 0; n < L; n++) {
        if (n < interp) { pred0 += delta0; pred1 += delta1; }
        else if (n === interp) { pred0 = pred_Q13[0]; pred1 = pred_Q13[1]; }
        const lpMid = (x1[n] + 2 * x1[n + 1] + x1[n + 2]) / 4;
        x2[n + 1] = sat16(x2[n + 1] + lpMid * pred0 / 8192 + x1[n + 1] * pred1 / 8192);
    }
    d.predPrev[0] = pred_Q13[0]; d.predPrev[1] = pred_Q13[1];
    for (let n = 1; n <= L; n++) x1[n] = sat16(x1[n] + x2[n]);
}

// ---- one SILK frame (decode_frame.c, dec_API.c) ---------------------------------------------------
const ctrl: Ctrl = {
    pitchL: new Int32Array(4), Gains_Q16: new Int32Array(4), PredCoef_Q12: [new Int16Array(MAX_LPC_ORDER), new Int16Array(MAX_LPC_ORDER)],
    LTPCoef_Q14: new Int16Array(4 * LTP_ORDER), LTP_scale_Q14: 0,
};
const pulses = new Int16Array(320 + SHELL);
const pred_Q13 = [0, 0];

function decodeFrame(st: SilkState, condCoding: number, xq: Float64Array) {
    decodeIndices(st, st.nFramesDecoded, 0, condCoding);
    decodePulses(pulses, st.indices.signalType, st.indices.quantOffsetType, st.frame_length);
    decodeParameters(st, ctrl, condCoding);
    decodeCore(st, ctrl, xq, pulses);
    const L = st.frame_length, mv = st.ltp_mem_length - L;
    st.outBuf.copyWithin(0, L, L + mv);
    st.outBuf.set(xq.subarray(0, L), mv);
    st.prevSignalType = st.indices.signalType;
    st.first_frame_after_reset = 0;
    st.lagPrev = ctrl.pitchL[st.nb_subfr - 1];
}

// Decodes the next SILK frame of an Opus frame and returns the left (or only) channel: frame_length
// samples at fs_kHz, on the int16 scale, from index 1 of the returned array. `newPacket` on the
// first SILK frame of each Opus frame; `payload_ms` 10, 20, 40 or 60; `C` the frame's channels.
export function silkDecodeFrame(d: SilkDecoder, fs_kHz: number, payload_ms: number, newPacket: boolean, C: number) {
    const [ch0, ch1] = d.ch;
    if (newPacket) for (let n = 0; n < C; n++) d.ch[n].nFramesDecoded = 0;
    if (C > d.nChannels && d.nChannels) Object.assign(ch1, channelState());
    const sides = d.ch;
    if (ch0.nFramesDecoded === 0) {
        for (let n = 0; n < C; n++) {
            sides[n].nFramesPerPacket = payload_ms <= 20 ? 1 : payload_ms / 20;
            sides[n].nb_subfr = payload_ms === 10 ? 2 : 4;
            setFs(sides[n], fs_kHz);
        }
    }
    if (C === 2 && d.nChannels === 1) { d.predPrev = [0, 0]; d.sSide = [0, 0]; }
    d.nChannels = C;
    if (ch0.nFramesDecoded === 0) {
        for (let n = 0; n < C; n++) {
            const st = sides[n];
            for (let i = 0; i < st.nFramesPerPacket; i++) st.VAD_flags[i] = bitLogp(1);
            st.LBRR_flag = bitLogp(1);
        }
        for (let n = 0; n < C; n++) {
            const st = sides[n];
            st.LBRR_flags.fill(0);
            if (!st.LBRR_flag) continue;
            if (st.nFramesPerPacket === 1) st.LBRR_flags[0] = 1;
            else {
                const sym = icdf(st.nFramesPerPacket === 2 ? T.LBRR_flags_2_iCDF : T.LBRR_flags_3_iCDF, 8) + 1;
                for (let i = 0; i < st.nFramesPerPacket; i++) st.LBRR_flags[i] = (sym >> i) & 1;
            }
        }
        // Redundant (LBRR) copies of earlier frames come first: read past them.
        for (let i = 0; i < ch0.nFramesPerPacket; i++) {
            for (let n = 0; n < C; n++) {
                const st = sides[n];
                if (!st.LBRR_flags[i]) continue;
                if (C === 2 && n === 0) {
                    stereoDecodePred(pred_Q13);
                    if (!ch1.LBRR_flags[i]) icdf(T.stereo_only_code_mid_iCDF, 8);
                }
                decodeIndices(st, i, 1, i > 0 && st.LBRR_flags[i - 1] ? CODE_CONDITIONALLY : CODE_INDEPENDENTLY);
                decodePulses(pulses, st.indices.signalType, st.indices.quantOffsetType, st.frame_length);
            }
        }
    }
    let midOnly = 0;
    if (C === 2) {
        stereoDecodePred(pred_Q13);
        if (!ch1.VAD_flags[ch0.nFramesDecoded]) midOnly = icdf(T.stereo_only_code_mid_iCDF, 8);
        if (!midOnly && d.prevMidOnly) {
            ch1.outBuf.fill(0);
            ch1.sLPC.fill(0);
            ch1.lagPrev = 100;
            ch1.LastGainIndex = 10;
            ch1.prevSignalType = TYPE_NO_VOICE_ACTIVITY;
            ch1.first_frame_after_reset = 1;
        }
    }
    const L = ch0.frame_length;
    for (let n = 0; n < C; n++) {
        const st = sides[n], out = d.bufs[n].subarray(2);
        if (n === 0 || !midOnly) {
            const FrameIndex = ch0.nFramesDecoded - n;
            const condCoding = FrameIndex <= 0 ? CODE_INDEPENDENTLY
                : n > 0 && d.prevMidOnly ? CODE_INDEPENDENTLY_NO_LTP_SCALING : CODE_CONDITIONALLY;
            decodeFrame(st, condCoding, out);
        } else out.fill(0, 0, L);
        st.nFramesDecoded++;
    }
    const [x1, x2] = d.bufs;
    if (C === 2) msToL(d, x1, x2, pred_Q13, fs_kHz, L);
    else { x1[0] = d.sMid[0]; x1[1] = d.sMid[1]; d.sMid[0] = x1[L]; d.sMid[1] = x1[L + 1]; }
    d.prevMidOnly = midOnly;
    return x1;
}
