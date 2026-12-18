# Generates runtime/plugins/voiceMessages/silkTables.ts from a libopus checkout's silk/*.c tables.
# Usage: python3 runtime/tools/gen_silk_tables.py <libopus>/silk runtime/plugins/voiceMessages/silkTables.ts
import re, sys
D = sys.argv[1]
want = {
 "tables_other.c": ["silk_LBRR_flags_2_iCDF", "silk_LBRR_flags_3_iCDF", "silk_lsb_iCDF", "silk_LTPscale_iCDF", "silk_type_offset_VAD_iCDF",
                    "silk_type_offset_no_VAD_iCDF", "silk_NLSF_interpolation_factor_iCDF", "silk_Quantization_Offsets_Q10", "silk_LTPScales_table_Q14",
                    "silk_uniform4_iCDF", "silk_uniform6_iCDF", "silk_uniform8_iCDF", "silk_NLSF_EXT_iCDF",
                    "silk_stereo_pred_quant_Q13", "silk_stereo_pred_joint_iCDF", "silk_stereo_only_code_mid_iCDF", "silk_uniform3_iCDF", "silk_uniform5_iCDF"],
 "tables_gain.c": ["silk_gain_iCDF", "silk_delta_gain_iCDF"],
 "tables_pulses_per_block.c": ["silk_pulses_per_block_iCDF", "silk_rate_levels_iCDF", "silk_shell_code_table0", "silk_shell_code_table1",
                               "silk_shell_code_table2", "silk_shell_code_table3", "silk_shell_code_table_offsets", "silk_sign_iCDF"],
 "tables_LTP.c": ["silk_LTP_per_index_iCDF", "silk_LTP_gain_iCDF_0", "silk_LTP_gain_iCDF_1", "silk_LTP_gain_iCDF_2",
                  "silk_LTP_gain_vq_0", "silk_LTP_gain_vq_1", "silk_LTP_gain_vq_2"],
 "tables_pitch_lag.c": ["silk_pitch_lag_iCDF", "silk_pitch_delta_iCDF", "silk_pitch_contour_iCDF", "silk_pitch_contour_NB_iCDF",
                        "silk_pitch_contour_10_ms_iCDF", "silk_pitch_contour_10_ms_NB_iCDF"],
 "pitch_est_tables.c": ["silk_CB_lags_stage2_10_ms", "silk_CB_lags_stage3_10_ms", "silk_CB_lags_stage2", "silk_CB_lags_stage3"],
 "table_LSF_cos.c": ["silk_LSFCosTab_FIX_Q12"],
 "tables_NLSF_CB_NB_MB.c": ["silk_NLSF_CB1_NB_MB_Q8", "silk_NLSF_CB1_Wght_Q9", "silk_NLSF_CB1_iCDF_NB_MB", "silk_NLSF_CB2_SELECT_NB_MB",
                            "silk_NLSF_CB2_iCDF_NB_MB", "silk_NLSF_PRED_NB_MB_Q8", "silk_NLSF_DELTA_MIN_NB_MB_Q15"],
 "tables_NLSF_CB_WB.c": ["silk_NLSF_CB1_WB_Q8", "silk_NLSF_CB1_WB_Wght_Q9", "silk_NLSF_CB1_iCDF_WB", "silk_NLSF_CB2_SELECT_WB",
                         "silk_NLSF_CB2_iCDF_WB", "silk_NLSF_PRED_WB_Q8", "silk_NLSF_DELTA_MIN_WB_Q15"],
}
defs = dict(re.findall(r"#define\s+(\w+)\s+(-?\d+)\b", open(f"{D}/define.h").read()))
out = ["// Generated from libopus silk/*.c (Xiph.Org, Skype and others; BSD-3-Clause) by runtime/tools/gen_silk_tables.py.",
       "// Multi-dimensional C tables are flattened (row-major).", ""]
for f, names in want.items():
    src = open(f"{D}/{f}").read()
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    for n in names:
        m = re.search(r"(?:static )?const (\w+)\s+" + n + r"\s*((?:\[[^\]]*\]\s*)+)=\s*\{(.*?)\};", src, re.S)
        assert m, n
        typ, body = m.group(1), m.group(3)
        body = re.sub(r"[A-Za-z_]\w*", lambda k: defs.get(k.group(0), k.group(0)), body)
        assert not re.search(r"[A-Za-z_]", body), (n, body)
        nums = [int(x) for x in re.findall(r"-?\d+", body)]
        arr = {"opus_uint8": "Uint8Array", "opus_int8": "Int8Array", "opus_int16": "Int16Array"}[typ]
        out.append(f"export const {n[5:]} = {arr}.of({', '.join(map(str, nums))});")
open(sys.argv[2], "w").write("\n".join(out) + "\n")
print(len(out) - 3, "tables")
