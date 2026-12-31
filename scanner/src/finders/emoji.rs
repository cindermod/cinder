//! The ":" emoji autocomplete on Linux (runtime/plugins/favoriteEmojiFirst and noServerEmojis): no Python
//! finder there, cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - emoji_search(out, state, channel, text, len, filter, | then on the stack |, usage, table, 0, limit, .., ..):
//!     fills out, a Vec of 0x130-byte rows. The function in expressions/src/autocomplete.rs with one caller:
//!   - emoji_query(out, state, channel, text, len, limit, | .., ..) -> out, which hands it its own out, the
//!     channel and the limit, and afterwards only returns out.
//!   - emoji_rows_drop(first, count): what emoji_query's callers cut that Vec's rows with.
//!
//! What the runtime relies on is checked here: the limit (the tenth argument) is used once, to cut the
//! sorted matches, and 0 cuts nothing; a row's first word is 1 for a server's emoji and 0 for others, with
//! the emoji's id after it, and its drop frees a String at +0x10 (the name) and at +0x28 (the characters).
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

const ROW: &str = "0x130";

struct Found { query: u64, search: u64, drop: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let f = find(s)?;
    Ok(match name {
        "emoji_query" => f.query,
        "emoji_search" => f.search,
        "emoji_rows_drop" => f.drop,
        _ => return Err(Miss::Error(format!("emoji has no {name}"))),
    })
}

fn find(s: &Scan) -> R<Arc<Found>> {
    s.memo("_lx_emoji_autocomplete", || {
        let path = format!("{}crates/expressions/src\\autocomplete.rs", DESKTOP_SRC.strip_suffix("desktop/").unwrap_or(DESKTOP_SRC));
        let mut hits = BTreeSet::new();
        for search in s.location_funcs_any(&path) {
            let sites = s.lx_callers(search);
            let [site] = sites[..] else { continue };
            let Some((b, e)) = s.lx_fn(site).filter(|f| f.1 - f.0 <= 0x200) else { continue };
            if passes_on(&s.disasm(b, e)?, search) { hits.insert((b, search)); }
        }
        let (query, search) = one(hits, "emoji_query and emoji_search (expressions/src/autocomplete.rs)")?;

        let cut = limit_cut(&s.lx_body(search, None)?)?;
        if !zero_cuts_nothing(&s.lx_body(cut, Some(0x100))?) { miss!("emoji_search {search:#x}: its cut {cut:#x} does not skip a limit of 0"); }

        let mut drops = BTreeSet::new();
        for site in s.lx_callers(query) {
            let (b, e) = s.func_of(site)?;
            drops.extend(rows_cut(&s.disasm(b, e)?));
        }
        let drop = one(drops, "emoji_rows_drop (what emoji_query's callers cut its rows with)")?;
        let Some(row) = drops_rows(&s.lx_body(drop, None)?) else { miss!("emoji_rows_drop {drop:#x}: not a loop over rows of {ROW} bytes") };
        let freed = freed(&s.lx_body(row, None)?);
        if !(freed.contains(&0x10) && freed.contains(&0x28)) { miss!("an emoji row's drop {row:#x} frees {freed:x?}, not a String at +0x10 and at +0x28"); }
        let from: BTreeSet<(u64, u64)> = s.lx_callers(row).into_iter().filter_map(|c| s.lx_fn(c)).collect();
        for (b, e) in from {
            if builds_rows(&s.disasm(b, e)?) { return Ok(Found { query, search, drop }); }
        }
        miss!("no function builds an emoji row with its kind first and the emoji's id after it")
    })
}

fn target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

/// Whether `ins` is emoji_query: it keeps out and its limit in stack slots, gives `search` its out, its
/// channel (its third argument) and, third from the last of six words on the stack, the limit, and then
/// uses out only to return it.
fn passes_on(ins: &[Ins], search: u64) -> bool {
    let Some(at) = ins.iter().position(|x| target(x) == Some(search)) else { return false };
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call").unwrap_or(ins.len())];
    let kept = |reg: &str| head.iter().find_map(|x| rmatch(&format!(r"qword ptr \[rsp( \+ (0x[0-9a-f]+|\d))?\], {reg}$"), &x.op_str)
        .filter(|_| x.mnemonic == "mov").map(|m| m.get(2).map_or(0, |d| parse_int(d.as_str()).unwrap_or(-1))));
    let channel = head.iter().find_map(|x| rmatch(r"(r\w+), rdx$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string()));
    let (Some(out), Some(limit), Some(channel)) = (kept("rdi"), kept("r9"), channel) else { return false };
    let slot = |at: i64| if at == 0 { "[rsp]".to_string() } else if at < 10 { format!("[rsp + {at}]") } else { format!("[rsp + {at:#x}]") };
    // The six words, and the registers set before them.
    let pushes: Vec<usize> = (0..at).rev().take_while(|&k| ins[k].mnemonic != "call").filter(|&k| ins[k].mnemonic == "push").collect();
    if pushes.len() != 6 { return false; }
    let before = &ins[pushes[5].saturating_sub(12)..pushes[5]];
    let set = |op: String| before.iter().any(|x| x.mnemonic == "mov" && x.op_str == op);
    if !set(format!("rdi, qword ptr {}", slot(out))) || !set(format!("rdx, {channel}")) { return false; }
    // Words 12, 11, 10: the third pushed, two words after the slot's place moved.
    if ins[pushes[3]].op_str != format!("qword ptr {}", slot(limit + 0x10)) { return false; }
    // Afterwards: `add rsp, 0x30`, and out is only read into rax.
    let rest = &ins[at + 1..];
    if !rest.first().is_some_and(|x| x.mnemonic == "add" && x.op_str == "rsp, 0x30") { return false; }
    let end = rest.iter().position(|x| x.mnemonic == "ret").unwrap_or(rest.len());
    let uses: Vec<&Ins> = rest[..end].iter().filter(|x| x.op_str.contains(&slot(out))).collect();
    uses.len() == 1 && uses[0].mnemonic == "mov" && uses[0].op_str == format!("rax, qword ptr {}", slot(out))
}

/// The function that cuts the matches to emoji_search's tenth argument, which must be the one use of it:
/// `mov rsi, [limit]; call cut`.
fn limit_cut(ins: &[Ins]) -> R<u64> {
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "sub" && x.op_str.starts_with("rsp, ")).map_or(0, |k| k + 1)];
    let pushes = head.iter().filter(|x| x.mnemonic == "push").count() as i64;
    let Some(frame) = head.last().and_then(|x| parse_int(&x.op_str[5..])) else { miss!("emoji_search: no fixed frame to find the row limit in") };
    // The return address and arguments 7, 8 and 9 lie between the saved registers and the limit.
    let place = frame + 8 * pushes + 0x20;
    let (mut moved, mut uses) = (0, Vec::new());
    for (k, x) in ins.iter().enumerate().skip(head.len()) {
        if let Some(m) = rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str) {
            if parse_int(&m[1]) == Some(place + moved) { uses.push(k); }
        }
        match x.mnemonic.as_str() {
            "push" => moved += 8,
            "sub" if x.op_str.starts_with("rsp, ") => moved += parse_int(&x.op_str[5..]).unwrap_or(0),
            "add" if x.op_str.starts_with("rsp, ") => moved = (moved - parse_int(&x.op_str[5..]).unwrap_or(0)).max(0),
            _ => {}
        }
    }
    if let [k] = uses[..] {
        if ins[k].mnemonic == "mov" && ins[k].op_str == format!("rsi, qword ptr [rsp + {place:#x}]") {
            if let Some(t) = ins.get(k + 1).and_then(target) { return Ok(t); }
        }
    }
    miss!("emoji_search: the row limit (at rsp + {place:#x}) is not only the cut's count, used {} times", uses.len())
}

/// `mov r, rsi; ...; test r, r; je past`, with the call that drops the cut matches before `past`.
fn zero_cuts_nothing(ins: &[Ins]) -> bool {
    let Some(count) = ins.iter().take(12).find_map(|x| rmatch(r"(r\w+), rsi$", &x.op_str).filter(|_| x.mnemonic == "mov").map(|m| m[1].to_string())) else { return false };
    ins.windows(2).any(|w| {
        let past = parse_int(&w[1].op_str).unwrap_or(0) as u64;
        w[0].mnemonic == "test" && w[0].op_str == format!("{count}, {count}") && w[1].mnemonic == "je"
            && ins.iter().any(|c| c.mnemonic == "call" && w[1].address < c.address && c.address < past)
    })
}

/// The calls that cut a Vec of rows: `imul rdi, rax, 0x130; add rdi, [the Vec's rows]; ...; call drop`.
fn rows_cut(ins: &[Ins]) -> Vec<u64> {
    (0..ins.len()).filter(|&k| ins[k].mnemonic == "imul" && ins[k].op_str == format!("rdi, rax, {ROW}")).filter_map(|k| {
        let next = &ins[k + 1..ins.len().min(k + 5)];
        if !next.first().is_some_and(|x| x.mnemonic == "add" && rmatch(r"rdi, qword ptr \[rsp \+ (0x[0-9a-f]+|\d)\]$", &x.op_str).is_some()) { return None; }
        next.iter().find(|x| x.mnemonic == "call").and_then(target)
    }).collect()
}

/// What `drop(first, count)` drops each row with: nothing for a count of 0, else one call and one step of a
/// row at a time.
fn drops_rows(ins: &[Ins]) -> Option<u64> {
    let ins = &ins[..ins.iter().position(|x| x.mnemonic == "ret")?];
    let k = ins.iter().position(|x| x.mnemonic == "test" && x.op_str == "rsi, rsi")?;
    if ins.get(k + 1)?.mnemonic != "je" || ins[..k].iter().any(|x| x.mnemonic == "call") { return None; }
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call").collect();
    let [c] = calls[..] else { return None };
    let given = rmatch(r"rdi, (r\w+)$", &ins[c - 1].op_str)?[1].to_string();
    let step = ins.get(c + 1)?;
    (step.mnemonic == "add" && step.op_str == format!("{given}, {ROW}")).then(|| target(&ins[c])).flatten()
}

/// The offsets a row's drop frees something at without asking whether it is there.
fn freed(ins: &[Ins]) -> BTreeSet<i64> {
    let ins = &ins[..ins.iter().position(|x| x.mnemonic == "ret").unwrap_or(ins.len())];
    ins.windows(2).enumerate().filter(|(k, w)| w[1].mnemonic == "call" && (*k == 0 || ins[k - 1].mnemonic != "je")).filter_map(|(_, w)| {
        let m = match w[0].mnemonic.as_str() {
            "add" => rmatch(r"rdi, (0x[0-9a-f]+)$", &w[0].op_str),
            "lea" => rmatch(r"rdi, \[r\w+ \+ (0x[0-9a-f]+)\]$", &w[0].op_str),
            _ => None,
        }?;
        parse_int(&m[1])
    }).collect()
}

/// Whether `ins` makes a row on its stack for either kind and copies it whole: `mov [row], 1; mov [row + 8],
/// id`, elsewhere `mov [row], 0`, and `mov edx, 0x130` with `lea rsi, [row]`.
fn builds_rows(ins: &[Ins]) -> bool {
    let mov = |x: &Ins, op: &str| x.mnemonic == "mov" && x.op_str == op;
    ins.windows(2).any(|w| {
        let Some(m) = rmatch(r"qword ptr \[rsp \+ (0x[0-9a-f]+)\], 1$", &w[0].op_str).filter(|_| w[0].mnemonic == "mov") else { return false };
        let at = parse_int(&m[1]).unwrap_or(0);
        w[1].mnemonic == "mov" && rmatch(&format!(r"qword ptr \[rsp \+ {:#x}\], r\w+$", at + 8), &w[1].op_str).is_some()
            && ins.iter().any(|x| mov(x, &format!("qword ptr [rsp + {at:#x}], 0")))
            && (0..ins.len()).any(|k| mov(&ins[k], &format!("edx, {ROW}"))
                && ins[k..ins.len().min(k + 4)].iter().any(|x| x.mnemonic == "lea" && x.op_str == format!("rsi, [rsp + {at:#x}]")))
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

    /// Each line of `f` changed as `changes` says must make `is` false.
    fn refuses(f: &[&str], changes: &[(usize, &str)], is: impl Fn(&[Ins]) -> bool) {
        assert!(is(&code(f)), "the right one");
        for &(i, other) in changes {
            let mut g = f.to_vec();
            g[i] = other;
            assert!(!is(&code(&g)), "{other}");
        }
    }

    const QUERY: [&str; 18] = ["mov qword ptr [rsp + 8], r9", "mov r13, rdx", "mov qword ptr [rsp], rdi", "call 0x100", "mov rdi, qword ptr [rsp]",
                               "mov rdx, r13", "push rax", "push qword ptr [rsp + 0xa8]", "push qword ptr [rsp + 0x18]", "push 0", "push r10", "push rax",
                               "call 0x200", "add rsp, 0x30", "call 0x300", "mov rax, qword ptr [rsp]", "add rsp, 0x68", "ret"];

    #[test]
    fn the_query_passes_its_out_channel_and_limit_on() {
        refuses(&QUERY, &[(4, "mov rdi, rbx"), (5, "mov rdx, rcx"), (8, "push qword ptr [rsp + 0x20]"), (9, "nop"), (13, "add rsp, 0x38"),
                          (14, "mov rbx, qword ptr [rsp]"), (15, "mov rax, rbx")], |f| passes_on(f, 0x200));
        assert!(!passes_on(&code(&QUERY), 0x100));
    }

    const SEARCH: [&str; 8] = ["push rbp", "sub rsp, 0x100", "push rax", "mov rcx, qword ptr [rsp + 0x128]", "add rsp, 8", "mov rsi, qword ptr [rsp + 0x128]",
                               "call 0x500", "ret"];

    #[test]
    fn the_limit_is_only_the_cuts_count() {
        // frame 0x100, one saved register, and 0x20 up to the tenth argument; the read under the push is another word
        assert_eq!(limit_cut(&code(&SEARCH)), Ok(0x500));
        for (i, other) in [(3, "mov rcx, qword ptr [rsp + 0x130]"), (5, "mov rsi, qword ptr [rsp + 0x120]"), (5, "mov rdx, qword ptr [rsp + 0x128]"), (6, "nop")] {
            let mut f = SEARCH;
            f[i] = other;
            assert!(limit_cut(&code(&f)).is_err(), "{other}");
        }
    }

    #[test]
    fn a_limit_of_zero_must_cut_nothing() {
        refuses(&["mov rbx, rsi", "test rbx, rbx", "je 0x4", "call 0x100", "ret"],
                &[(0, "mov rbx, rdx"), (1, "test rax, rax"), (2, "je 0x3"), (2, "jne 0x4")], zero_cuts_nothing);
    }

    const DROP: [&str; 9] = ["test rsi, rsi", "je 0x8", "mov rbx, rdi", "mov rdi, rbx", "call 0x100", "add rbx, 0x130", "inc r15", "jne 0x3", "ret"];

    #[test]
    fn a_row_drop_steps_one_row_at_a_time() {
        refuses(&DROP, &[(0, "test rdx, rdx"), (1, "jne 0x8"), (5, "add rbx, 0x128"), (6, "call 0x100")], |f| drops_rows(f) == Some(0x100));
        let cut = ["imul rdi, rax, 0x130", "add rdi, qword ptr [rsp + 0x18]", "mov qword ptr [rsp + 0x20], rax", "call 0x100"];
        refuses(&cut, &[(0, "imul rdi, rax, 0x128"), (1, "add rdi, rcx")], |f| rows_cut(f) == [0x100]);
    }

    #[test]
    fn a_row_frees_its_two_strings_always() {
        let f = ["mov rbx, rdi", "add rdi, 0x10", "call 0x1", "cmp qword ptr [rbx + 0x40], -1", "je 0x7", "lea rdi, [rbx + 0x40]", "call 0x1",
                 "lea rdi, [rbx + 0x28]", "call 0x1", "ret", "lea rdi, [rbx + 0x90]", "call 0x1"];
        assert_eq!(freed(&code(&f)), BTreeSet::from([0x10, 0x28]));
    }

    #[test]
    fn a_row_starts_with_its_kind_and_the_emojis_id() {
        refuses(&["mov qword ptr [rsp + 0x100], 1", "mov qword ptr [rsp + 0x108], rbx", "mov edx, 0x130", "mov rdi, r15", "lea rsi, [rsp + 0x100]",
                  "mov qword ptr [rsp + 0x100], 0"],
                &[(0, "mov qword ptr [rsp + 0x100], 2"), (1, "mov qword ptr [rsp + 0x110], rbx"), (2, "mov edx, 0x128"), (4, "lea rsi, [rsp + 0x108]"),
                  (5, "mov qword ptr [rsp + 0x108], 0")], builds_rows);
    }
}
