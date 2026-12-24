//! What a message row shows on Linux: the header's time and author name, the reply preview, relative
//! times, the hover bar and spoilers. No Python finder, cinder-scan only (patcher/cinder_symbols.py
//! LINUX_RUST_ONLY).
//!
//!   - header_time_build (runtime/ui/message_header.cpp, message decorations): of the two functions
//!     that use the element key "message-time-text", the one with the longer argument list, 17 to 20:
//!     argument 1 is the message id, 10 the visible time (a String) and 17 the tooltip's full date.
//!     The hook passes on 20 and reads both texts back before it changes them.
//!   - header_author_name: what both of them call and nothing else does. Argument 1 is the message id,
//!     2 and 3 the name (Arc<str>), 4 its colour. Field header_name_color: where in the colour its four
//!     floats begin, read from the one place that uses it (`lea a, [c + N]; cmp byte [c], 0;
//!     cmovne b, a; movups xmm0, [b]`); without it the hook leaves colours alone.
//!   - reply_quote (ReplyTimestamp): the function that uses both "REPLY_QUOTE_MESSAGE_BLOCKED" and
//!     "Original message was deleted". Fields reply_ref_id and reply_author_name_len: where it writes
//!     the id of the message replied to and the length of the author's name.
//!   - relative_time_bucket (DontRoundMyTimestamps): the function that divides by 146097 and multiplies by
//!     4800 (date-fns' days to months).
//!   - hover_bar_render (ShowAllMessageButtons): of the functions that make the element key "msg-bar-{id}",
//!     the one that hands over to another when a byte of its bar is set (field hover_bar_delete_only) and
//!     then lists a byte slice of the bar (field hover_bar_extra_kinds).
//!   - spoiler_is_open (runtime/ui/spoilers.cpp): the set lookup with a key of {u64 message id, u16
//!     index} that a message's text asks.
//!
//! Every step must give exactly one answer, or the finder misses.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "header_time_build" => header(s)?.time,
        "header_author_name" => author(s)?.0,
        "reply_quote" => reply_quote(s)?.0,
        "relative_time_bucket" => relative_time(s)?,
        "hover_bar_render" => hover_bar(s)?.0,
        "spoiler_is_open" => spoiler(s)?,
        _ => return Err(Miss::Error(format!("message has no {name}"))),
    })
}

pub fn color_fields(s: &Scan) -> R<Fields> { Ok(vec![("header_name_color".into(), name_color(&s.lx_body(author(s)?.0, None)?)?)]) }

pub fn reply_fields(s: &Scan) -> R<Fields> {
    let r = reply_quote(s)?;
    Ok(vec![("reply_ref_id".into(), r.1), ("reply_author_name_len".into(), r.2)])
}

pub fn hover_fields(s: &Scan) -> R<Fields> {
    let h = hover_bar(s)?;
    Ok(vec![("hover_bar_extra_kinds".into(), h.1), ("hover_bar_delete_only".into(), h.2)])
}

/// How many stack words a function with a fixed frame takes as arguments (System V: argument 7 is
/// word 0, right above the return address). `max`: how far above to look; a gap is not guessed over.
pub(super) fn stack_args(ins: &[Ins], max: i64, what: &str) -> R<usize> {
    let mut frame = 8;   // the return address
    let mut start = 0;
    for (k, x) in ins.iter().enumerate() {
        match x.mnemonic.as_str() {
            "push" => frame += 8,
            "sub" if x.op_str.starts_with("rsp, ") => { frame += parse_int(&x.op_str[5..]).unwrap_or(0); start = k + 1; break; }
            "mov" => {}
            _ => { start = k; break; }
        }
    }
    // Between a `push` for a call and the `add rsp` after it, rsp is lower: such a run does not count.
    let mut words = BTreeSet::new();
    let mut pushed = false;
    for x in &ins[start..] {
        match x.mnemonic.as_str() {
            "push" => pushed = true,
            "add" | "ret" if x.op_str.starts_with("rsp, ") || x.mnemonic == "ret" => pushed = false,
            _ if pushed => {}
            _ => {
                let Some(at) = rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])) else { continue };
                if at >= frame && at < frame + 8 * max { words.insert((at - frame) / 8); }
            }
        }
    }
    let n = words.last().map_or(0, |w| w + 1);
    // An argument the function never reads leaves a hole; more than two and this is not an argument list.
    if n as usize - words.len() > 2 { miss!("{what}: its stack arguments are words {words:?}"); }
    Ok(n as usize)
}

struct Header { time: u64, both: BTreeSet<u64> }

fn header(s: &Scan) -> R<Arc<Header>> {
    s.memo("_lx_message_header", || {
        let both: BTreeSet<u64> = s.funcs_referencing("message-time-text")?.into_iter().map(|f| f.0).collect();
        if both.len() != 2 { miss!("header_time_build: {} functions use \"message-time-text\", not 2", both.len()); }
        let mut sized = Vec::new();
        for &f in &both { sized.push((6 + stack_args(&s.lx_body(f, None)?, 24, "header_time_build")?, f)); }
        sized.sort();
        let ((short, _), (long, time)) = (sized[0], sized[1]);
        if short >= long || !(17..=20).contains(&long) { miss!("header_time_build: the two take {short} and {long} arguments"); }
        Ok(Header { time, both })
    })
}

/// The name producer and its argument count.
fn author(s: &Scan) -> R<Arc<(u64, usize)>> {
    s.memo("_lx_message_author", || {
        let both = &header(s)?.both;
        let mut common: Option<BTreeSet<u64>> = None;
        for &f in both {
            let calls: BTreeSet<u64> = s.lx_direct(&s.lx_body(f, None)?).into_iter().collect();
            common = Some(common.map_or(calls.clone(), |c| &c & &calls));
        }
        let mut hits = BTreeSet::new();
        for f in common.unwrap_or_default() {
            let callers: BTreeSet<u64> = s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|c| c.0).collect();
            if callers != *both || s.lx_fn(f).map(|r| r.0) != Some(f) { continue; }
            if takes_name(&s.lx_body(f, None)?) { hits.insert(f); }
        }
        let f = one(hits, "header_author_name (called by both header builders alone, takes the name)")?;
        let n = 6 + stack_args(&s.lx_body(f, None)?, 24, "header_author_name")?;
        if n > 16 { miss!("header_author_name {f:#x}: takes {n} arguments, more than the hook passes on"); }
        Ok((f, n))
    })
}

/// Whether argument 2 is an Arc<str> it releases: its text begins 0x10 in, its count goes down.
fn takes_name(ins: &[Ins]) -> bool {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
    head.iter().any(|x| x.mnemonic == "add" && x.op_str == "rsi, 0x10")
        && head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", rsi")).filter(|r| !r.contains('['))
            .any(|r| ins.iter().any(|x| x.mnemonic == "lock dec" && x.op_str == format!("qword ptr [{r}]")))
}

/// Where the colour's floats begin in argument 4, from its one use.
fn name_color(ins: &[Ins]) -> R<i64> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
    let kept = one(head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", rcx")).filter(|r| !r.contains('[')),
                   "header_name_color: argument 4's register")?;
    let mut hits = BTreeSet::new();
    for w in ins.windows(4) {
        let Some(m) = rmatch(&format!(r"(r\w+), \[{kept} \+ (\w+)\]$"), &w[0].op_str) else { continue };
        if w[0].mnemonic != "lea" || w[1].mnemonic != "cmp" || w[1].op_str != format!("byte ptr [{kept}], 0") { continue; }
        let Some(b) = rmatch(&format!(r"(r\w+), {}$", &m[1]), &w[2].op_str) else { continue };
        if w[2].mnemonic == "cmovne" && w[3].mnemonic == "movups" && w[3].op_str.ends_with(&format!(", xmmword ptr [{}]", &b[1])) {
            hits.insert(parse_int(&m[2]).unwrap());
        }
    }
    // Nothing else may read through the pointer: the hook's own colour stands in for all of it.
    let uses = ins.iter().filter(|x| x.op_str.contains(&format!("[{kept}]")) || x.op_str.contains(&format!("[{kept} "))).count();
    let at = one(hits, "header_name_color")?;
    if uses != 2 { miss!("header_name_color: argument 4 is read in {uses} places, not only where the colour is"); }
    Ok(at)
}

/// The reply preview's builder, reply_ref_id and reply_author_name_len.
fn reply_quote(s: &Scan) -> R<Arc<(u64, i64, i64)>> {
    s.memo("_lx_reply_quote", || {
        let (a, b) = (s.string_funcs("REPLY_QUOTE_MESSAGE_BLOC"), s.string_funcs("Original message was del"));
        let f = one(&a & &b, "reply_quote (uses both its texts)")?;
        let ins = s.lx_body(f, None)?;
        let n = 6 + stack_args(&ins, 24, "reply_quote")?;
        if n > 12 { miss!("reply_quote {f:#x}: takes {n} arguments, more than the hook passes on"); }
        let (id, len) = reply_offsets(&ins)?;
        Ok((f, id, len))
    })
}

/// (reply_ref_id, reply_author_name_len) from the reply preview's code. The id comes from the
/// message's reference, an optional box: `mov a, [msg + M]; test a, a; je; mov t, [a]; mov [rsp + S], t;
/// mov a, [a + 8]; mov [rsp + T], a`, and S and T are later copied side by side into the result. The
/// name is the pointer and length right before the result's two flag bytes.
fn reply_offsets(ins: &[Ins]) -> R<(i64, i64)> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(0)];
    let out = one(head.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", rdi")).filter(|r| !r.contains('[')),
                  "reply_quote: the result's register")?;
    // Copies from the stack into the result: {stack slot: offset in the result}.
    let mut copied: BTreeSet<(i64, i64)> = BTreeSet::new();
    for w in ins.windows(2) {
        let Some(l) = rmatch(r"(r\w+), qword ptr \[rsp \+ (0x[0-9a-f]+)\]$", &w[0].op_str) else { continue };
        let Some(d) = rmatch(&format!(r"qword ptr \[{out} \+ (\w+)\], {}$", &l[1]), &w[1].op_str) else { continue };
        if w[0].mnemonic == "mov" && w[1].mnemonic == "mov" { copied.insert((parse_int(&l[2]).unwrap(), parse_int(&d[1]).unwrap())); }
    }
    let to = |slot: i64| copied.iter().filter(|c| c.0 == slot).map(|c| c.1).collect::<BTreeSet<_>>();
    let mut ids = BTreeSet::new();
    for w in ins.windows(7) {
        if !(w.iter().enumerate().all(|(k, x)| matches!((k, x.mnemonic.as_str()), (1, "test") | (2, "je") | (0 | 3..=6, "mov")))) { continue; }
        let Some(m) = rmatch(r"(r\w+), qword ptr \[r\w+ \+ (0x[0-9a-f]{3})\]$", &w[0].op_str) else { continue };
        let a = &m[1];
        if w[1].op_str != format!("{a}, {a}") || w[5].op_str != format!("{a}, qword ptr [{a} + 8]") { continue; }
        let Some(t) = rmatch(&format!(r"(r\w+), qword ptr \[{a}\]$"), &w[3].op_str) else { continue };
        let slot = |x: &Ins, r: &str| rmatch(&format!(r"qword ptr \[rsp \+ (0x[0-9a-f]+)\], {r}$"), &x.op_str).and_then(|m| parse_int(&m[1]));
        let (Some(some), Some(id)) = (slot(&w[4], &t[1]), slot(&w[6], a)) else { continue };
        for d in to(id) { if to(some).contains(&(d - 8)) { ids.insert(d); } }
    }
    let id = one(ids, "reply_ref_id")?;
    let stores = |kind: &str| -> BTreeSet<i64> {
        ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rmatch(&format!(r"{kind} ptr \[{out} \+ (\w+)\], \w+$"), &x.op_str))
            .map(|m| parse_int(&m[1]).unwrap()).collect()
    };
    let (words, bytes) = (stores("qword"), stores("byte"));
    let len = one(words.iter().copied().filter(|&d| words.contains(&(d - 8)) && bytes.contains(&(d + 8)) && bytes.contains(&(d + 9))),
                  "reply_author_name_len")?;
    Ok((id, len))
}

fn relative_time(s: &Scan) -> R<u64> {
    let mut hits: Vec<BTreeSet<u64>> = Vec::new();
    let at = s.lx_scan(r"\xf2\x0f[\x59\x5e][\x05\x0d\x15\x1d\x25\x2d\x35\x3d]", Some(0x1000), None);
    for want in [146097.0f64, 4800.0] {
        hits.push(at.iter().filter(|(_, sites)| sites.iter().any(|&a| {
            let d = s.img.read(a + 4, 4);
            d.len() == 4 && f64::from_bits(s.qword((a as i64 + 8 + i32::from_le_bytes(d[..4].try_into().unwrap()) as i64) as u64)) == want
        })).map(|(&f, _)| f).collect());
    }
    let f = one(&hits[0] & &hits[1], "relative_time_bucket (days to months)")?;
    // bucket(out: rdi, seconds: xmm0, alt: esi) writes {unit 0..5, whether it counts, the count}.
    let ins = s.lx_body(f, None)?;
    let Some(out) = ins.iter().take(8).find_map(|x| x.op_str.strip_suffix(", rdi").filter(|_| x.mnemonic == "mov")) else {
        miss!("relative_time_bucket {f:#x}: does not keep its result pointer");
    };
    let has = |m: &str, o: String| ins.iter().any(|x| x.mnemonic == m && x.op_str == o);
    if !(0..=5).all(|u| u == 0 || u == 1 || has("mov", format!("qword ptr [{out}], {u}")))
        || !has("mov", format!("qword ptr [{out} + 8], 0")) || !has("mov", format!("rax, {out}")) || !has("test", "esi, esi".into())
        || !ins.iter().any(|x| x.mnemonic == "movsd" && x.op_str.starts_with(&format!("qword ptr [{out} + 0x10], xmm")))
    {
        miss!("relative_time_bucket {f:#x}: does not write {{unit, counts, count}}");
    }
    Ok(f)
}

/// The hover bar's render, hover_bar_extra_kinds and hover_bar_delete_only.
fn hover_bar(s: &Scan) -> R<Arc<(u64, i64, i64)>> {
    s.memo("_lx_hover_bar", || {
        let mut hits = Vec::new();
        for f in s.string_funcs("\u{8}msg-bar-") {
            if let Some((kinds, only)) = bar_fields(&s.lx_body(f, Some(0x200))?) { hits.push((f, kinds, only)); }
        }
        one(hits, "hover_bar_render (makes \"msg-bar-{id}\", hands a delete-only bar over)")
    })
}

/// (hover_bar_extra_kinds, hover_bar_delete_only) from the start of the bar's render, if it is that:
/// before anything is called, `cmp byte [rdi + D], 0; je` over a jump out, then the slice's bounds
/// `mov a, [bar + K]; mov b, [bar + K + 8]; add b, a`.
fn bar_fields(ins: &[Ins]) -> Option<(i64, i64)> {
    let ins = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let bar = ins.iter().filter(|x| x.mnemonic == "mov").find_map(|x| x.op_str.strip_suffix(", rdi").filter(|r| !r.contains('[')))?;
    let k = ins.iter().position(|x| x.mnemonic == "cmp")?;
    let only = rmatch(r"byte ptr \[rdi \+ (0x[0-9a-f]+)\], 0$", &ins[k].op_str).and_then(|m| parse_int(&m[1]))?;
    let next = ins.get(k + 1).filter(|x| x.mnemonic == "je").and_then(|x| parse_int(&x.op_str))? as u64;
    let after = ins.iter().position(|x| x.address == next)?;
    if ins[after - 1].mnemonic != "jmp" { return None; }
    let kinds = one(ins[after..].windows(3).filter_map(|w| {
        let a = rmatch(&format!(r"(r\w+), qword ptr \[{bar} \+ (\w+)\]$"), &w[0].op_str)?;
        let b = rmatch(&format!(r"(r\w+), qword ptr \[{bar} \+ (\w+)\]$"), &w[1].op_str)?;
        let (ka, kb) = (parse_int(&a[2])?, parse_int(&b[2])?);
        (w[0].mnemonic == "mov" && w[1].mnemonic == "mov" && w[2].mnemonic == "add" && w[2].op_str == format!("{}, {}", &b[1], &a[1]) && kb == ka + 8)
            .then_some(ka)
    }), "").ok()?;
    Some((kinds, only))
}

fn spoiler(s: &Scan) -> R<u64> {
    // `cmp r16, [entry - 8]`, the key's index; the entries are 0x10 bytes, right below their control bytes.
    let text = s.crate_location_funcs("discord-desktop-chat-timeline-view", "text.rs");
    let mut hits = BTreeSet::new();
    for &f in s.lx_scan(r"\x66[\x40-\x4f]?\x3b[\x40-\x7f]\xf8", Some(0x140), None).keys() {
        if !looks_up(&s.lx_body(f, None)?) { continue; }
        // A message's text asks it: directly, or through the small function that also knows when all are open.
        let mut from: BTreeSet<u64> = s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|c| c.0).collect();
        let via: BTreeSet<u64> = from.iter().filter(|&&c| s.lx_fn(c).is_some_and(|(b, e)| e - b <= 0x60))
            .flat_map(|&c| s.lx_callers(c)).filter_map(|c| s.lx_fn(c)).map(|c| c.0).collect();
        from.extend(via);
        if from.iter().any(|c| text.contains(c)) { hits.insert(f); }
    }
    one(hits, "spoiler_is_open (looks up a message id and an index for a message's text)")
}

/// Whether it is `contains(set: rdi, key: rsi) -> bool` of a hash set of {u64, u16}.
fn looks_up(ins: &[Ins]) -> bool {
    let has = |m: &str, re: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(re, &x.op_str).is_some());
    ins.first().is_some_and(|x| x.mnemonic == "cmp" && x.op_str == "qword ptr [rdi + 0x18], 0")   // no entries
        && has("pcmpeqb", ".")
        && has("mov", r"r\w+, qword ptr \[r\w+\]$") && has("movzx", r"\w+, word ptr \[r\w+ \+ 8\]$")
        && has("cmp", r"r\w+, qword ptr \[r\w+ - 0x10\]$") && has("cmp", r"\w+, word ptr \[r\w+ - 8\]$")
        && ins.iter().rev().take(2).any(|x| x.mnemonic == "mov" && rmatch(r"eax, e\w+$", &x.op_str).is_some())
}

/// Whether `x` loads the address of `text` (used by the finders next door too).
pub(super) fn points_at(s: &Scan, x: &Ins, text: &str) -> bool {
    rip_target(x).is_some_and(|v| *s.img.read(v, text.len() as u64) == *text.as_bytes())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// Instructions one byte apart, so a jump target is a line's index.
    pub fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.strip_prefix("lock ").map(|r| r.split_once(' ').map(|(m, o)| (format!("lock {m}"), o)).unwrap())
                .unwrap_or_else(|| l.split_once(' ').map(|(m, o)| (m.to_string(), o)).unwrap_or((l.to_string(), "")));
            Ins { address: i as u64, size: 1, mnemonic: m, op_str: o.into() }
        }).collect()
    }

    #[test]
    fn stack_arguments_are_counted_from_the_return_address() {
        // 0x100 + two registers + the return address: argument 7 is at 0x118
        let mut f = vec!["push rbp", "push rbx", "sub rsp, 0x100", "mov rax, qword ptr [rsp + 0x118]", "mov rcx, qword ptr [rsp + 0x120]",
                         "push qword ptr [rsp + 0x130]", "mov rcx, qword ptr [rsp + 0x138]", "call 0x1000", "add rsp, 8"];
        assert_eq!(stack_args(&code(&f), 24, "f").unwrap(), 2);   // not the two while something is pushed
        f.push("mov rcx, qword ptr [rsp + 0x130]");
        assert_eq!(stack_args(&code(&f), 24, "f").unwrap(), 4);   // argument 9 is never read
        f.push("mov rcx, qword ptr [rsp + 0x168]");
        assert!(stack_args(&code(&f), 24, "f").is_err());         // that is no argument list
    }

    const NAME: [&str; 12] = ["push rbx", "sub rsp, 0x100", "mov r13, rcx", "mov rbx, rsi", "add rsi, 0x10", "call 0x1000", "lock dec qword ptr [rbx]",
                              "lea rax, [r13 + 4]", "cmp byte ptr [r13], 0", "cmovne r12, rax", "movups xmm0, xmmword ptr [r12]", "ret"];

    #[test]
    fn the_name_and_its_colour_are_read_as_the_hook_writes_them() {
        assert!(takes_name(&code(&NAME)));
        assert_eq!(name_color(&code(&NAME)).unwrap(), 4);
        // another read through the colour's pointer: the hook's own would not have that field
        let more = [&NAME[..], &["mov eax, dword ptr [r13 + 0x14]"]].concat();
        assert!(name_color(&code(&more)).is_err());
        let not_released: Vec<&str> = NAME.iter().copied().filter(|l| !l.starts_with("lock")).collect();
        assert!(!takes_name(&code(&not_released)));
    }

    const REPLY: [&str; 25] = ["mov rbx, rdi", "call 0x1000", "mov rax, qword ptr [r14 + 0x218]", "test rax, rax", "je 0x9",
                               "mov rcx, qword ptr [rax]", "mov qword ptr [rsp + 0x78], rcx", "mov rax, qword ptr [rax + 8]", "mov qword ptr [rsp + 0x60], rax",
                               "mov qword ptr [rbx + 0x110], rbp", "mov rcx, qword ptr [rsp + 0xf8]", "mov qword ptr [rbx + 0x118], rcx",
                               "mov cl, byte ptr [rsp + 0x68]", "mov byte ptr [rbx + 0x120], cl", "mov cl, byte ptr [rsp + 0xe8]", "mov byte ptr [rbx + 0x121], cl",
                               "mov rcx, qword ptr [rsp + 0x78]", "mov qword ptr [rbx + 0x10], rcx", "mov rcx, qword ptr [rsp + 0x60]", "mov qword ptr [rbx + 0x18], rcx",
                               "mov rcx, qword ptr [rsp + 0x70]", "mov qword ptr [rbx + 0x20], rcx", "mov rax, rbx", "ret", "ud2"];

    #[test]
    fn the_reply_previews_fields_come_from_its_stores() {
        assert_eq!(reply_offsets(&code(&REPLY)).unwrap(), (0x18, 0x118));
        // the reference's two halves must land side by side
        let apart: Vec<&str> = REPLY.iter().map(|l| if *l == "mov qword ptr [rbx + 0x10], rcx" { "mov qword ptr [rbx + 0x40], rcx" } else { l }).collect();
        assert!(reply_offsets(&code(&apart)).is_err());
        let no_flags: Vec<&str> = REPLY.iter().map(|l| if l.contains("0x121") { "nop" } else { l }).collect();
        assert!(reply_offsets(&code(&no_flags)).is_err());
    }

    const BAR: [&str; 9] = ["push rbx", "mov rbx, rdi", "cmp byte ptr [rdi + 0x6c], 0", "je 0x5", "jmp 0x5000",
                            "mov rax, qword ptr [rbx + 0x20]", "mov rcx, qword ptr [rbx + 0x28]", "add rcx, rax", "call 0x1000"];

    #[test]
    fn the_hover_bar_hands_over_and_lists_a_slice() {
        assert_eq!(bar_fields(&code(&BAR)), Some((0x20, 0x6c)));
        let no_tail: Vec<&str> = BAR.iter().map(|l| if *l == "jmp 0x5000" { "nop" } else { l }).collect();
        assert_eq!(bar_fields(&code(&no_tail)), None);
        let not_bytes: Vec<&str> = BAR.iter().map(|l| if *l == "add rcx, rax" { "imul rcx, rcx, 0xf0" } else { l }).collect();
        assert_eq!(bar_fields(&code(&not_bytes)), None);
    }

    #[test]
    fn a_spoiler_lookup_compares_an_id_and_an_index() {
        let f = ["cmp qword ptr [rdi + 0x18], 0", "je 0x9", "pcmpeqb xmm3, xmm0", "mov rdi, qword ptr [rbx]", "movzx r8d, word ptr [rbx + 8]",
                 "cmp rdi, qword ptr [r11 - 0x10]", "cmp r8w, word ptr [r11 - 8]", "xor ecx, ecx", "nop", "mov eax, ecx", "ret"];
        assert!(looks_up(&code(&f)));
        let wide: Vec<&str> = f.iter().map(|l| if l.contains("- 8]") { "cmp r8d, dword ptr [r11 - 8]" } else { l }).collect();
        assert!(!looks_up(&code(&wide)));
    }
}
