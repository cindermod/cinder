//! Cinder's own REST requests on Linux (runtime/core/rest.cpp): no Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//! Linux inlines rest_request, tokio's Handle::enter and Handle::try_current into their callers, so
//! the runtime builds the request future and reads tokio's context itself. What it needs for that:
//!
//!   - tokio_enter: try_set_current(out guard, &Handle), the small function that takes tokio's
//!     thread-local Context and calls set_current ("reached max `enter` depth") on it. A guard whose
//!     first word is -1 means the thread's context is gone.
//!   - field tokio_context: where that Context is, as the offset from the thread pointer. The finder
//!     checks its layout: {borrow count, current handle {tag, Arc}} and the thread-local's state byte at
//!     +0x48 (0 or 1: usable), which is what the runtime reads.
//!   - field rest_opts_size: sizeof(RequestOpts), one of the three layouts core/rest.cpp knows. The fields
//!     rest_encode_body reads of its third argument tell the oldest from the two newer ones, and the bytes
//!     of the copy that a request future makes of its opts tell those apart. Given only when an unstarted
//!     request future also holds its arguments where the runtime puts them.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::layout::family;
use super::net;
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

/// RequestOpts layouts core/rest.cpp knows: (size, a field rest_encode_body reads).
/// 0x2e0 is Linux's since 2.0.102220 at the latest. It grew behind +0x280, which rest_encode_body doesn't read.
const OPTS: [(i64, i64); 3] = [(0x2a0, 0x258), (0x2b8, 0x270), (0x2e0, 0x270)];
/// The raw body and the multipart form, read in all.
const OPTS_COMMON: [i64; 2] = [0x178, 0x1b0];

/// An unstarted request future: (offset, bytes) of Method, &Client, path, &RequestOpts, Option<&Value>.
const FUTURE: [(i64, u8); 6] = [(0x00, 16), (0x10, 8), (0x18, 8), (0x20, 16), (0x30, 8), (0x38, 8)];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "tokio_enter" => Ok(tokio(s)?.0),
        _ => Err(Miss::Error(format!("rest has no {name}"))),
    }
}

pub fn tokio_context(s: &Scan) -> R<Fields> { Ok(vec![("tokio_context".into(), tokio(s)?.1)]) }

pub fn opts_size(s: &Scan) -> R<Fields> {
    let poll = net::symbol(s, "rest_future_poll")?;
    let table = one(s.disasm(poll, poll + 0x60)?.iter().filter(|x| x.mnemonic == "lea").take(1).filter_map(rip_target),
                    "the request future's state table")?;
    // state 0 (unstarted) is the jump table's first entry
    let first = table.wrapping_add(i32::from_le_bytes(s.img.read(table, 4)[..].try_into().unwrap_or_default()) as i64 as u64);
    let (b, e) = s.func_of(poll)?;
    if !(b..e).contains(&first) { miss!("rest_opts_size: the request future's first state is at {first:#x}, outside its poll"); }
    let args = arguments(&s.disasm(first, (first + 0x80).min(e))?);
    if args != BTreeSet::from(FUTURE) { miss!("rest_opts_size: an unstarted request future is read at {args:x?}"); }
    let size = match sizes_from(&s.lx_body(net::symbol(s, "rest_encode_body")?, None)?)?[..] {
        [size] => size,
        ref several => {
            let copied = one(copied_opts(&s.disasm(first, e)?), "rest_opts_size: the size of the copy a request future makes of its opts")?;
            one(several.iter().copied().filter(|&n| n == copied), &format!("rest_opts_size: known layouts of {copied:#x} bytes"))?
        }
    };
    Ok(vec![("rest_opts_size".into(), size)])
}

/// The bytes of RequestOpts, from where the request future clones what its argument at +0x30 points to and moves the
/// copy into itself: `mov rsi, [self + K]; lea rdi, [rsp + D]; call clone; lea rsi, [rsp + D]; mov edx, size; ..; call memcpy`.
/// `ins` starts at the first state, whose first moves say in which places of the future that pointer is kept (K).
fn copied_opts(ins: &[Ins]) -> BTreeSet<i64> {
    let load = |x: &Ins| rmatch(r"(r\w+), qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", &x.op_str).filter(|_| x.mnemonic == "mov")
        .and_then(|m| Some((m[1].to_string(), m[2].to_string(), parse_int(&m[3])?)));
    let Some(me) = ins.iter().find_map(|x| load(x).filter(|l| l.2 == 0x30)).map(|l| l.1) else { return BTreeSet::new() };
    let mut places = BTreeSet::from([0x30]);
    let mut held: BTreeSet<String> = BTreeSet::new();
    for x in ins.iter().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')) {
        let Some((dst, src)) = x.op_str.split_once(", ") else { continue };
        if let Some(m) = rmatch(r"qword ptr \[(r\w+) \+ (0x[0-9a-f]+)\]$", dst).filter(|m| m[1] == me && x.mnemonic == "mov") {
            let at = parse_int(&m[2]).unwrap();
            if held.contains(src) { places.insert(at); } else { places.remove(&at); }
            continue;
        }
        if dst.contains('[') || matches!(x.mnemonic.as_str(), "cmp" | "test") { continue; }
        if load(x).is_some_and(|l| l.1 == me && places.contains(&l.2)) { held.insert(dst.to_string()); }
        else if let Some((r, _)) = family(dst) { held.remove(&r); }
    }
    ins.windows(5).filter_map(|w| {
        let from = load(&w[0])?;
        let to = w[1].op_str.strip_prefix("rdi, ").filter(|_| w[1].mnemonic == "lea")?;
        (from.0 == "rsi" && from.1 == me && places.contains(&from.2) && w[2].mnemonic == "call" && to.starts_with("[rsp + ")
            && w[3].mnemonic == "lea" && w[3].op_str == format!("rsi, {to}") && w[4].mnemonic == "mov")
            .then(|| w[4].op_str.strip_prefix("edx, ").and_then(parse_int)).flatten()
    }).collect()
}

/// (offset, bytes) of what the first state takes from the future before anything else: its first six
/// loads through the register that holds it.
fn arguments(ins: &[Ins]) -> BTreeSet<(i64, u8)> {
    let mut me: Option<String> = None;
    let mut out = BTreeSet::new();
    for x in ins {
        let Some(m) = rmatch(r"(\w+), (qword|xmmword) ptr \[(r\w+)(?: \+ (0x[0-9a-f]+|\d+))?\]$", &x.op_str) else { continue };
        if !x.mnemonic.starts_with("mov") { continue; }
        if *me.get_or_insert_with(|| m[3].to_string()) != m[3] { break; }
        out.insert((m.get(4).map_or(Some(0), |v| parse_int(v.as_str())).unwrap_or(-1), if &m[2] == "qword" { 8 } else { 16 }));
        if out.len() == FUTURE.len() { break; }
    }
    out
}

/// The sizes RequestOpts can have: rest_encode_body(out, json, opts) keeps opts in a register of its own
/// before its first call, and reads the fields through rdx until then and that register after.
fn sizes_from(ins: &[Ins]) -> R<Vec<i64>> {
    let call = ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len());
    let reg = one(ins[..call].iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"(rbx|rbp|r1[2-5]), rdx$", &x.op_str).map(|m| m[1].to_string())), "rest_opts_size: the opts register")?;
    let mut reads = BTreeSet::new();
    for (i, x) in ins.iter().enumerate() {
        for m in super::util::tre(r"\[(r\w+) \+ (0x[0-9a-f]+)\]").captures_iter(&x.op_str) {
            if m[1] == reg || (&m[1] == "rdx" && i < call) { reads.extend(parse_int(&m[2])); }
        }
    }
    if let Some(o) = OPTS_COMMON.iter().find(|o| !reads.contains(o)) { miss!("rest_opts_size: rest_encode_body does not read its opts at {o:#x}"); }
    one(OPTS.iter().filter(|l| reads.contains(&l.1)).map(|l| l.1), "rest_opts_size: layouts matching rest_encode_body's reads")?;
    Ok(OPTS.iter().filter(|l| reads.contains(&l.1)).map(|l| l.0).collect())
}

/// (try_set_current, the Context's offset from the thread pointer).
fn tokio(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("_lx_tokio", || {
        let set = one(s.funcs_referencing("reached max `enter` depth")?.into_iter().map(|f| f.0), "tokio set_current")?;
        if !is_set_current(&s.lx_body(set, None)?) { miss!("tokio set_current {set:#x}: the Context's layout is another"); }
        let mut hits = BTreeSet::new();
        for at in s.lx_callers(set) {
            let Some((b, e)) = s.lx_fn(at).filter(|&(b, e)| e - b <= 0x100) else { continue };
            if let Some(off) = context_of(&s.disasm(b, e)?) { hits.insert((b, off)); }
        }
        one(hits, "tokio try_set_current")
    })
}

/// set_current(out, &Context, &Handle): the borrow count first, then the current handle's tag and Arc,
/// swapped for the new one.
fn is_set_current(ins: &[Ins]) -> bool {
    let has = |m: &str, p: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(p, &x.op_str).is_some());
    has("cmp", r"qword ptr \[rsi\], 0$") && has("mov", r"qword ptr \[rsi \+ 8\], r\w+$") && has("mov", r"qword ptr \[rsi \+ 0x10\], r\w+$")
        && has("mov", r"r\w+, qword ptr \[rsi \+ 0x18\]$")
}

/// The Context's offset, when `ins` is try_set_current: it takes the thread pointer, adds the offset,
/// switches on the state byte at +0x48 and gives -1 when the Context is gone.
fn context_of(ins: &[Ins]) -> Option<i64> {
    let k = ins.iter().position(|x| x.mnemonic == "mov" && rmatch(r"r\w+, qword ptr fs:\[0\]$", &x.op_str).is_some())?;
    let tp = ins[k].op_str.split(',').next()?;
    let lea = ins[k + 1..].iter().take(2).find(|x| x.mnemonic == "lea")?;
    let m = rmatch(r"(r\w+), \[(r\w+) - (0x[0-9a-f]+)\]$", &lea.op_str)?;
    if &m[2] != tp { return None; }
    let state = ins.iter().any(|x| x.mnemonic == "movzx" && rmatch(r"e\w+, byte ptr \[r\w+ \+ 0x48\]$", &x.op_str).is_some());
    let gone = ins.iter().any(|x| x.mnemonic == "mov" && rmatch(r"qword ptr \[r\w+\], (-1|0xffffffffffffffff)$", &x.op_str).is_some());
    (state && gone).then(|| parse_int(&m[3]).map(|v| -v)).flatten()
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

    const ENCODE: [&str; 6] = ["mov r14, rdx", "mov rbx, rdi", "cmp qword ptr [rdx + 0x1b0], -1", "call 0x1000",
                               "cmp qword ptr [r14 + 0x178], -1", "mov rdx, qword ptr [r14 + 0x188]"];

    #[test]
    fn the_opts_layout_is_the_one_whose_field_is_read() {
        let with = |more: &[&str]| sizes_from(&code(&[&ENCODE[..], more].concat()));
        assert_eq!(with(&["mov rax, qword ptr [r14 + 0x270]"]).unwrap(), [0x2b8, 0x2e0]);
        assert_eq!(with(&["mov rax, qword ptr [r14 + 0x258]"]).unwrap(), [0x2a0]);
        assert!(with(&[]).is_err());
        assert!(with(&["mov rax, qword ptr [r14 + 0x258]", "mov rax, qword ptr [r14 + 0x270]"]).is_err());
        assert!(with(&["mov rax, qword ptr [rsp + 0x270]"]).is_err());   // not the opts
        assert!(with(&["mov rax, qword ptr [rdx + 0x270]"]).is_err());   // rdx is something else after a call
        assert!(sizes_from(&code(&["mov r14, rdx", "call 0x1000", "mov rax, qword ptr [r14 + 0x270]"])).is_err());
    }

    /// 2.0.102305's, shortened. On 2.0.102204 it is the same with other places and 0x2b8.
    const COPY: [&str; 16] = ["mov rax, qword ptr [rbx + 0x18]", "mov rcx, qword ptr [rbx + 0x38]", "mov rdx, qword ptr [rbx + 0x30]",
                              "mov qword ptr [rbx + 0x360], rcx", "mov qword ptr [rbx + 0x530], rax", "mov qword ptr [rbx + 0x538], rdx",
                              "mov rcx, qword ptr [rbx + 0x538]", "mov qword ptr [rbx + 0x390], rcx", "mov r14, qword ptr [rax]", "jne 0x1000",
                              "mov rsi, qword ptr [rbx + 0x390]", "lea rdi, [rsp + 0x100]", "call 0x2000", "lea rsi, [rsp + 0x100]", "mov edx, 0x2e0", "call 0x3000"];

    #[test]
    fn the_size_is_that_of_the_copy_the_future_makes() {
        assert_eq!(copied_opts(&code(&COPY)), BTreeSet::from([0x2e0]));
        for (i, other) in [(2, "mov rdx, qword ptr [rbx + 0x40]"),                 // the opts are somewhere else
                           (6, "mov rcx, qword ptr [rbx + 0x360]"),                // another argument is kept there
                           (7, "mov qword ptr [rbx + 0x390], rax"), (10, "mov rsi, qword ptr [rbx + 0x360]"),
                           (10, "mov rsi, qword ptr [r14 + 0x390]"), (12, "nop"), (13, "lea rsi, [rsp + 0x108]"), (14, "mov edi, 0x2e0")] {
            let mut c = COPY;
            c[i] = other;
            assert!(copied_opts(&code(&c)).is_empty(), "{other}");
        }
    }

    const STATE0: [&str; 9] = ["mov rax, qword ptr [rbx + 0x18]", "movups xmm0, xmmword ptr [rbx + 0x20]", "mov rcx, qword ptr [rbx + 0x38]",
                               "mov rdx, qword ptr [rbx + 0x30]", "movups xmmword ptr [rbx + 0x70], xmm0", "mov qword ptr [rbx + 0x80], rcx",
                               "movups xmm0, xmmword ptr [rbx]", "mov rax, qword ptr [rbx + 0x10]", "mov rax, qword ptr [rbx + 0x508]"];

    #[test]
    fn an_unstarted_futures_arguments() {
        assert_eq!(arguments(&code(&STATE0)), BTreeSet::from(FUTURE));
        let mut moved = STATE0;
        moved[3] = "mov rdx, qword ptr [rbx + 0x40]";
        assert_ne!(arguments(&code(&moved)), BTreeSet::from(FUTURE));
    }

    const TRY_SET: [&str; 7] = ["mov rbx, rdi", "mov rax, qword ptr fs:[0]", "lea rax, [rax - 0x1450]", "mov r15, rax",
                                "movzx eax, byte ptr [rax + 0x48]", "call 0x1000", "mov qword ptr [rbx], 0xffffffffffffffff"];

    #[test]
    fn tokios_context_comes_from_the_thread_pointer() {
        assert_eq!(context_of(&code(&TRY_SET)), Some(-0x1450));
        for (i, other) in [(1, "mov rax, qword ptr fs:[8]"), (2, "lea rax, [rcx - 0x1450]"),
                           (4, "movzx eax, byte ptr [rax + 0x50]"), (6, "mov qword ptr [rbx], 2")] {
            let mut c = TRY_SET;
            c[i] = other;
            assert_eq!(context_of(&code(&c)), None, "{other}");
        }
    }

    #[test]
    fn set_currents_context_layout() {
        let ok = ["cmp qword ptr [rsi], 0", "mov qword ptr [rsi + 8], rdx", "mov qword ptr [rsi + 0x10], rax", "mov rax, qword ptr [rsi + 0x18]"];
        assert!(is_set_current(&code(&ok)));
        for i in 0..ok.len() {
            let mut c = ok.to_vec();
            c.remove(i);
            assert!(!is_set_current(&code(&c)), "without {}", ok[i]);
        }
    }
}
