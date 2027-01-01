//! The typing dots' animation on Linux (runtime/plugins/noTypingAnimation): no Python finder there, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - typing_dots_anim(id, &spec, window, cx) -> running in eax, progress in xmm0: gpui's animation driver, which many
//!     elements call. It answers 0 and asks for no frame when the spec's duration (+0, +8) is zero or the word at
//!     +0x18 is 1000000000, both by the same way out.
//!   - typing_dots_anim_ret: where the call of leyline's TypingDots (typing_dots_native.rs, id "pulse") returns to. It
//!     hands the driver a copy of a fixed spec of 0x50 bytes.
//!   - typing_dots_leaf_ret: the same for the other typing dots, the element "typing-dots-leaf": its drawing closure
//!     hands the driver that very spec.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

struct Dots { anim: u64, ret: u64, spec: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "typing_dots_anim" => dots(s)?.anim,
        "typing_dots_anim_ret" => dots(s)?.ret,
        "typing_dots_leaf_ret" => leaf(s)?,
        _ => return Err(Miss::Error(format!("typing_dots has no {name}"))),
    })
}

fn target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

fn dots(s: &Scan) -> R<Arc<Dots>> {
    s.memo("_lx_typing_dots", || {
        let named = s.crate_location_funcs("leyline", "typing_dots_native.rs");
        let render = one(s.string_funcs("pulse").into_iter().filter(|f| named.contains(f)), "the typing dots' render")?;
        let ins = s.lx_body(render, None)?;
        let k = one((0..ins.len()).filter(|&k| asks_running(&ins, k)), "typing_dots_anim_ret (the typing dots' call of the driver)")?;
        let spec = copied_spec(&ins[..k])?;
        let anim = target(&ins[k]).unwrap();
        if !still_way_out(&s.lx_body(anim, None)?) { miss!("typing_dots_anim {anim:#x}: its way out without an animation is not the code this knows"); }
        Ok(Dots { anim, ret: ins[k + 1].address, spec })
    })
}

/// Whether `ins[k]` is `call anim; mov [..], eax; movss [..], xmm0; test eax, eax; sete al; and al, [props]`.
fn asks_running(ins: &[Ins], k: usize) -> bool {
    let Some([call, a, b, t, z, n]) = ins.get(k..k + 6) else { return false };
    target(call).is_some()
        && a.mnemonic == "mov" && rmatch(r"dword ptr \[rsp \+ (0x[0-9a-f]+|\d)\], eax$", &a.op_str).is_some()
        && b.mnemonic == "movss" && rmatch(r"dword ptr \[rsp \+ (0x[0-9a-f]+|\d)\], xmm0$", &b.op_str).is_some()
        && t.mnemonic == "test" && t.op_str == "eax, eax" && z.mnemonic == "sete" && z.op_str == "al"
        && n.mnemonic == "and" && rmatch(r"al, byte ptr \[r\w+\]$", &n.op_str).is_some()
}

/// The fixed spec the call gets a copy of: five loads of 16 bytes next to each other, stored in the same order from
/// where rsi then points.
fn copied_spec(ins: &[Ins]) -> R<u64> {
    let Some(to) = ins.iter().rev().take(5).find_map(|x| rmatch(r"rsi, \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "lea").and_then(|m| parse_int(&m[1]))) else {
        miss!("typing_dots_anim: its spec is not on the stack")
    };
    let mut starts = BTreeSet::new();
    let mut parts = BTreeSet::new();
    for w in ins[ins.len().saturating_sub(16)..].windows(2) {
        let (Some(from), Some(m)) = (rip_target(&w[0]).filter(|_| w[0].mnemonic == "movups"), rmatch(r"xmmword ptr \[rsp \+ (0x[0-9a-f]+)\], xmm0$", &w[1].op_str)) else { continue };
        let at = parse_int(&m[1]).unwrap_or(0) - to;
        parts.insert(at);
        starts.insert(from as i64 - at);
    }
    if parts != BTreeSet::from([0, 0x10, 0x20, 0x30, 0x40]) { miss!("typing_dots_anim: the spec is not 0x50 bytes (parts at {parts:x?})"); }
    Ok(one(starts, "typing_dots_anim: the fixed spec")? as u64)
}

/// Whether the driver leaves by one way when the spec says not to animate: `[spec + 0x18] - 1000000000 == 0`, or a
/// duration whose two words, [spec] and [spec + 8], are zero. There it drops the id and answers 0.
fn still_way_out(ins: &[Ins]) -> bool {
    let Some(spec) = ins.iter().take(16).find_map(|x| rmatch(r"(r\w+), rsi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string())) else { return false };
    let text: Vec<String> = ins.iter().map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    let jump = |k: usize| ins.get(k).filter(|x| x.mnemonic == "je").and_then(|x| parse_int(&x.op_str));
    // state = nanos - 1e9; state = state < 0 ? 2 : state; test; je out
    let Some(a) = (0..ins.len()).find(|&k| rmatch(&format!(r"mov e?\w+, dword ptr \[{spec} \+ 0x18\]$"), &text[k]).is_some()) else { return false };
    let near = &text[a..text.len().min(a + 7)];
    let states = near.iter().any(|t| rmatch(r"sub e\w+, 0x3b9aca00$", t).is_some()) && near.contains(&"mov eax, 2".into()) && near.iter().any(|t| t.starts_with("cmovae eax, "));
    let out = (a..a + 9).find(|&k| text.get(k).is_some_and(|t| t == "test eax, eax")).and_then(|k| jump(k + 1));
    // the duration: secs from [spec], nanos from [spec + 8], both tested, the second going to the same place
    let nanos = text.iter().find_map(|t| rmatch(&format!(r"mov (e\w+), dword ptr \[{spec} \+ 8\]$"), t).map(|m| m[1].to_string()));
    let (Some(out), Some(nanos)) = (out, nanos) else { return false };
    let zero = (0..ins.len()).any(|k| text[k] == format!("test {nanos}, {nanos}") && jump(k + 1) == Some(out));
    let Some(p) = ins.iter().position(|x| x.address as i64 == out) else { return false };
    let way = &ins[p..ins.len().min(p + 5)];
    states && zero && way.iter().any(|x| x.mnemonic == "call") && way.iter().any(|x| x.mnemonic == "xor" && rmatch(r"r\d+d, r\d+d$", &x.op_str).is_some())
}

/// The second call that gets the dots' own spec: in the closure of the element whose id is "typing-dots-leaf".
fn leaf(s: &Scan) -> R<u64> {
    let d = dots(s)?;
    let mut hits = BTreeSet::new();
    let sites: BTreeSet<u64> = s.lx_callers(d.anim).into_iter().collect();
    for site in s.refs(d.spec) {
        let Some((b, e)) = s.lx_fn(site) else { continue };
        let ins = s.disasm(b, e)?;
        let Some(k) = ins.iter().position(|x| x.address == site) else { continue };
        if ins[k].mnemonic != "lea" || !ins[k].op_str.starts_with("rsi, ") { continue; }
        let Some(c) = (k + 1..ins.len().min(k + 6)).find(|&c| ins[c].mnemonic == "call") else { continue };
        if sites.contains(&ins[c].address) { hits.insert((b, ins[c].address + ins[c].size as u64)); }
    }
    let (closure, ret) = one(hits, "typing_dots_leaf_ret (the other call with the dots' spec)")?;
    let named = one(s.string_funcs("typing-dots-leaf"), "the element \"typing-dots-leaf\"")?;
    for f in s.lx_direct(&s.lx_body(named, None)?).into_iter().collect::<BTreeSet<u64>>() {
        if s.lx_fn(f).is_none_or(|(b, e)| b != f || e - b > 0x400) { continue; }
        // the closure's table {drop, size, align, two calls}
        if s.lx_body(f, None)?.iter().any(|x| x.mnemonic == "lea" && rip_target(x).is_some_and(|v| v % 8 == 0 && s.qword(v + 32) == closure)) { return Ok(ret); }
    }
    miss!("typing_dots_leaf_ret: {closure:#x} is not what \"typing-dots-leaf\" draws with")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn the_dots_call_is_the_one_that_looks_at_running() {
        let f = ["call 0x100", "mov dword ptr [rsp + 0x10], eax", "movss dword ptr [rsp + 0x14], xmm0", "test eax, eax", "sete al", "and al, byte ptr [r15]"];
        assert!(asks_running(&code(&f), 0));
        for (i, other) in [(1, "mov dword ptr [rsp + 0x10], edx"), (2, "movss dword ptr [rsp + 0x14], xmm1"), (4, "setne al"), (5, "or al, byte ptr [r15]")] {
            let mut g = f;
            g[i] = other;
            assert!(!asks_running(&code(&g), 0), "{other}");
        }
    }

    #[test]
    fn the_spec_is_copied_whole() {
        // each load at address i, one byte long: rip + d is i + 1 + d
        let f = ["movups xmm0, xmmword ptr [rip + 0x1040]", "movaps xmmword ptr [rsp + 0x60], xmm0", "movups xmm0, xmmword ptr [rip + 0x102e]", "movaps xmmword ptr [rsp + 0x50], xmm0",
                 "movups xmm0, xmmword ptr [rip + 0x101c]", "movaps xmmword ptr [rsp + 0x40], xmm0", "movups xmm0, xmmword ptr [rip + 0x100a]", "movaps xmmword ptr [rsp + 0x30], xmm0",
                 "movups xmm0, xmmword ptr [rip + 0xff8]", "movaps xmmword ptr [rsp + 0x20], xmm0", "lea rsi, [rsp + 0x20]"];
        assert_eq!(copied_spec(&code(&f)), Ok(0x1001));
        assert!(copied_spec(&code(&f[2..])).is_err(), "four parts");
        let mut other = f;
        other[4] = "movups xmm0, xmmword ptr [rip + 0x202c]";
        assert!(copied_spec(&code(&other)).is_err(), "from two places");
    }

    const DRIVER: [&str; 21] = ["mov r15, rsi", "mov ebp, dword ptr [r15 + 0x18]", "mov ecx, ebp", "sub ecx, 0x3b9aca00", "mov eax, 2", "cmovae eax, ecx", "test eax, eax", "je 0x11",
                                "mov ebp, dword ptr [r15 + 8]", "mov rax, r15", "mov rbx, qword ptr [rax]", "test rbx, rbx", "jne 0x10", "test ebp, ebp", "je 0x11", "nop", "nop",
                                "mov rdi, r13", "call 0x200", "xor r13d, r13d", "ret"];

    #[test]
    fn the_driver_has_one_way_out_without_an_animation() {
        assert!(still_way_out(&code(&DRIVER)));
        for (i, other) in [(1, "mov ebp, dword ptr [r15 + 0x28]"), (3, "sub ecx, 0x3b9aca01"), (7, "jne 0x11"), (8, "mov ebp, dword ptr [r15 + 0x10]"), (14, "je 0x10"), (19, "mov eax, 1")] {
            let mut g = DRIVER;
            g[i] = other;
            assert!(!still_way_out(&code(&g)), "{other}");
        }
    }
}
