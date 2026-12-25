//! Ports `sym_bytes_static_clone`, `_ws_buffer_frames`, `sym_rest_encode_body` and `_rest_future`
//! (phxpatch.py): outgoing gateway frames and the REST hooks. These are Windows finders that also
//! hold on Linux; only the ELF paths are ported (`img.is_elf` is true, `img.base` is 0).
//! `ws_frame_header` is Linux only: what the runtime needs to know to send a frame of its own.
use super::util::{one, parse_int, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "bytes_static_clone" => bytes_static_clone(s),
        "ws_buffer_frame_a" => Ok(ws_buffer_frames(s)?[0]),
        "ws_buffer_frame_b" => Ok(ws_buffer_frames(s)?[1]),
        "rest_encode_body" => rest_encode_body(s),
        "rest_future_poll" => Ok(rest_future(s)?.poll),
        "rest_future_drop" => Ok(rest_future(s)?.drop),
        _ => Err(Miss::Error(format!("net has no {name}"))),
    }
}

/// `{"rest_future_size": _rest_future(img)["size"]}`.
pub fn rest_future_size(s: &Scan) -> R<Fields> {
    Ok(vec![("rest_future_size".to_string(), rest_future(s)?.size as i64)])
}

/// `sym_bytes_static_clone`: bytes::Bytes STATIC_VTABLE.clone, by its SysV byte pattern
/// (`mov rax, rdi; mov [rdi+8], rdx; mov [rdi+0x10], rcx; and/mov qword [rdi+0x18], 0; lea rcx, [rip+..]`).
/// The Windows (PE) pattern is left out.
fn bytes_static_clone(s: &Scan) -> R<u64> {
    let head: &[u8] = b"\x48\x89\xf8\x48\x89\x57\x08\x48\x89\x4f\x10";
    let zeros: [&[u8]; 2] = [b"\x48\x83\x67\x18\x00", b"\x48\xc7\x47\x18\x00\x00\x00\x00"];
    let t = s.img.text_bytes();
    let mut hits = Vec::new();
    for zero in zeros {
        let pat = [head, zero, b"\x48\x8d\x0d"].concat();
        let finder = memchr::memmem::Finder::new(&pat);
        let mut i = 0;
        // `t.find(pat, i + 1)`: overlapping matches too
        while let Some(p) = finder.find(&t[i..]) {
            hits.push(s.img.text.0 + (i + p) as u64);
            i += p + 1;
        }
    }
    if hits.len() != 1 { miss!("bytes_static_clone: expected 1 static_clone, found {}", hits.len()); }
    Ok(hits[0])
}

/// `_jmp_sites(img, target)`: every `jmp rel32` (and ELF `jmp [rip + GOT]`) landing on target.
fn jmp_sites(s: &Scan, target: u64) -> Vec<u64> { s.rel32_sites(0xE9, target) }

/// `_ws_buffer_frames`: tungstenite WebSocketContext::buffer_frame, both copies, sorted: the one
/// caller of each FrameCodec::buffer_frame ("Bug: can't write to vector").
fn ws_buffer_frames(s: &Scan) -> R<Arc<Vec<u64>>> {
    s.memo("_ws_buffer_frames", || {
        let codecs = s.funcs_referencing("Bug: can't write to vector")?;
        if codecs.len() != 2 {
            miss!("ws_buffer_frame: expected 2 FrameCodec::buffer_frame copies, found {}", codecs.len());
        }
        let mut out = Vec::new();
        for &(beg, _) in &codecs {
            let mut callers = BTreeSet::new();
            for x in s.call_sites(beg).into_iter().chain(jmp_sites(s, beg)) {
                callers.insert(s.func_of(x)?.0);
            }
            if callers.len() != 1 { miss!("ws_buffer_frame: expected 1 caller of {beg:#x}, found {}", callers.len()); }
            out.push(callers.into_iter().next().unwrap());
        }
        out.sort();
        Ok(out)
    })
}

/// tungstenite's Frame, as both copies of buffer_frame take it: the payload's Bytes at 0 and the 0x10 bytes of the
/// header at `ws_frame_header`, where the mask goes; nothing after it. Also that a result whose first byte is 0xff is Ok.
pub fn frame_header(s: &Scan) -> R<Fields> {
    let mut hits = BTreeSet::new();
    for &f in ws_buffer_frames(s)?.iter() {
        let Some(is) = frame_layout(&s.lx_body(f, None)?) else { miss!("ws_frame_header: buffer_frame {f:#x} takes its frame another way") };
        hits.insert(is);
    }
    let (header, check) = one(hits, "ws_frame_header: the frame's layout")?;
    if !drops_all_but_ok(&s.lx_body(check, None)?) { miss!("ws_frame_header: what buffer_frame gives for Ok isn't 0xff"); }
    Ok(vec![("ws_frame_header".into(), header)])
}

/// (the header's offset, check_connection_reset) of buffer_frame(out, self, stream, frame): it sets the mask in the
/// header, hands the whole frame on as a copy, and the result to that check.
fn frame_layout(ins: &[Ins]) -> Option<(i64, u64)> {
    let ins = &ins[..ins.iter().position(|x| x.mnemonic == "ret")?];
    let first = ins.iter().position(|x| x.mnemonic == "call")?;
    let frame = ins[..first].iter().find_map(|x| rmatch(r"(rbx|rbp|r1[2-5]), rcx$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()))?;
    let lea = ins[..first].last().filter(|x| x.mnemonic == "lea")?;
    let m = rmatch(r"rdi, \[(r\w+) \+ (0x[0-9a-f]+)\]$", &lea.op_str)?;
    let header = parse_int(&m[2]).filter(|_| m[1] == frame)?;
    let calls: Vec<u64> = ins.iter().filter(|x| x.mnemonic == "call").filter_map(|x| parse_int(&x.op_str)).map(|a| a as u64).collect();
    let &[_, _, check] = calls.as_slice() else { return None };
    // sixteen bytes at a time, up to the next call; the register is something else later
    let next = first + 1 + ins[first + 1..].iter().position(|x| x.mnemonic == "call")?;
    let mut read = BTreeSet::new();
    for x in &ins[first + 1..next] {
        let Some(m) = rmatch(r"(\w+), (?:(\w+) ptr )?\[(r\w+)(?: \+ (0x[0-9a-f]+|\d+))?\]$", &x.op_str) else { continue };
        if m[3] != frame { continue; }
        if !x.mnemonic.starts_with("mov") || m.get(2).map(|w| w.as_str()) != Some("xmmword") { return None; }
        read.insert(m.get(4).map_or(Some(0), |v| parse_int(v.as_str()))?);
    }
    (read == (0..=header).step_by(0x10).collect()).then_some((header, check))
}

/// check_connection_reset(out, result, state) drops an error that it changed: any but 2 (Io) and 0xff, which is Ok.
fn drops_all_but_ok(ins: &[Ins]) -> bool {
    ins.windows(4).any(|w| {
        let Some(m) = rmatch(r"(e\w+), byte ptr \[r\w+\]$", &w[0].op_str).filter(|_| w[0].mnemonic == "movzx") else { return false };
        let is = |x: &Ins, n: &str| x.mnemonic == "cmp" && x.op_str == format!("{}, {n}", &m[1]);
        is(&w[1], "0xff") && w[2].mnemonic == "je" && is(&w[3], "2")
    })
}

/// `sym_rest_encode_body`: the function with both "invalid Content-Type" refs.
fn rest_encode_body(s: &Scan) -> R<u64> {
    one(s.funcs_referencing("invalid Content-Type")?.into_iter().map(|f| f.0), "encode_body")
}

/// `_callers(img, target)`: functions with a call (rel32 or GOT) to target; sites outside any
/// function are skipped.
fn callers(s: &Scan, target: u64) -> BTreeSet<u64> {
    s.call_sites(target).into_iter().filter_map(|x| s.lx_fn(x).map(|f| f.0)).collect()
}

/// `_callers_upto(img, func, goal, depth)`: the functions of `goal` reaching `func` through at most
/// `depth` levels of direct calls.
fn callers_upto(s: &Scan, func: u64, goal: &BTreeSet<u64>, depth: usize) -> BTreeSet<u64> {
    let mut frontier = BTreeSet::from([func]);
    let mut seen = frontier.clone();
    for _ in 0..depth {
        let mut next = BTreeSet::new();
        for &f in &frontier { next.extend(callers(s, f)); }
        frontier = &next - &seen;
        let hit = &frontier & goal;
        if !hit.is_empty() { return hit; }
        seen.extend(frontier.iter().copied());
    }
    BTreeSet::new()
}

pub struct RestFuture {
    pub poll: u64,
    pub drop: u64,
    pub vtable: u64,
    pub size: u64,
}

/// `_rest_future`: libdiscord http client.rs's boxed request future vtable {drop, size, align, poll}.
fn rest_future(s: &Scan) -> R<Arc<RestFuture>> {
    s.memo("_rest_future", || {
        let exe = one(s.funcs_referencing("rest gate: waiting out the route's pause")?.into_iter().map(|f| f.0), "rest executor")?;
        let captcha: BTreeSet<u64> = s.funcs_referencing("captcha: retry answered")?.into_iter().map(|f| f.0).collect();
        let poll = one(callers_upto(s, exe, &captcha, 3), "rest future poll")?;
        // `want = img.base + poll`; base is 0 on ELF
        let secs = s.qword_sections();
        let mut hits = Vec::new();
        for at in s.qword_hits(poll) {
            let (sec, _) = *secs.iter().find(|(a, n)| at >= *a && at < a + n).unwrap();
            if (at - sec) / 8 < 3 { continue; }
            let (size, align) = (s.qword(at - 16), s.qword(at - 8));
            if (0x1000..=0x10000).contains(&size) && (align == 8 || align == 16) {
                hits.push((at - 24, s.qword(at - 24), size));
            }
        }
        let (vtable, drop, size) = one(hits, "rest future vtable")?;
        Ok(RestFuture { poll, drop, vtable, size })
    })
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

    const BUFFER_FRAME: [&str; 19] = [
        "mov r14, rcx", "mov r12, rdx", "mov r15, rsi", "mov rbx, rdi", "cmp byte ptr [rsi + 0xf8], 1", "jne 8",
        "lea rdi, [r14 + 0x20]", "call 0x1000",
        "lea rsi, [r15 + 0x40]", "movups xmm0, xmmword ptr [r14]", "movups xmm1, xmmword ptr [r14 + 0x10]", "movups xmm2, xmmword ptr [r14 + 0x20]",
        "lea rcx, [rsp + 0x20]", "movaps xmmword ptr [rcx + 0x20], xmm2", "call 0x2000",
        "movzx edx, byte ptr [r15 + 0xfa]", "call 0x3000", "ret", "lea rdi, [r14 + 0x18]"];

    #[test]
    fn a_frame_is_its_payload_and_a_header() {
        assert_eq!(frame_layout(&code(&BUFFER_FRAME)), Some((0x20, 0x3000)));
        for (i, other) in [(0, "mov r14, r8"),                               // the frame comes elsewhere
                           (6, "lea rdi, [r15 + 0x20]"),                     // the mask goes into something else
                           (6, "lea rdi, [r14 + 0x10]"),                     // the header isn't last
                           (6, "lea rdi, [r14 + 0x30]"),                     // more than is copied
                           (10, "movups xmm1, xmmword ptr [r14 + 0x30]"),    // a hole in what is copied
                           (11, "mov rax, qword ptr [r14 + 0x20]"),          // half a header
                           (14, "nop"), (15, "call 0x4000")] {               // another way to go on
            let mut c = BUFFER_FRAME;
            c[i] = other;
            assert_eq!(frame_layout(&code(&c)), None, "{other}");
        }
    }

    #[test]
    fn ok_is_0xff() {
        let c = ["mov byte ptr [r14], 2", "movzx eax, byte ptr [rbx]", "cmp eax, 0xff", "je 9", "cmp eax, 2", "je 9", "mov rdi, rbx", "call 0x1000"];
        assert!(drops_all_but_ok(&code(&c)));
        for (i, other) in [(2, "cmp eax, 0xf"), (2, "cmp ecx, 0xff"), (4, "cmp eax, 3"), (3, "jne 9")] {
            let mut c = c;
            c[i] = other;
            assert!(!drops_all_but_ok(&code(&c)), "{other}");
        }
    }
}
