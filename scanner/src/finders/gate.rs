//! app_access_answer (core/app_access.h): where Discord's "No Access" page gets its answer. The same place as on Windows
//! (patcher/phxpatch.py app_access_gate), found the same way, followed link for link. Only cinder-scan looks for it on
//! Linux (LINUX_RUST_ONLY).
//!
//!   - the exposure log of one of the app-access experiments: a small function that names it, asks a wrapper (its one
//!     call), compares the answer with 2 (none) and ends in a jump to the logger;
//!   - the wrapper, a lock around the evaluator: its second call is the evaluator, which gets one argument;
//!   - the evaluator: points at the definition of one of the experiments, is called by the wrapper and by exactly one other
//!     function, and is reached in no other way;
//!   - that other function is the question "does this user have access?": `call evaluator; cmp al, 1; sete al`, and from
//!     there only its end. The address is that of the `sete al`.
//! Anything that doesn't fit exactly is refused, and the map is made without it: Discord's page then stays as it is. The
//! same code on 2.0.102204 and on Canary 2.0.102318, 2.0.102335 and 2.0.102344.
use super::util::{one, parse_int, rip_target, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;

/// patcher/phxpatch.py APP_ACCESS_EXPERIMENTS (patcher/tests/test_linux_access.py compares them).
pub const EXPERIMENTS: &[&str] = &[
    "2026-11-phoenix-app-access", "2026-12-phoenix-app-access", "2026-12-phoenix-app-access-desktop",
    "2027-01-phoenix-app-access", "2027-01-phoenix-app-access-desktop",
    "2027-02-phoenix-app-access", "2027-02-phoenix-app-access-desktop",
    "2027-03-phoenix-app-access", "2027-03-phoenix-app-access-desktop",
];
/// Most bytes the log and the wrapper may have, and the question.
const SMALL: u64 = 0x60;
const QUESTION_MAX: u64 = 0x40;
/// How near a definition the evaluator must point.
const NEAR: u64 = 0x40;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "app_access_answer" => answer(s),
        _ => Err(Miss::Error(format!("gate has no {name}"))),
    }
}

fn is(x: &Ins, mnemonic: &str, op: &str) -> bool { x.mnemonic == mnemonic && x.op_str == op }

/// Where a direct call or jump goes.
fn target(x: &Ins) -> Option<u64> {
    if !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

/// What the exposure log asks: its one call, when `ins` is one.
fn log_asks(ins: &[Ins]) -> Option<u64> {
    let calls: Vec<&Ins> = ins.iter().filter(|x| x.mnemonic == "call").collect();
    let [call] = calls[..] else { return None };
    (ins.last()?.mnemonic == "jmp" && ins.iter().any(|x| is(x, "cmp", "al, 2"))).then(|| target(call))?
}

/// The first instruction that may write the second to sixth argument (rsi, rdx, rcx, r8, r9), or that isn't plain enough to
/// say that it doesn't.
fn other_argument(ins: &[Ins]) -> Option<&Ins> {
    ins.iter().find(|x| {
        if x.mnemonic.starts_with('j') || matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "nop") { return false; }
        if !matches!(x.mnemonic.as_str(), "mov" | "movzx" | "lea" | "add" | "sub" | "xor" | "and" | "or" | "pop") { return true; }
        let to = x.op_str.split(',').next().unwrap_or("").trim();
        matches!(to, "rsi" | "esi" | "si" | "sil" | "rdx" | "edx" | "dx" | "dl" | "dh" | "rcx" | "ecx" | "cx" | "cl" | "ch")
            || ((to.starts_with("r8") || to.starts_with("r9")) && to.len() <= 3)
    })
}

/// The evaluator the wrapper `ins` calls: its second call, with one argument.
fn wrapper_asks(ins: &[Ins]) -> Result<u64, String> {
    let calls: Vec<usize> = (0..ins.len()).filter(|&i| ins[i].mnemonic == "call").collect();
    let (Some(&a), Some(&b)) = (calls.first(), calls.get(1)) else { return Err(format!("the wrapper makes {} calls", calls.len())) };
    let Some(e) = target(&ins[b]) else { return Err("the wrapper's second call is not a direct one".into()) };
    match other_argument(&ins[a + 1..b]) {
        Some(x) => Err(format!("the wrapper may give the evaluator more than one argument ({} {})", x.mnemonic, x.op_str)),
        None => Ok(e),
    }
}

/// The `sete al` of the question `ins`, which calls the evaluator at `call`.
fn question_answers(ins: &[Ins], call: u64) -> Result<u64, String> {
    let Some(k) = ins.iter().position(|x| x.address == call) else { return Err("the call is no instruction of the question".into()) };
    if ins.iter().filter(|x| x.mnemonic == "call").count() != 1 { return Err("the question makes another call".into()); }
    if let Some(x) = other_argument(&ins[..k]) {
        return Err(format!("the question may give the evaluator more than one argument ({} {})", x.mnemonic, x.op_str));
    }
    let end = ins.get(k + 3..).unwrap_or(&[]);
    if end.is_empty() || !is(&ins[k + 1], "cmp", "al, 1") || !is(&ins[k + 2], "sete", "al") || ins[k + 2].size != 3
        || end.last().is_none_or(|x| x.mnemonic != "ret")
        || !end.iter().all(|x| matches!(x.mnemonic.as_str(), "pop" | "ret") || (x.mnemonic == "add" && x.op_str.starts_with("rsp, "))) {
        return Err("the question doesn't end in `call; cmp al, 1; sete al; ret`".into());
    }
    // its first checks go past the answer, never into it
    if ins[..k].iter().any(|x| x.mnemonic.starts_with('j') && !target(x).is_some_and(|t| end.iter().any(|y| y.address == t))) {
        return Err("a check of the question doesn't go to its end".into());
    }
    Ok(ins[k + 2].address)
}

/// Where the experiments' definitions are: their names as (pointer, length), and the pointers to those.
fn definitions(s: &Scan) -> BTreeSet<u64> {
    let mut out = BTreeSet::new();
    for name in EXPERIMENTS {
        for at in s.strings(name) {
            out.extend(s.qword_hits(at).into_iter().filter(|&p| s.qword(p + 8) == name.len() as u64));
        }
    }
    let to: Vec<u64> = out.iter().flat_map(|&p| s.qword_hits(p)).collect();
    out.extend(to);
    out
}

/// What reaches the function b..e other than by a call: a jump, its address in the code, or a pointer to it.
fn other_ways_in(s: &Scan, b: u64, e: u64) -> R<Option<String>> {
    let outside = |at: &u64| !(b..e).contains(at);
    if let Some(at) = s.rel32_sites(0xE9, b).into_iter().find(outside) { return Ok(Some(format!("a jump at {at:#x}"))); }
    if let Some(at) = s.refs(b).first() { return Ok(Some(format!("its address in the code at {at:#x}"))); }
    if let Some(at) = s.qword_hits(b).first() { return Ok(Some(format!("a pointer at {at:#x}"))); }
    // jcc rel32, and the short jumps of the functions next to it (two bytes alone would match by chance)
    let (text, t0) = (s.img.text_bytes(), s.img.text.0);
    let far = crate::image::sweep(s.img.pool(), text.len().saturating_sub(5), |r| {
        memchr::memchr_iter(0x0F, &text[r.clone()]).map(|i| r.start + i).filter(|&i| text[i + 1] & 0xF0 == 0x80).filter_map(|i| {
            let rel = i32::from_le_bytes(text[i + 2..i + 6].try_into().ok()?) as i64;
            let at = t0 + i as u64;
            (at as i64 + 6 + rel == b as i64).then_some(at)
        }).collect()
    });
    if let Some(at) = far.into_iter().find(outside) { return Ok(Some(format!("a jump at {at:#x}"))); }
    let mut near = BTreeSet::new();
    for at in b.saturating_sub(0x90)..b + 0x90 {
        if let Some(f) = s.lx_fn(at).filter(|f| f.0 != b) { near.insert(f); }
    }
    for (fb, fe) in near {
        if let Some(x) = s.disasm(fb, fe)?.iter().find(|x| x.mnemonic.starts_with('j') && target(x) == Some(b)) {
            return Ok(Some(format!("a jump at {:#x}", x.address)));
        }
    }
    Ok(None)
}

fn answer(s: &Scan) -> R<u64> {
    let fits = |r: Result<u64, String>| r.map_err(|why| Miss::Error(format!("app access: {why}")));
    let named: BTreeSet<u64> = EXPERIMENTS.iter().flat_map(|n| s.strings(n)).collect();
    if named.is_empty() { return Err(Miss::Absent("app access: no app-access experiment in this build".into())); }
    let mut logs = BTreeSet::new();
    for site in named.iter().flat_map(|&at| s.refs(at)) {
        let Some((b, e)) = s.lx_fn(site) else { continue };
        if e - b > SMALL { continue; }
        if let Some(w) = log_asks(&s.disasm(b, e)?) { logs.insert((b, w)); }
    }
    let (_, wrapper) = one(logs, "app access: exposure logs of the experiments")?;
    let (wb, we) = s.func_of(wrapper)?;
    if wb != wrapper || we - wb > SMALL { miss!("app access: the log's call {wrapper:#x} isn't a small function of its own"); }
    let eval = fits(wrapper_asks(&s.disasm(wb, we)?))?;
    let (eb, ee) = s.func_of(eval)?;
    if eb != eval { miss!("app access: evaluator {eval:#x} isn't the start of a function"); }
    let defs = definitions(s);
    if !s.disasm(eb, ee)?.iter().filter_map(rip_target).any(|t| defs.iter().any(|&d| t.abs_diff(d) <= NEAR)) {
        miss!("app access: evaluator {eval:#x} doesn't point at an experiment's definition");
    }
    let sites = s.lx_callers(eval);
    let others: Vec<u64> = sites.iter().copied().filter(|c| !(wb..we).contains(c)).collect();
    let (2, [call]) = (sites.len(), &others[..]) else {
        miss!("app access: evaluator {eval:#x} has {} callers, expected the wrapper and one more", sites.len());
    };
    let (qb, qe) = s.func_of(*call)?;
    if qe - qb > QUESTION_MAX { miss!("app access: the evaluator's other caller {qb:#x} has {:#x} bytes, more than a question", qe - qb); }
    let at = fits(question_answers(&s.disasm(qb, qe)?, *call))?;
    if let Some(way) = other_ways_in(s, eb, ee)? { miss!("app access: evaluator {eval:#x} is used in another way, too ({way})"); }
    Ok(at)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2.0.102204's.
    const LOG: &str = "push rbx; mov rbx, rdi; lea rsi, [rip + 0x45a1546]; call 0x16bde42b; cmp al, 2; jne 0x1006; pop rbx; ret ; \
        movzx ecx, al; lea rsi, [rip - 0x10b63163]; mov edx, 0x1a; mov rdi, rbx; pop rbx; jmp 0x17d5b100";
    const WRAPPER: &str = "push rbx; sub rsp, 0x20; mov rdx, rsi; mov rsi, rdi; mov rbx, rsp; mov rdi, rbx; call 0x17d2c170; \
        mov rdi, qword ptr [rbx]; add rdi, 0x10; call 0x16c71cb2; mov ebx, eax; mov rdi, rsp; call 0x16bfa764; mov eax, ebx; \
        add rsp, 0x20; pop rbx; ret ";
    const QUESTION: &str = "mov al, 2; cmp dword ptr [rdi + 0x3870], 2; je 0x1024; cmp qword ptr [rdi + 0xbbe0], -1; je 0x1024; \
        cmp byte ptr [rdi + 0xd45], 0; jne 0x1024; push rax; call 0x16c71cb2; cmp al, 1; sete al; add rsp, 8; ret ";
    const CALL: u64 = 0x1000 + 8 * 3;

    /// Three bytes each, from 0x1000.
    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(i, l)| {
            let (m, o) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: 0x1000 + 3 * i as u64, size: 3, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    fn question(from: &str, to: &str) -> Vec<Ins> {
        assert!(QUESTION.contains(from), "{from}");
        ins(&QUESTION.replacen(from, to, 1))
    }

    #[test]
    fn follows_the_log_and_the_wrapper() {
        assert_eq!(log_asks(&ins(LOG)), Some(0x16bde42b));
        assert_eq!(log_asks(&ins(&LOG.replace("al, 2", "al, 1"))), None);
        assert_eq!(log_asks(&ins(&LOG.replace("pop rbx; ret", "call 0x1000; ret"))), None);
        assert_eq!(log_asks(&ins(&LOG.replace("jmp 0x17d5b100", "ret "))), None);
        assert_eq!(wrapper_asks(&ins(WRAPPER)), Ok(0x16c71cb2));
        for more in ["mov esi, 1", "lea rdx, [rsp + 8]", "xor ecx, ecx", "mov r8d, eax", "pop r9", "cdq "] {
            assert!(wrapper_asks(&ins(&WRAPPER.replace("add rdi, 0x10", more))).is_err(), "{more}");
        }
        assert!(wrapper_asks(&ins(&WRAPPER.replace("call 0x16c71cb2", "call rax"))).is_err());
        assert!(wrapper_asks(&ins("push rax; call 0x1000; ret ")).is_err());
    }

    #[test]
    fn takes_the_question_and_nothing_like_it() {
        assert_eq!(question_answers(&question("", ""), CALL), Ok(0x1000 + 10 * 3));
        for (from, to) in [
            ("cmp al, 1", "cmp al, 2"),
            ("sete al", "setne al"),
            ("sete al", "sete cl"),
            ("sete al; add rsp, 8", "sete al; not al"),
            ("add rsp, 8", "add rax, 8"),
            ("push rax", "mov esi, 1"),                // a second argument: it may answer for other experiments, too
            ("push rax", "call 0x2000"),
            ("je 0x1024", "je 0x101e"),                // into the answer
            ("je 0x1024", "je 0x2000"),
            ("; ret ", "; jmp 0x2000"),
        ] {
            assert!(question_answers(&question(from, to), CALL).is_err(), "{from} -> {to}");
        }
        assert!(question_answers(&question("", ""), CALL + 1).is_err());
        assert!(question_answers(&ins("call 0x16c71cb2; cmp al, 1; sete al"), 0x1000).is_err());
    }
}
