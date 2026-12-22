//! Ports the sound and call finders (phxpatch.py): VolumeBooster's slider, NotificationVolume's players,
//! SecretRingToneEnabler and DisableCallIdle. Most are hooked or patched, so what the runtime counts on
//! (which arguments there are, the exact instructions it changes) is checked too.
use super::{by_pattern, callee, callees, callers, has, int0, is, jump_targets, last_run, naming, small};
use crate::dis::Ins;
use crate::finders::util::{hex, one, parse_int, rip_target, rmatch, tre, Miss, Scan, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "volume_to_slider_position" => slider_position(s),
        "volume_slider_call_ret" => slider_call_ret(s),
        "sound_play" => sound_play(s),
        "sound_send" => sound_send(s),
        "voice_sound_play" => voice_sound(s, "play", 12, 9),
        "voice_sound_loop" => voice_sound(s, "loop", 6, 5),
        "ringtone_secret_roll" => secret_roll(s),
        "voice_call_idle_check" => call_idle_check(s),
        _ => Err(Miss::Error(format!("the sounds group has no {name}"))),
    }
}

// ---------------------------------------------------------------- the user menu's volume slider

/// `_volume_items`: the user menu's volume items, which key themselves "user-volume".
fn volume_items(s: &Scan) -> R<BTreeSet<u64>> { naming(s, "user-volume") }

/// `sym_volume_to_slider_position`: the slider's curve: the small callee of a volume item that divides
/// by 6.0, multiplies by 20.0 and caps at 200.0.
fn slider_position(s: &Scan) -> R<u64> {
    let mut hits = BTreeSet::new();
    for item in volume_items(s)? {
        for t in callees(s, item)? {
            let Some((b, e)) = small(s, t, 0x100) else { continue };
            let ins = s.disasm(b, e)?;
            let by = |op: &str, n: f64| ins.iter().any(|x| x.mnemonic == op && rip_target(x).and_then(|t| s.img.bytes(t, 8)).is_some_and(|b| f64::from_le_bytes(b.try_into().unwrap()) == n));
            if by("divsd", 6.0) && by("mulsd", 20.0) && by("minsd", 200.0) { hits.insert(t); }
        }
    }
    if hits.len() != 1 { miss!("volume_to_slider_position: expected 1 volume curve, found {hits:x?}"); }
    Ok(hits.pop_first().unwrap())
}

/// `sym_volume_slider_call_ret`: where a volume item's slider_new(out, min 0, max 200, value) returns to,
/// in the item or something it calls.
fn slider_call_ret(s: &Scan) -> R<u64> {
    let slider = by_pattern(s, "slider_new")?;
    let mut funcs = volume_items(s)?;
    for item in funcs.clone() { funcs.extend(callees(s, item)?); }
    let mut hits = BTreeSet::new();
    for f in funcs {
        let Some((b, e)) = s.lx_fn(f).filter(|r| r.0 == f) else { continue };
        let ins = s.disasm(b, e)?;
        for (k, x) in ins.iter().enumerate().filter(|(_, x)| callee(x) == Some(slider)) {
            let before = &ins[k.saturating_sub(4)..k];
            let max = before.iter().any(|y| y.mnemonic == "movss" && y.op_str.starts_with("xmm2, dword ptr [rip")
                && rip_target(y).and_then(|t| s.img.bytes(t, 4)).is_some_and(|b| f32::from_le_bytes(b.try_into().unwrap()) == 200.0));
            if max && has(before, "xorps", |o| o == "xmm1, xmm1") { hits.insert(x.address + x.size as u64); }
        }
    }
    if hits.len() != 1 { miss!("volume_slider_call_ret: expected 1 slider_new(0, 200) call, found {hits:x?}"); }
    Ok(hits.pop_first().unwrap())
}

// ---------------------------------------------------------------- arguments on the stack

/// How [rbp + X] in a function maps to its caller's frame: the caller's [rsp + at] is [rbp + X] with
/// at = X + this. From the prologue: pushes, `sub rsp, N`, `lea rbp, [rsp + K]`.
fn frame_shift(ins: &[Ins]) -> Option<i64> {
    let (mut pushes, mut n) = (0, None);
    for x in ins.iter().take(16) {
        if x.mnemonic == "push" { pushes += 1; }
        else if x.mnemonic == "sub" && x.op_str.starts_with("rsp, 0x") { n = parse_int(&x.op_str[5..]); }
        else if let (Some(n), Some(k)) = (n, x.op_str.strip_prefix("rbp, [rsp + ").filter(|k| x.mnemonic == "lea" && k.starts_with("0x"))) {
            return Some(parse_int(k.trim_end_matches(']'))? - n - 8 * pushes - 8);
        }
    }
    None
}

/// The stack arguments (5: the first after rcx, rdx, r8, r9) one instruction reads through rbp.
fn slots_of(x: &Ins, shift: i64) -> impl Iterator<Item = i64> + '_ {
    tre(r"\[rbp \+ (0x[0-9a-f]+)\]").captures_iter(&x.op_str).map(|m| parse_int(&m[1]).unwrap() + shift).filter(|at| *at >= 0x20).map(|at| 5 + (at - 0x20) / 8).collect::<Vec<_>>().into_iter()
}

/// `_stack_arg_slots`: all of them, in a function; None without such a prologue.
fn stack_slots(ins: &[Ins]) -> Option<BTreeSet<i64>> {
    let shift = frame_shift(ins)?;
    Some(ins.iter().flat_map(|x| slots_of(x, shift)).collect())
}

/// `_reads_float_slot`: whether every read of the stack argument `slot` is a movss load.
fn reads_float_slot(ins: &[Ins], slot: i64) -> bool {
    let Some(shift) = frame_shift(ins) else { return false };
    if ins.iter().take(16).any(|x| slots_of(x, shift).any(|n| n == slot)) { return false; }
    let mut reads = ins.iter().filter(|x| slots_of(x, shift).any(|n| n == slot)).peekable();
    reads.peek().is_some() && reads.all(|x| x.mnemonic == "movss" && x.op_str.starts_with("xmm"))
}

/// A write to [rsp + at]: (at, bytes, what; None for a `setcc`).
fn stack_write(x: &Ins) -> Option<(i64, i64, Option<&str>)> {
    if matches!(x.mnemonic.as_str(), "cmp" | "test" | "bt") { return None; }
    let m = rmatch(r"(\w+) ptr \[rsp \+ (0x[0-9a-f]+|\d+)\](?:, (.+))?$", &x.op_str)?;
    let size = match &m[1] { "byte" => 1, "word" => 2, "dword" => 4, "qword" => 8, "xmmword" => 16, "ymmword" => 32, "zmmword" => 64, _ => return None };
    let what = m.get(3).map(|v| v.as_str());
    if what.is_none() && !x.mnemonic.starts_with("set") { return None; }
    Some((int0(&m[2])? as i64, size, what))
}

/// `_stack_float_ok`: whether the run before a call passes a float at [rsp + at] (a movss, or 0) and
/// nothing from [rsp + end] on.
fn passes_float(run: &[Ins], at: i64, end: i64) -> bool {
    let mut last = None;
    for x in run {
        let Some((a, size, Some(what))) = stack_write(x) else { continue };
        if a + size > end { return false; }
        if a < at + 8 && a + size > at { last = Some((x.mnemonic.as_str(), a, size, what)); }
    }
    last.is_some_and(|(op, a, size, what)| (a, size) == (at, 4) && ((op == "movss" && what.starts_with("xmm")) || (op, what) == ("mov", "0")))
}

// ---------------------------------------------------------------- the players

/// `_sound_play`: play(rcx, rdx, r8, volume: f32, play: u8, u64, u64, u8) posts a bundled sound to the
/// audio thread. Both the notification sound and the voice sounds call it. Every caller has to set the
/// volume and stack arguments 5 to 8 and none past them: a hook can then forward all eight as they are.
fn sound_play(s: &Scan) -> R<u64> {
    let r = s.memo("_sound_play", || {
        let called_by = |text: &str| -> R<BTreeSet<u64>> {
            let mut out = BTreeSet::new();
            for f in naming(s, text)? { out.extend(callees(s, f)?); }
            Ok(out)
        };
        let mut hits = Vec::new();
        for f in &called_by("notification sound: playing")? & &called_by("voice sound: off")? {
            let Some((b, e)) = small(s, f, 0x200) else { continue };
            let ins = s.disasm(b, e)?;
            let stores = has(&ins, "movss", |o| o.starts_with("dword ptr [") && o.ends_with("], xmm6"));
            if stores && has(&ins, "movaps", |o| o == "xmm6, xmm3") && has(&ins, "movabs", |o| o == "rax, 0x8000000000000001") { hits.push((f, stack_slots(&ins))); }
        }
        let (f, slots) = one(hits, "sound_play: the function both the notification and the voice sounds call to play")?;
        if slots != Some(BTreeSet::from([5, 6, 7, 8])) { miss!("sound_play: {f:#x} does not read exactly stack slots 5 to 8 ({slots:?})"); }
        for site in s.call_sites(f) {
            if !passes_play_arguments(&last_run(s, site)?) { miss!("sound_play: the call at {site:#x} does not pass a volume in xmm3 and stack slots 5 to 8"); }
        }
        Ok(f)
    })?;
    Ok(*r)
}

/// `_sound_play_caller_ok`: the run before a call sets xmm3 and the arguments at [rsp + 0x20] to
/// [rsp + 0x38] (u8, u64, u64, u8), nothing past them. The third is a tag's value: it may be missing
/// when the tag, the second, is the constant 0.
fn passes_play_arguments(run: &[Ins]) -> bool {
    let (mut volume, mut no_value, mut wrote) = (false, false, BTreeSet::new());
    for x in run {
        volume |= x.op_str.starts_with("xmm3, ") && matches!(x.mnemonic.as_str(), "movaps" | "movss");
        let Some((at, size, what)) = stack_write(x) else { continue };
        wrote.extend(at..at + size);
        if at < 0x30 && at + size > 0x28 { no_value = (x.mnemonic.as_str(), at, size, what) == ("mov", 0x28, 8, Some("0")); }
    }
    volume && wrote.iter().all(|b| *b < 0x40) && wrote.contains(&0x20) && wrote.contains(&0x38) && (0x28..0x30).all(|b| wrote.contains(&b))
        && (no_value || (0x30..0x38).all(|b| wrote.contains(&b)))
}

/// `_ring_command`: whether the run makes the ring's command in [rcx]: its tag 0x8000000000000000 at +0
/// and its volume, a float, at +0x18, with rcx left pointing at it.
fn makes_ring_command(run: &[Ins]) -> bool {
    let (mut tag, mut sets): (Option<&str>, BTreeMap<u64, (&str, Option<&str>)>) = (None, BTreeMap::new());
    for x in run {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        match dst { "rcx" | "ecx" | "cx" | "cl" => sets.clear(), "rax" | "eax" | "ax" | "al" => tag = Some(src).filter(|_| x.mnemonic == "movabs"), _ => {} }
        let Some(m) = rmatch(r"\w+ ptr \[rcx(?: \+ (0x[0-9a-f]+|\d+))?\]$", dst).filter(|_| !src.is_empty()) else { continue };
        sets.insert(m.get(1).and_then(|n| int0(n.as_str())).unwrap_or(0), (&x.mnemonic, if src == "rax" { tag } else { Some(src) }));
    }
    sets.get(&0) == Some(&("mov", Some("0x8000000000000000"))) && sets.get(&0x18).is_some_and(|v| v.0 == "movss" && v.1.is_some_and(|x| x.starts_with("xmm")))
}

/// `_sound_send`: send(cmd*) to the sound thread, what both the player and the incoming call's ring send
/// with. The ring must be the only one sending its command: the runtime scales that one's volume.
fn sound_send(s: &Scan) -> R<u64> {
    let ring = one(naming(s, "call_ringing_snow_halation")?, "sound_send: the call ring")?;
    let mut hits = Vec::new();
    for f in &callees(s, sound_play(s)?)? & &callees(s, ring)? {
        let mut sends = false;
        for c in s.call_sites(f) { sends |= s.func_of(c)?.0 == ring && makes_ring_command(&last_run(s, c)?); }
        if sends { hits.push(f); }
    }
    let f = one(hits, "sound_send: the function the player and the call ring both send with")?;
    for c in s.call_sites(f) {
        if s.func_of(c)?.0 == ring {
            if !makes_ring_command(&last_run(s, c)?) { miss!("sound_send: the ring sends something else too"); }
        } else if has(&s.lx_body(c, None)?, "movabs", |o| o.ends_with(", 0x8000000000000000")) { miss!("sound_send: the caller at {c:#x} may send the ring's command too"); }
    }
    let ins = s.lx_body(f, None)?;
    if !has(&ins[..ins.len().min(12)], "mov", |o| rmatch(r"qword ptr \[rbp \+ 0x[0-9a-f]+\], rcx$", o).is_some()) { miss!("sound_send: {f:#x} does not take the command in rcx"); }
    Ok(f)
}

/// `_voice_sounds`: the voice engine's bundled sounds, called only by the call sounds actor: one that
/// plays once (12 arguments, the volume the 9th) and one that loops (6, the volume the 5th). Python
/// finds the two together, so a build with only one of them has neither.
fn voice_sound(s: &Scan, kind: &str, arguments: i64, volume: i64) -> R<u64> {
    let sounds = s.memo("_voice_sounds", || {
        let actor = one(naming(s, "call sounds: the engine ended the ring")?, "voice_sounds: the call sounds actor")?;
        let mut out = BTreeMap::new();
        for (kind, last, slot) in [("play", 12, 9), ("loop", 6, 5)] {
            let mut hits = Vec::new();
            for f in callees(s, actor)? {
                let Some((b, e)) = small(s, f, 0x400) else { continue };
                if callers(s, f) != BTreeSet::from([actor]) { continue; }
                let ins = s.disasm(b, e)?;
                if stack_slots(&ins) != Some((5..=last).collect()) || !reads_float_slot(&ins, slot) { continue; }
                let mut ok = true;
                for c in s.call_sites(f) { ok &= passes_float(&last_run(s, c)?, 0x20 + 8 * (slot - 5), 0x20 + 8 * (last - 4)); }
                if ok { hits.push(f); }
            }
            out.insert((last, slot), one(hits, &format!("voice_sounds: the call sounds actor's {kind}"))?);
        }
        Ok(out)
    })?;
    sounds.get(&(arguments, volume)).copied().ok_or_else(|| Miss::Error(format!("voice_sounds: no {kind}")))
}

// ---------------------------------------------------------------- calls

/// `_ringtone_secret_roll`: where the function picking the incoming call's ring rolls for a secret one:
/// `random % 1000 == k` as an inverse of 125 multiplied and rotated, then `jae <the plain ring>`, which
/// the runtime patches, and one more random bit that picks the name. All of it has to be this.
fn secret_roll(s: &Scan) -> R<u64> {
    let what = "ringtone_secret_roll";
    let f = one((&naming(s, "call_ringing_beat")? & &naming(s, "call_ringing_snow_halation")?).into_iter(), "ringtone_secret_roll: the function picking the call ring")?;
    let ins = s.lx_body(f, None)?;
    const BEFORE: &[(&str, &str)] = &[("movabs", "rcx, 0x1cac083126e978d5"), ("imul", "rcx, rax"), ("movabs", "rdx, 0x1cac083126e978d1"), ("add", "rdx, rcx"), ("ror", "rdx, 3"), ("movabs", "rcx, 0x4189374bc6a7f0"), ("cmp", "rdx, rcx")];
    const AFTER: &[(&str, &str)] = &[("mov", "rcx, rax"), ("shr", "rcx, 0x20"), ("test", "rax, rax"), ("lea", "r14, [rcx + rcx*8 + 0x11]")];
    let same = |from: usize, want: &[(&str, &str)]| ins.get(from..from + want.len()).is_some_and(|w| w.iter().zip(want).all(|(x, w)| is(x, w.0, w.1)));
    let mut hits = Vec::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "jae" || !same(k + 1, &[("movabs", "rcx, 0x100000000"), ("and", "rax, rcx")]) { continue; }
        if k < 7 || !same(k - 7, BEFORE) || !same(k + 3, AFTER) { miss!("{what}: the code around {:#x} is not the known roll", x.address); }
        let picks = ins.get(k + 7..k + 11).filter(|p| s.img.bytes(x.address, 1) == Some(&[0x73]) && p[0].mnemonic == "lea" && p[1].mnemonic == "lea" && p[0].op_str.starts_with("rax, ")
            && p[1].op_str.starts_with("rbx, ") && is(&p[2], "cmove", "rbx, rax") && is(&p[3], "jmp", &x.op_str));
        let Some([beat, snow, ..]) = picks else { miss!("{what}: {:#x} does not pick between two names", x.address) };
        for (lea, name) in [(beat, "call_ringing_beat"), (snow, "call_ringing_snow_halation")] {
            if rip_target(lea).and_then(|t| s.img.bytes(t, name.len() as u64)) != Some(name.as_bytes()) { miss!("{what}: {:#x} is not {name}", lea.address); }
        }
        let targets = jump_targets(&ins);
        if ins[k - 6..k + 11].iter().any(|i| targets.contains(&i.address)) { miss!("{what}: something jumps into the roll"); }
        hits.push(x.address);
    }
    one(hits, "ringtone_secret_roll: the roll for a secret ringtone")
}

/// `_call_idle_check`: the call idle handler leaves an idle DM call only when the camp-in-dm
/// experiment's accessor answers 1: `call accessor; [nop;] cmp rax, 1; jne skip`. The symbol is that
/// cmp, whose number the runtime changes.
fn call_idle_check(s: &Scan) -> R<u64> {
    let what = "voice_call_idle_check";
    let accessor = one(naming(s, "CallIdleManager2026-10-camp-in-dm")?, "voice_call_idle_check: the camp-in-dm experiment's accessor")?;
    let mut checks = Vec::new();
    for h in naming(s, "call_idle_disconnect")? {
        let (b, e) = s.func_of(h)?;
        let ins = s.disasm(b, e)?;
        for k in (0..ins.len()).filter(|&k| callee(&ins[k]) == Some(accessor)) {
            let next: Vec<&Ins> = ins[k + 1..ins.len().min(k + 4)].iter().filter(|x| x.mnemonic != "nop").collect();
            let [cmp, jne, ..] = next[..] else { continue };
            if cmp.size != 4 || s.img.bytes(cmp.address, 4) != Some(b"\x48\x83\xf8\x01") || jne.mnemonic != "jne" { miss!("{what}: {} does not test the accessor's answer with `cmp rax, 1; jne`", hex(h)); }
            if parse_int(&jne.op_str).is_none_or(|t| !(b as i64..e as i64).contains(&t)) { miss!("{what}: {}'s jne leaves the function", hex(h)); }
            checks.push(cmp.address);
        }
    }
    one(checks, "voice_call_idle_check: the call idle handler's check of the camp-in-dm answer")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(code: &[(&str, &str)]) -> Vec<Ins> {
        code.iter().enumerate().map(|(k, c)| Ins { address: 0x1000 + 4 * k as u64, size: 4, mnemonic: c.0.into(), op_str: c.1.into() }).collect()
    }

    /// The four ways sound_play is called on 2.0.101989 come down to these.
    #[test]
    fn play_arguments() {
        let ok = [("movaps", "xmm3, xmm6"), ("sete", "byte ptr [rsp + 0x20]"), ("mov", "qword ptr [rsp + 0x28], 0"), ("mov", "byte ptr [rsp + 0x38], 0")];
        assert!(passes_play_arguments(&run(&ok)));
        assert!(!passes_play_arguments(&run(&ok[1..])), "no volume");
        let tagged: Vec<_> = ok.iter().map(|c| if c.1.contains("0x28") { ("mov", "qword ptr [rsp + 0x28], rax") } else { *c }).collect();
        assert!(!passes_play_arguments(&run(&tagged)), "a tag without its value");
        assert!(passes_play_arguments(&run(&[&tagged[..], &[("mov", "qword ptr [rsp + 0x30], rcx")]].concat())));
        assert!(!passes_play_arguments(&run(&[&ok[..], &[("mov", "qword ptr [rsp + 0x40], rcx")]].concat())), "a ninth argument");
    }

    #[test]
    fn a_float_on_the_stack() {
        assert!(passes_float(&run(&[("movss", "dword ptr [rsp + 0x40], xmm1")]), 0x40, 0x60));
        assert!(passes_float(&run(&[("mov", "dword ptr [rsp + 0x40], 0")]), 0x40, 0x60));
        assert!(!passes_float(&run(&[("mov", "dword ptr [rsp + 0x40], eax")]), 0x40, 0x60));
        assert!(!passes_float(&run(&[("movss", "dword ptr [rsp + 0x40], xmm1"), ("mov", "qword ptr [rsp + 0x60], rax")]), 0x40, 0x60));
    }

    #[test]
    fn the_rings_command() {
        let ring = [("lea", "rcx, [rsp + 0x30]"), ("movabs", "rax, 0x8000000000000000"), ("mov", "qword ptr [rcx], rax"), ("movss", "dword ptr [rcx + 0x18], xmm6")];
        assert!(makes_ring_command(&run(&ring)));
        assert!(!makes_ring_command(&run(&[&ring[..], &[("mov", "rcx, rdi")]].concat())), "rcx moved on");
        assert!(!makes_ring_command(&run(&ring[..3])), "no volume");
    }

    #[test]
    fn stack_arguments_from_the_prologue() {
        // 1 push, 0x40 bytes, rbp = rsp + 0x40: the return address is at [rbp + 8], argument 5 at [rbp + 0x30]
        let f = run(&[("push", "rbp"), ("sub", "rsp, 0x40"), ("lea", "rbp, [rsp + 0x40]"), ("movss", "xmm0, dword ptr [rbp + 0x30]"), ("mov", "rax, qword ptr [rbp + 0x38]")]);
        assert_eq!(stack_slots(&f), Some(BTreeSet::from([5, 6])));
        assert!(!reads_float_slot(&f, 5), "a read within the first 16 instructions does not count, as in Python");
        assert_eq!(stack_slots(&f[..2]), None);
    }
}
