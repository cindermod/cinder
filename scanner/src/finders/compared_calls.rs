//! More parts that stay off on a build nobody compared (runtime/core/compared_builds.h), around calls and sounds. Only
//! cinder-scan looks for them on Linux (LINUX_RUST_ONLY). Each is what the Windows symbol of the same name is (phxpatch.py).
//!
//!   voice_call_idle_check  the `cmp rax, 1` after the question whether an idle call stays: an instruction
//!   ringtone_secret_roll   the `jae` of the roll for a secret ringtone: an instruction
//!   sound_play             play(player.., sound (rdx), play (ecx), tag, value, kind (stack), volume (xmm0))
//!   sound_send             send(cmd (rdi)): every command to the audio thread; the ring's has its volume at +0x18
//!
//! Chains. Idle: "call_idle_disconnect" -> its call of the function asking "CallIdleManager"'s experiment.
//! Ring: the function naming both secret rings. Sounds: what the notification's and the voice sounds' functions both call
//! and what puts xmm0 into a Play command -> the function that it and the ring send their commands with.
use super::util::{hex, one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "voice_call_idle_check" => call_idle_check(s),
        "ringtone_secret_roll" => secret_roll(s),
        "sound_play" => Ok(sounds(s)?.0),
        "sound_send" => Ok(sounds(s)?.1),
        _ => Err(Miss::Error(format!("compared_calls has no {name}"))),
    }
}

fn op(x: &Ins, mnemonic: &str, ops: &str) -> bool { x.mnemonic == mnemonic && x.op_str == ops }
fn calls(x: &Ins, f: u64) -> bool { op(x, "call", &hex(f)) }

// ---- an idle call

fn call_idle_check(s: &Scan) -> R<u64> {
    let asks = one(s.string_funcs("CallIdleManager2026-10-camp-in-dm"), "voice_call_idle_check: the question whether an idle call stays")?;
    let mut checks = BTreeSet::new();
    for f in s.string_funcs("call_idle_disconnect") {
        let (b, e) = s.func_of(f)?;
        let ins = s.disasm(b, e)?;
        for k in (0..ins.len()).filter(|&k| calls(&ins[k], asks)) {
            let Some(at) = idle_check(&ins[k + 1..], b, e) else { miss!("voice_call_idle_check: {b:#x} does not test the answer with `cmp rax, 1; jne`") };
            checks.insert(at);
        }
    }
    one(checks, "voice_call_idle_check (the idle call's check of the answer)")
}

/// `cmp rax, 1` and a `jne` that stays in the function, right after the call.
fn idle_check(after: &[Ins], b: u64, e: u64) -> Option<u64> {
    let mut next = after.iter().filter(|x| x.mnemonic != "nop");
    let (cmp, jne) = (next.next()?, next.next()?);
    let to = (jne.mnemonic == "jne").then(|| parse_int(&jne.op_str)).flatten()? as u64;
    (op(cmp, "cmp", "rax, 1") && cmp.size == 4 && (b..e).contains(&to)).then_some(cmp.address)
}

// ---- the secret ring

const BEAT: &str = "call_ringing_beat";
const SNOW: &str = "call_ringing_snow_halation";

fn ring(s: &Scan) -> R<u64> {
    let snow = s.string_funcs(SNOW);
    one(s.string_funcs(BEAT).into_iter().filter(|f| snow.contains(f)), "the function picking the call ring")
}

fn secret_roll(s: &Scan) -> R<u64> {
    let ins = s.lx_body(ring(s)?, None)?;
    let (k, beat, snow) = one(rolls(&ins), "ringtone_secret_roll (one in 1000, and a bit for which)")?;
    for (at, name) in [(beat, BEAT), (snow, SNOW)] {
        if !s.strings(name).contains(&at) { miss!("ringtone_secret_roll: {at:#x} is not {name}") }
    }
    Ok(ins[k].address)
}

/// Where a roll's `jae` is in the code, and the two names it picks between. The runtime changes a byte of the `jae` and
/// one of the `and`, so all around them has to be exactly this, and nothing may jump into it.
fn rolls(ins: &[Ins]) -> BTreeSet<(usize, u64, u64)> {
    const BEFORE: [(&str, &str); 7] = [("movabs", "rcx, 0x1cac083126e978d5"), ("imul", "rcx, rax"), ("movabs", "rdx, 0x1cac083126e978d1"),
        ("add", "rdx, rcx"), ("ror", "rdx, 3"), ("movabs", "rcx, 0x4189374bc6a7f0"), ("cmp", "rdx, rcx")];
    const AFTER: [(&str, &str); 6] = [("movabs", "rcx, 0x100000000"), ("and", "rax, rcx"), ("mov", "rcx, rax"), ("shr", "rcx, 0x20"),
        ("test", "rax, rax"), ("lea", "r15, [rcx + rcx*8 + 0x11]")];
    let same = |code: &[Ins], want: &[(&str, &str)]| code.len() == want.len() && code.iter().zip(want).all(|(x, (m, o))| op(x, m, o));
    let targets: BTreeSet<&str> = ins.iter().filter(|x| x.mnemonic.starts_with('j')).map(|x| x.op_str.as_str()).collect();
    (7..ins.len().saturating_sub(10)).filter_map(|k| {
        if ins[k].mnemonic != "jae" || ins[k].size != 2 || !same(&ins[k - 7..k], &BEFORE) || !same(&ins[k + 1..k + 7], &AFTER) { return None; }
        let (beat, snow, pick, end) = (&ins[k + 7], &ins[k + 8], &ins[k + 9], &ins[k + 10]);
        let picks = beat.mnemonic == "lea" && beat.op_str.starts_with("rax, ") && snow.mnemonic == "lea" && snow.op_str.starts_with("r14, ")
            && op(pick, "cmove", "r14, rax") && op(end, "jmp", &ins[k].op_str);
        if !picks || ins[k - 6..k + 11].iter().any(|x| targets.contains(hex(x.address).as_str())) { return None; }
        Some((k, rip_target(beat)?, rip_target(snow)?))
    }).collect()
}

// ---- sounds

const RING: &str = "0x8000000000000000";
const PLAY: &str = "0x8000000000000001";
/// Each caller's code is read: more would take minutes.
const MOST_CALLERS: usize = 400;

fn sounds(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_sounds", || {
        let called = |fs: BTreeSet<u64>| -> R<BTreeSet<u64>> {
            let mut out = BTreeSet::new();
            for f in fs { out.extend(s.lx_direct(&s.lx_body(f, None)?)); }
            Ok(out)
        };
        let voice = called(s.string_funcs("voice sound: off"))?;
        let both = called(s.string_funcs("notification sound: playing"))?.into_iter().filter(|f| voice.contains(f));
        let small = |f: u64| s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x200).and_then(|(b, e)| s.disasm(b, e).ok()).unwrap_or_default();
        let play = one(both.filter(|&f| plays(&small(f))), "sound_play (what the notification and the voice sounds play with)")?;
        let run_to = |site: u64| -> R<Vec<Ins>> {
            let ins = s.lx_body(s.func_of(site)?.0, None)?;
            Ok(straight_run(&ins, site).to_vec())
        };
        for site in s.lx_callers(play) {
            if !passes_sound(&run_to(site)?) { miss!("sound_play: the call at {site:#x} does not pass a volume in xmm0 and one argument on the stack") }
        }
        let ring = ring(s)?;
        let mut sends = BTreeSet::new();
        let by_ring = called(BTreeSet::from([ring]))?;
        for f in s.lx_direct(&small(play)).into_iter().filter(|f| by_ring.contains(f)) {
            // Half the program may call it (one that frees memory). The one that sends commands has 16 callers.
            let sites = s.lx_callers(f);
            if sites.len() > MOST_CALLERS { continue; }
            let (mut rings, mut others) = (0, BTreeSet::new());
            for site in sites {
                let from = s.func_of(site)?.0;
                if from == ring { rings += usize::from(makes_ring(&run_to(site)?)); } else { others.insert(from); }
            }
            if rings != 1 { continue; }
            let mut alone = true;
            for from in others {
                if s.lx_body(from, None)?.iter().any(|x| x.mnemonic == "movabs" && x.op_str.ends_with(&format!(", {RING}"))) { alone = false; break; }
            }
            if alone { sends.insert(f); }
        }
        Ok((play, one(sends, "sound_send (the ring alone sends its command with it)")?))
    })
}

/// xmm0 goes into a Play command at +0x48, and only one argument is read from the stack.
fn plays(ins: &[Ins]) -> bool {
    let Some(kept) = ins.iter().find(|x| x.mnemonic == "movss").and_then(|x| rmatch(r"(dword ptr \[rsp \+ 0x[0-9a-f]+\]), xmm0$", &x.op_str)).map(|m| m[1].to_string()) else { return false };
    let order = [("movss", format!("xmm0, {kept}")), ("movss", "dword ptr [rdi + 0x48], xmm0".into()), ("movabs", format!("rax, {PLAY}")), ("mov", "qword ptr [rdi], rax".into())];
    let mut left = order.iter();
    let mut want = left.next();
    for x in ins { if want.is_some_and(|(m, o)| op(x, m, o)) { want = left.next(); } }
    want.is_none() && stack_args(ins) == Some(BTreeSet::from([0]))
}

/// Which arguments on the stack a function reads through rsp: 0 is the first. None without a known frame.
fn stack_args(ins: &[Ins]) -> Option<BTreeSet<i64>> {
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count();
    let frame = ins.get(pushes).filter(|x| x.mnemonic == "sub").and_then(|x| x.op_str.strip_prefix("rsp, ")).and_then(parse_int)?;
    let first = frame + 8 * pushes as i64 + 8;
    Some(ins.iter().filter_map(|x| {
        let m = super::util::tre(r"\[rsp \+ (0x[0-9a-f]+)\]").captures(&x.op_str)?;
        let at = parse_int(&m[1])? - first;
        (at >= 0).then_some(at / 8)
    }).collect())
}

/// The instructions that always run right before the one at `site`: after the last call, jump or jump target.
fn straight_run(ins: &[Ins], site: u64) -> &[Ins] {
    let Some(k) = ins.iter().position(|x| x.address == site) else { return &[] };
    let targets: BTreeSet<&str> = ins.iter().filter(|x| x.mnemonic.starts_with('j')).map(|x| x.op_str.as_str()).collect();
    if targets.contains(hex(site).as_str()) { return &[]; }
    let from = (0..k).rev().find_map(|i| {
        if ins[i].mnemonic == "call" || ins[i].mnemonic.starts_with('j') { return Some(i + 1); }
        targets.contains(hex(ins[i].address).as_str()).then_some(i)
    });
    &ins[from.unwrap_or(0)..k]
}

/// A call of sound_play sets the volume, the switch, the tag and the first argument on the stack, and none after it.
fn passes_sound(run: &[Ins]) -> bool {
    let sets = |p: &str| run.iter().any(|x| rmatch(p, &x.op_str).is_some());
    let past = run.iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with("qword ptr [rsp + 8], "));
    run.iter().any(|x| x.mnemonic.ends_with("ss") && x.op_str.starts_with("xmm0, ")) && run.iter().any(|x| op(x, "sete", "cl"))
        && sets(r"(r8d, r8d|r8, )") && sets(r"dword ptr \[rsp\], ") && !past
}

/// The ring's command, made right before it is sent: its tag, and the volume at +0x18.
fn makes_ring(run: &[Ins]) -> bool {
    run.iter().any(|x| op(x, "movabs", &format!("rax, {RING}"))) && run.iter().any(|x| op(x, "mov", "qword ptr [rdi], rax"))
        && run.iter().any(|x| x.mnemonic == "movss" && x.op_str.starts_with("dword ptr [rdi + 0x18], xmm"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made-up code: one instruction every 4 bytes from 0x1000.
    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(k, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: 0x1000 + 4 * k as u64, size: if m == "jae" { 2 } else { 4 }, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    fn with<'a>(lines: &[&'a str], k: usize, line: &'a str) -> Vec<Ins> {
        let mut l = lines.to_vec();
        l[k] = line;
        code(&l)
    }

    #[test]
    fn the_idle_answer_is_tested_at_once() {
        let good = ["nop", "cmp rax, 1", "jne 0x1100"];
        assert_eq!(idle_check(&code(&good), 0x1000, 0x1200), Some(0x1004));
        assert_eq!(idle_check(&code(&good), 0x1000, 0x1100), None);                      // leaves the function
        assert_eq!(idle_check(&with(&good, 1, "cmp rax, 2"), 0x1000, 0x1200), None);
        assert_eq!(idle_check(&with(&good, 2, "je 0x1100"), 0x1000, 0x1200), None);
    }

    #[test]
    fn the_roll_is_exactly_the_known_one() {
        let roll = ["movabs rcx, 0x1cac083126e978d5", "imul rcx, rax", "movabs rdx, 0x1cac083126e978d1", "add rdx, rcx", "ror rdx, 3",
            "movabs rcx, 0x4189374bc6a7f0", "cmp rdx, rcx", "jae 0x1100", "movabs rcx, 0x100000000", "and rax, rcx", "mov rcx, rax", "shr rcx, 0x20",
            "test rax, rax", "lea r15, [rcx + rcx*8 + 0x11]", "lea rax, [rip + 0x10]", "lea r14, [rip + 0x20]", "cmove r14, rax", "jmp 0x1100", "ret"];
        let found = rolls(&code(&roll));
        assert_eq!(found.iter().map(|r| r.0).collect::<Vec<_>>(), [7]);
        for (k, line) in [(4, "ror rdx, 2"), (9, "or rax, rcx"), (13, "lea r15, [rcx + rcx*8 + 0x12]"), (17, "jmp 0x1104"), (18, "jmp 0x1020")] {
            assert!(rolls(&with(&roll, k, line)).is_empty(), "{line}");                  // the last one jumps into the roll
        }
    }

    #[test]
    fn a_play_command_carries_the_volume() {
        let play = ["push rbx", "sub rsp, 0x20", "mov bl, byte ptr [rsp + 0x30]", "movss dword ptr [rsp + 0xc], xmm0", "call 0x2000",
            "movss xmm0, dword ptr [rsp + 0xc]", "movss dword ptr [rdi + 0x48], xmm0", "movabs rax, 0x8000000000000001", "mov qword ptr [rdi], rax"];
        assert!(plays(&code(&play)));
        assert!(!plays(&with(&play, 6, "movss dword ptr [rdi + 0x40], xmm0")));
        assert!(!plays(&with(&play, 7, "movabs rax, 0x8000000000000003")));
        assert!(!plays(&with(&play, 4, "mov rcx, qword ptr [rsp + 0x38]")));             // a second argument on the stack
    }

    #[test]
    fn a_sounds_arguments_are_set_right_before_it() {
        let call = ["call 0x2000", "xor ecx, ecx", "test rax, rax", "sete cl", "mov dword ptr [rsp], 0", "movss xmm0, dword ptr [rsp + 0xc]", "xor r8d, r8d", "call 0x3000"];
        let passes = |c: Vec<Ins>| passes_sound(straight_run(&c, 0x101c));
        assert!(passes(code(&call)));
        assert!(!passes(with(&call, 5, "movss xmm1, dword ptr [rsp + 0xc]")));
        assert!(!passes(with(&call, 4, "nop")));
        assert!(!passes(with(&call, 6, "call 0x2000")));                                 // it may change all of them
        assert!(!passes(with(&call, 1, "mov qword ptr [rsp + 8], rax")));                // a second argument on the stack
        assert!(!passes(with(&call, 0, "je 0x1018")));                                   // another way to the call
        let ring = ["movss dword ptr [rdi + 0x18], xmm1", "movabs rax, 0x8000000000000000", "mov qword ptr [rdi], rax"];
        assert!(makes_ring(&code(&ring)) && !makes_ring(&with(&ring, 1, "movabs rax, 0x8000000000000002")));
    }
}
