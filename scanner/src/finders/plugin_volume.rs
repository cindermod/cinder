//! VolumeBooster: the "User Volume" / "Stream Volume" slider in the user menu.
//!
//!   - slider_new: slider(&mut out, f32 min, f32 max, f32 value), the constructor every slider uses.
//!   - volume_slider_call_ret: where the volume slider's call to it returns to, by which the plugin
//!     tells that slider from the others: the only call in the program with 0 and 200.
//!   - volume_to_slider_position: curve(f32) -> f32, from a volume in percent to a place on the slider,
//!     with a cap of 200. The plugin computes the part above 200 itself, so its constants are checked.
//!
//! The menu item is the function that names both "user-volume" and "stream-volume" and calls the curve
//! and the slider's builder.
use super::util::{one, parse_int, rip_target, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

struct Volume { slider: u64, ret: u64, curve: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let v = find(s)?;
    Ok(match name { "slider_new" => v.slider, "volume_slider_call_ret" => v.ret, _ => v.curve })
}

fn find(s: &Scan) -> R<Arc<Volume>> {
    s.memo("plugins: volume slider", || {
        let single = |at: u64| f32::from_le_bytes(s.img.read(at, 4)[..].try_into().unwrap_or_default());
        let double = |at: u64| f64::from_bits(s.qword(at));
        let mut items = Vec::new();   // a second function names both only for their labels
        for item in s.string_funcs("user-volume").intersection(&s.string_funcs("stream-volume")).copied() {
            let callees: BTreeSet<u64> = s.lx_direct(&s.lx_body(item, None)?).into_iter().collect();
            let (mut calls, mut curves) = (Vec::new(), Vec::new());
            for f in callees {
                let Some((b, e)) = s.lx_fn(f).filter(|r| r.0 == f) else { continue };
                let ins = s.disasm(b, e)?;
                calls.extend(calls_from_0_to_200(&ins, single));
                if e - b <= 0x200 && is_curve(&ins, double) { curves.push(f); }
            }
            if !calls.is_empty() && !curves.is_empty() { items.push((calls, curves)); }
        }
        let (calls, curves) = one(items, "volume_slider_call_ret: the menu's volume item")?;
        let (slider, ret) = one(calls, "volume_slider_call_ret")?;
        if !is_slider(&s.lx_body(slider, None)?) { miss!("slider_new: {slider:#x} takes other arguments"); }
        let mut everywhere = Vec::new();
        for (b, e) in s.lx_callers(slider).into_iter().filter_map(|at| s.lx_fn(at)).collect::<BTreeSet<_>>() {
            everywhere.extend(calls_from_0_to_200(&s.disasm(b, e)?, single).into_iter().filter(|c| c.0 == slider));
        }
        if everywhere != [(slider, ret)] { miss!("volume_slider_call_ret: {} sliders go from 0 to 200", everywhere.len()); }
        Ok(Volume { slider, ret, curve: one(curves, "volume_to_slider_position")? })
    })
}

/// (function, return address) of the calls with xmm0 = 0 and xmm1 = 200, set right before.
fn calls_from_0_to_200(ins: &[Ins], single: impl Fn(u64) -> f32) -> Vec<(u64, u64)> {
    let mut out = Vec::new();
    for (k, call) in ins.iter().enumerate().filter(|(_, x)| x.mnemonic == "call") {
        let from = ins[..k].iter().rposition(|x| matches!(x.mnemonic.as_str(), "call" | "jmp" | "ret")).map_or(0, |i| i + 1);
        // the last writer of each register
        let set = |reg: &str| ins[from..k].iter().rev().find(|x| x.op_str.split(", ").next() == Some(reg));
        let zero = set("xmm0").is_some_and(|x| matches!(x.mnemonic.as_str(), "xorps" | "pxor" | "xorpd") && x.op_str == "xmm0, xmm0");
        let max = set("xmm1").filter(|x| matches!(x.mnemonic.as_str(), "movss" | "movd")).filter(|x| x.op_str.contains("[rip ")).and_then(rip_target).map(&single);
        if let (true, Some(200.0), Some(f)) = (zero, max, parse_int(&call.op_str)) { out.push((f as u64, call.address + call.size as u64)); }
    }
    out
}

/// slider(&mut out, min, max, value): only rdi and three floats, and value clamped between the others.
fn is_slider(ins: &[Ins]) -> bool {
    let end = ins.iter().position(|x| x.mnemonic == "ret").unwrap_or(ins.len());
    let body = &ins[..end];
    let has = |m: &str, o: &str| body.iter().any(|x| x.mnemonic == m && x.op_str == o);
    let floats = body.iter().filter(|x| x.mnemonic == "movss" && x.op_str.starts_with("dword ptr [rdi + ")).count();
    let other = body.iter().any(|x| ["rsi", "rdx", "rcx", "r8", "r9", "xmm5", "xmm6"].iter().any(|r| super::plugins::uses(&x.op_str, r)));
    has("mov", "dword ptr [rdi], 0") && has("mov", "rax, rdi") && floats == 3 && !other
        && body.iter().any(|x| x.mnemonic == "maxss" && x.op_str.ends_with(", xmm2")) && !body.iter().any(|x| x.op_str.contains("[rsp + "))
}

/// percent -> place: 100 (v/100)^(1/2.8) below 100, 100 (1 + 20 log10(v/100) / 6) above, 200 at most.
fn is_curve(ins: &[Ins], double: impl Fn(u64) -> f64) -> bool {
    let want = [("divsd", 100.0), ("movsd", 1.0), ("movsd", 1.0 / 2.8), ("mulsd", 20.0), ("divsd", 6.0), ("addsd", 1.0), ("mulsd", 100.0), ("minsd", 200.0)];
    let got: Vec<(&str, f64)> = ins.iter().filter(|x| x.op_str.contains("[rip ") && x.mnemonic != "call")
        .filter_map(|x| Some((x.mnemonic.as_str(), double(rip_target(x)?)))).collect();
    got.len() == want.len() && got.iter().zip(want).all(|(g, w)| g.0 == w.0 && (g.1 - w.1).abs() < 1e-9)
        && ins.iter().any(|x| x.mnemonic == "cvtss2sd") && ins.iter().any(|x| x.mnemonic == "cvtsd2ss" && x.op_str == "xmm0, xmm0")
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    #[test]
    fn the_call_with_0_and_200() {
        // line 3 + 1 + 0x100 is where the constant is
        let lines = ["call 0x500", "lea rdi, [rsp + 8]", "movss xmm2, dword ptr [r12]", "movss xmm1, dword ptr [rip + 0x100]", "xorps xmm0, xmm0", "call 0x1000"];
        let found = |c: &[Ins]| calls_from_0_to_200(c, |at| if at == 0x104 { 200.0 } else { 100.0 });
        assert_eq!(found(&code(&lines)), [(0x1000, 6)]);
        each_change_refused(&lines, &[
            (3, "movss xmm1, dword ptr [rip + 0x101]"), (3, "movss xmm1, dword ptr [rsp + 0x100]"), (4, "movss xmm0, dword ptr [r12]"),
            (4, "xorps xmm0, xmm3"), (5, "call qword ptr [rax]"),
        ], |c| !found(c).is_empty());
    }

    const SLIDER: [&str; 8] = [
        "maxss xmm1, xmm0", "movss dword ptr [rdi + 0xc], xmm1", "movss dword ptr [rdi + 0x10], xmm3", "maxss xmm1, xmm2",
        "mov dword ptr [rdi], 0", "movss dword ptr [rdi + 4], xmm3", "mov rax, rdi", "ret ",
    ];

    #[test]
    fn the_sliders_arguments() {
        each_change_refused(&SLIDER, &[
            (0, "movss xmm1, dword ptr [rsi]"), (1, "movss dword ptr [rsi + 0xc], xmm1"), (3, "maxss xmm1, xmm4"), (4, "mov dword ptr [rdi], 1"),
            (0, "movss xmm1, dword ptr [rsp + 8]"), (6, "mov eax, ecx"),
        ], is_slider);
    }

    #[test]
    fn the_curves_constants() {
        const AT: [f64; 8] = [100.0, 1.0, 1.0 / 2.8, 20.0, 6.0, 1.0, 100.0, 200.0];
        let mut lines: Vec<String> = vec!["cvtss2sd xmm0, xmm1".into()];
        for (k, m) in ["divsd", "movsd", "movsd", "mulsd", "divsd", "addsd", "mulsd", "minsd"].iter().enumerate() {
            lines.push(format!("{m} xmm0, qword ptr [rip + {:#x}]", 0x1000 + 8 * k - lines.len() - 1));
        }
        lines.push("cvtsd2ss xmm0, xmm0".into());
        let c = code(&lines.iter().map(String::as_str).collect::<Vec<_>>());
        assert!(is_curve(&c, |a| AT[((a - 0x1000) / 8) as usize]));
        for k in 0..AT.len() {
            let mut at = AT;
            at[k] *= 1.01;
            assert!(!is_curve(&c, |a| at[((a - 0x1000) / 8) as usize]), "constant {k} changed");
        }
        assert!(!is_curve(&c[1..], |a| AT[((a - 0x1000) / 8) as usize]));
    }
}
