//! LoadingQuotes: the connecting screen's tips (runtime/core/loading_quotes.cpp). cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - loading_tip_text(out, idx) -> out: the tip ("Did you know" ...) for tip number idx. The one function that
//!     refers to LOADING_LINE_1 (its jump table has every LOADING_LINE_* and LOADING_TIP_*), called only by the
//!     connecting screen's render, the one that refers to LOADING_DID_YOU_KNOW. The runtime writes its result
//!     itself, so that is checked: idx is compared with a small number in rsi first, and the tips are stored
//!     through the register that kept rdi as {u64 0 (plain text), SmolStr}, the 24 bytes copied from a call's
//!     result.
use super::util::{one, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "loading_tip_text" => loading_tip_text(s),
        _ => Err(Miss::Error(format!("loading has no {name}"))),
    }
}

fn loading_tip_text(s: &Scan) -> R<u64> {
    let tip = one(s.string_funcs("LOADING_LINE_1"), "loading_tip_text")?;
    let render = one(s.string_funcs("LOADING_DID_YOU_KNOW"), "loading_tip_text: the connecting screen")?;
    let callers = s.lx_callers(tip);
    if callers.is_empty() || callers.iter().any(|&c| s.lx_fn(c).map(|f| f.0) != Some(render)) {
        miss!("loading_tip_text: not called only by the connecting screen");
    }
    let ins = s.lx_body(tip, None)?;
    let Some(out) = takes_out_and_index(&ins) else { miss!("loading_tip_text: does not start as (out, index)") };
    let n = plain_stores(&ins, &out);
    if n < 2 { miss!("loading_tip_text: {n} stores of a plain text, expected the shared ones"); }
    Ok(tip)
}

/// The register that keeps rdi, when rsi is compared with 8..0xff before the first jump and nothing wrote it.
fn takes_out_and_index(ins: &[Ins]) -> Option<String> {
    let mut out = None;
    for x in ins.iter().take(24) {
        if x.mnemonic == "mov" && out.is_none() {
            if let Some(m) = rmatch(r"(r\w+), rdi$", &x.op_str) { out = Some(m[1].to_string()); }
        }
        if x.mnemonic == "cmp" {
            let max = super::util::parse_int(x.op_str.strip_prefix("rsi, ")?)?;
            return if (8..0x100).contains(&max) { out } else { None };
        }
        if x.mnemonic == "call" || x.mnemonic.starts_with('j') || (x.mnemonic != "push" && rmatch(r"(rsi|esi|si|sil)\b", &x.op_str).is_some()) {
            return None;
        }
    }
    None
}

/// `mov [out + 0x18], rax; movups xmm0, [buf]; movups [out + 8], xmm0; mov qword [out], 0` after a call.
fn plain_stores(ins: &[Ins], out: &str) -> usize {
    (0..ins.len()).filter(|&k| {
        let is = |i: Option<usize>, m: &str, op: &str| i.is_some_and(|i| ins.get(i).is_some_and(|x| x.mnemonic == m && x.op_str == op));
        is(Some(k), "movups", &format!("xmmword ptr [{out} + 8], xmm0"))
            && is(Some(k + 1), "mov", &format!("qword ptr [{out}], 0"))
            && k >= 4
            && ins[k - 1].mnemonic == "movups" && ins[k - 1].op_str.starts_with("xmm0, xmmword ptr [")
            && is(Some(k - 2), "mov", &format!("qword ptr [{out} + 0x18], rax"))
            && ins[k - 3].mnemonic == "mov" && ins[k - 3].op_str.starts_with("rax, qword ptr [")
            && ins[k - 4].mnemonic == "call"
    }).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(k, t)| {
            let (m, o) = t.split_once(' ').unwrap_or((t, ""));
            Ins { address: k as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn the_start_has_to_take_a_result_and_a_small_index() {
        let ok = "push rbx; sub rsp, 0xe0; mov rbx, rdi; cmp rsi, 0x39; ja 0x10";
        assert_eq!(takes_out_and_index(&ins(ok)).as_deref(), Some("rbx"));
        for bad in ["push rbx; cmp rsi, 0x39", "mov rbx, rdi; cmp rsi, 0x139", "mov rbx, rdi; cmp rdx, 0x39",
                    "mov rbx, rdi; mov rsi, rdx; cmp rsi, 0x39", "mov rbx, rdi; call 0x10; cmp rsi, 0x39"] {
            assert_eq!(takes_out_and_index(&ins(bad)), None, "{bad}");
        }
    }

    #[test]
    fn only_a_whole_plain_text_from_a_call_counts() {
        let ok = "call 0x1; mov rax, qword ptr [rsp + 0x18]; mov qword ptr [rbx + 0x18], rax; movups xmm0, xmmword ptr [rsp + 8]; \
                  movups xmmword ptr [rbx + 8], xmm0; mov qword ptr [rbx], 0";
        assert_eq!(plain_stores(&ins(ok), "rbx"), 1);
        assert_eq!(plain_stores(&ins(&ok.replace("[rbx], 0", "[rbx], 1")), "rbx"), 0);
        assert_eq!(plain_stores(&ins(&ok.replace("+ 0x18], rax", "+ 0x20], rax")), "rbx"), 0);
        assert_eq!(plain_stores(&ins(ok), "r14"), 0);
    }
}
