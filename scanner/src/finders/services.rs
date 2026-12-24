//! What Cinder's plugins change in Phoenix's own services: experiments, the idle timer, the call
//! idle check, Spotify's auto pause, sounds, the ring, the unread counts and the tray icon. Only
//! cinder-scan looks for them on Linux (LINUX_RUST_ONLY); phxpatch.py's Windows finders of the same
//! names say more about what each one is. Arguments as there, in System V order. Each finder checks
//! the code its runtime side relies on, since the runtime has no list of compared builds here.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "experiment_eval_bool" => experiment_eval(s)?,
        "voice_call_idle_check" => call_idle_check(s)?,
        "spotify_auto_pause_poll" => spotify(s)?.0,
        "tray_icon_load" => tray(s)?,
        "ringtone_secret_roll" => secret_roll(s)?,
        "sound_play" => player(s)?.play,
        "sound_send" => player(s)?.send,
        "voice_sound_play" => voice_sounds(s)?.0,
        "voice_sound_loop" => voice_sounds(s)?.1,
        "pending_friends_row" => pending(s)?.row,
        "pending_home_total" => pending(s)?.total,
        "message_requests_count" => pending(s)?.requests,
        "idle_timer_poll" => idle_timer(s)?.0,
        _ => return Err(Miss::Error(format!("services has no {name}"))),
    })
}

pub fn spotify_fields(s: &Scan) -> R<Fields> { Ok(vec![("spotify_poll_state".into(), spotify(s)?.1)]) }
pub fn idle_fields(s: &Scan) -> R<Fields> { Ok(vec![("idle_timer_ms".into(), idle_timer(s)?.1)]) }

fn is(x: &Ins, m: &str, o: &str) -> bool { x.mnemonic == m && x.op_str == o }

/// The register an early `mov R, <arg>` keeps an argument in.
fn kept(ins: &[Ins], arg: &str) -> Option<String> {
    ins.iter().take(24).filter(|x| x.mnemonic == "mov")
        .find_map(|x| x.op_str.strip_suffix(&format!(", {arg}")).filter(|r| rmatch(r"r(bx|bp|1[2-5])$", r).is_some()).map(str::to_string))
}

/// The string `text` where it is used with its length, and the instructions of the one function there.
fn string_fn(s: &Scan, text: &str) -> R<(u64, Arc<Vec<Ins>>)> {
    let f = one(s.string_funcs(text), &format!("the function naming \"{text}\""))?;
    Ok((f, s.memo(&format!("services body {f:#x}"), || s.lx_body(f, None))?))
}

fn names(s: &Scan, x: &Ins, text: &str) -> bool {
    x.mnemonic == "lea" && rip_target(x).is_some_and(|t| s.strings(text).contains(&t))
}

/// The functions that call `f`; None when a call to it is outside any function.
fn callers(s: &Scan, f: u64) -> Option<BTreeSet<u64>> { s.lx_callers(f).into_iter().map(|c| s.lx_fn(c).map(|f| f.0)).collect() }

fn call_target(s: &Scan, x: &Ins) -> Option<u64> { s.lx_direct(std::slice::from_ref(x)).first().copied() }

// ---- experiments (core/experiments.cpp) ----

/// phxpatch's EXPERIMENT_OVERRIDES: each must be read through the evaluator.
const OVERRIDES: &[&str] = &["2026-11-media-picture-in-picture"];

/// eval(ctx, def, key, track) -> bool: def kept in R, `test ecx, ecx` (log the exposure?), the
/// values slice [R]/[R + 8], the held-out list [R + 0x20]/[R + 0x28], the default byte [R + 0x38].
fn is_eval(ins: &[Ins]) -> bool {
    let Some(r) = kept(&ins[..ins.len().min(12)], "rsi") else { return false };
    let reads = |at: &str| ins.iter().any(|x| x.op_str.contains(&format!("ptr [{r}{at}]")) && !x.op_str.starts_with("qword ptr"));
    let byte = |at: &str| ins.iter().any(|x| x.mnemonic.starts_with("mov") && x.op_str.ends_with(&format!("byte ptr [{r}{at}]")));
    let default = byte(" + 0x38")
        || ins.windows(2).any(|w| is(&w[0], "add", &format!("{r}, 0x38")) && w[1].op_str.ends_with(&format!("byte ptr [{r}]")));
    ins.iter().any(|x| is(x, "test", "ecx, ecx") || is(x, "test", "cl, cl"))
        && reads("") && reads(" + 8") && reads(" + 0x20") && reads(" + 0x28") && default
}

/// The definition a call's second argument is: the last write of rsi before ins[k] is `lea rsi, [D]`.
fn def_before(ins: &[Ins]) -> Option<u64> {
    let call = ins.len().checked_sub(1)?;
    for x in ins[call.saturating_sub(12)..call].iter().rev() {
        if matches!(x.mnemonic.as_str(), "call" | "ret" | "jmp") { return None; }
        if rmatch(r"(rsi|esi|si|sil)(,|$)", &x.op_str).is_some() && !matches!(x.mnemonic.as_str(), "cmp" | "test" | "push") {
            return if x.mnemonic == "lea" { rip_target(x) } else { None };
        }
    }
    None
}

/// The name of an experiment definition (name and length at +0x10/+0x18), a date-shaped id.
fn def_name(s: &Scan, def: u64) -> Option<String> {
    let (p, n) = (s.qword(def + 0x10), s.qword(def + 0x18));
    if !(11..=100).contains(&n) || p == 0 { return None; }
    let raw = s.img.read(p, n);
    let text = std::str::from_utf8(&raw).ok()?;
    rmatch(r"20\d\d-\d\d-[a-z0-9][a-z0-9-]*$", text).map(|_| text.to_string())
}

fn experiment_eval(s: &Scan) -> R<u64> {
    let mut found = BTreeSet::new();
    for name in OVERRIDES {
        let mut calls = BTreeSet::new();
        for st in s.strings(name) {
            for at in s.qword_hits(st) {
                if at < 0x10 || def_name(s, at - 0x10).as_deref() != Some(*name) { continue; }
                for site in s.refs(at - 0x10) {
                    let Some((_, e)) = s.lx_fn(site) else { continue };
                    let ins = s.disasm(site, e.min(site + 0x60))?;
                    if !ins.first().is_some_and(|x| x.mnemonic == "lea" && x.op_str.starts_with("rsi, ")) { continue; }
                    let Some(k) = ins.iter().position(|x| x.mnemonic == "call") else { continue };
                    if def_before(&ins[..=k]) == Some(at - 0x10) { if let Some(t) = call_target(s, &ins[k]) { calls.insert(t); } }
                }
            }
        }
        found.insert(one(calls, &format!("experiment_eval_bool (what {name} is read with)"))?);
    }
    let f = one(found, "experiment_eval_bool")?;
    let ins = s.lx_body(f, Some(0x200))?;
    if !is_eval(&ins) { miss!("experiment_eval_bool: {f:#x} does not read a definition as the evaluator does"); }
    // a definition's fields are what the hook reads: 20 or more others must come through it too
    let mut defs = BTreeSet::new();
    for site in s.call_sites(f) {
        let Some((b, _)) = s.lx_fn(site) else { continue };
        let from = site.saturating_sub(0x40).max(b);
        // (decoding from the middle of an instruction falls in step within a few bytes)
        let ins: Vec<Ins> = s.disasm(from, site + 6)?.into_iter().take_while(|x| x.address <= site).collect();
        if ins.last().is_none_or(|x| x.mnemonic != "call") { continue; }
        if let Some(d) = def_before(&ins) { if let Some(n) = def_name(s, d) { defs.insert(n); } }
        if defs.len() >= 20 { return Ok(f); }
    }
    miss!("experiment_eval_bool: {f:#x} gets only {} experiment definitions", defs.len())
}

// ---- DisableCallIdle ----

/// The `cmp rax, 1; jne <the normal end>` after the "camp in DM" experiment's accessor, in the
/// call idle manager's handler; what leaves the call lies between the two and is not run then.
fn call_idle_check(s: &Scan) -> R<u64> {
    let (f, ins) = string_fn(s, "call_idle_disconnect")?;
    let camp = s.string_funcs("2026-10-camp-in-dm");
    let mut hits = BTreeSet::new();
    for w in ins.windows(3) {
        if w[0].mnemonic != "call" || !call_target(s, &w[0]).is_some_and(|t| camp.contains(&t)) { continue; }
        let to = parse_int(&w[2].op_str).unwrap_or(0) as u64;
        if !is(&w[1], "cmp", "rax, 1") || w[1].size != 4 || w[2].mnemonic != "jne" { miss!("voice_call_idle_check: {f:#x} tests the experiment in another way"); }
        if ins.iter().any(|x| names(s, x, "call_idle_disconnect") && x.address > w[2].address && x.address < to) { hits.insert(w[1].address); }
    }
    one(hits, "voice_call_idle_check")
}

// ---- SpotifyCrack ----

/// The state byte an async poll dispatches on: `movzx eax, byte ptr [rdi + S]`, then its table's `jmp rax`.
fn poll_state(ins: &[Ins]) -> Option<i64> {
    let k = ins.iter().take(16).position(|x| x.mnemonic == "movzx" && x.op_str.starts_with("eax, byte ptr [rdi + "))?;
    let at = parse_int(ins[k].op_str.strip_prefix("eax, byte ptr [rdi + ")?.strip_suffix(']')?)?;
    ins[k + 1..].iter().take(6).any(|x| is(x, "jmp", "rax")).then_some(at)
}

fn spotify(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("services spotify", || {
        let pause = s.string_funcs("/me/player/pause");
        let f = one(s.string_funcs("spotify: auto pause").intersection(&pause).copied(), "spotify_auto_pause_poll")?;
        match poll_state(&s.lx_body(f, None)?) {
            Some(at) if at > 0 && at < 0x4000 => Ok((f, at)),
            _ => miss!("spotify_auto_pause_poll: {f:#x} does not start on a state byte"),
        }
    })
}

// ---- NoSystemBadge ----

const TRAY: [&str; 6] = ["tray.png", "tray-unread.png", "tray-connected.png", "tray-speaking.png", "tray-muted.png", "tray-deafened.png"];

fn rsp_slot(op: &str) -> Option<i64> {
    let m = rmatch(r"\w+ ptr \[rsp( \+ ((?:0x)?[0-9a-f]+))?\]$", op)?;
    Some(m.get(2).map_or(0, |d| parse_int(d.as_str()).unwrap_or(0)))
}

/// The slot base a loader picks its (name, length) pair from by the state byte in sil, its only use
/// of that register: `movzx eax, sil; shl eax, 4; movups xmm0, [rsp + rax + BASE]`.
fn tray_pick(ins: &[Ins]) -> Option<(usize, i64)> {
    let rsi = |x: &Ins| rmatch(r"(.*\W)?(rsi|esi|si|sil)(\W|$)", &x.op_str).is_some();
    let k = ins.iter().position(rsi)?;
    if !is(&ins[k], "movzx", "eax, sil") || !is(ins.get(k + 1)?, "shl", "eax, 4") { return None; }
    let m = rmatch(r"xmm\d+, xmmword ptr \[rsp \+ rax( \+ ((?:0x)?[0-9a-f]+))?\]$", &ins.get(k + 2)?.op_str)?;
    // the next use of the register writes it (whole), so the state is not looked at again
    let next = ins[k + 1..].iter().find(|x| rsi(x))?;
    if rmatch(r"(rsi|esi), (.*)$", &next.op_str).is_none_or(|m| rmatch(r"(.*\W)?(rsi|esi|si|sil)(\W|$)", &m[2]).is_some())
        || !matches!(next.mnemonic.as_str(), "lea" | "mov" | "xor") { return None; }
    Some((k, m.get(2).map_or(0, |d| parse_int(d.as_str()).unwrap_or(0))))
}

fn tray(s: &Scan) -> R<u64> {
    let mut fs = s.string_funcs(TRAY[0]);
    for n in &TRAY[1..] { let g = s.string_funcs(n); fs.retain(|f| g.contains(f)); }
    let f = one(fs, "tray_icon_load")?;
    let ins = s.lx_body(f, None)?;
    let Some((k, base)) = tray_pick(&ins) else { miss!("tray_icon_load: {f:#x} does not pick its file by sil") };
    let at = |i: usize| -> bool {
        ins[..k].windows(2).any(|w| names(s, &w[0], TRAY[i]) && w[1].mnemonic == "mov"
            && w[1].op_str.split_once(", ").is_some_and(|(to, r)| rsp_slot(to) == Some(base + 16 * i as i64) && w[0].op_str.starts_with(&format!("{r},"))))
    };
    if !(0..TRAY.len()).all(at) { miss!("tray_icon_load: {f:#x} keeps its files in another order"); }
    Ok(f)
}

// ---- SecretRingToneEnabler ----

/// The roll's `jae`, `movabs rcx, 1 << 32`, `and rax, rcx`, with the bit's two uses after it: the
/// 15 bytes the plugin checks and changes two of.
const ROLL: [u8; 15] = [0x73, 0x4c, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8];

fn is_roll(ins: &[Ins]) -> bool {
    // after the 3: the length 17 + 9 * bit, and the beat's name when the bit is 0
    ins.len() >= 9 && ins[0].mnemonic == "jae" && ins[1].op_str == "rcx, 0x100000000" && is(&ins[2], "and", "rax, rcx")
        && ins[3..9].iter().any(|x| is(x, "shr", "rcx, 0x20")) && ins[3..9].iter().any(|x| is(x, "test", "rax, rax"))
        && ins[3..9].iter().any(|x| x.mnemonic == "lea" && rmatch(r"r\w+, \[rcx \+ rcx\*8 \+ 0x11\]$", &x.op_str).is_some())
        && ins[3..].iter().take(8).any(|x| x.mnemonic == "cmove")
}

fn ring(s: &Scan) -> R<(u64, Arc<Vec<Ins>>)> { string_fn(s, "call_ringing_snow_halation") }

fn secret_roll(s: &Scan) -> R<u64> {
    let (_, ins) = ring(s)?;
    let hits: Vec<usize> = (0..ins.len()).filter(|&k| is_roll(&ins[k..ins.len().min(k + 12)])).collect();
    let k = one(hits, "ringtone_secret_roll")?;
    let at = ins[k].address;
    if s.img.read(at, ROLL.len() as u64)[..] != ROLL { miss!("ringtone_secret_roll: {at:#x} is encoded in another way"); }
    let after = &ins[k + 3..ins.len().min(k + 11)];
    if !names(s, after.iter().find(|x| x.mnemonic == "lea" && x.op_str.starts_with("rax, [rip")).unwrap_or(&after[0]), "call_ringing_beat") {
        miss!("ringtone_secret_roll: {at:#x} does not pick between the two secret rings");
    }
    Ok(at)
}

// ---- NotificationVolume ----

struct Player { play: u64, send: u64 }

/// Whether the function takes one float, in xmm0: it is saved before anything else is done with it.
fn takes_float(ins: &[Ins]) -> bool {
    let first = |r: &str| ins.iter().take(40).find(|x| x.op_str.contains(r));
    first("xmm0").is_some_and(|x| x.mnemonic == "movss" && rmatch(r"dword ptr \[rsp( \+ (?:0x)?[0-9a-f]+)?\], xmm0$", &x.op_str).is_some())
        && first("xmm1").is_none_or(|x| x.op_str.starts_with("xmm1,") || x.mnemonic.starts_with("movups"))
}

/// The instructions that set up the call ins[k], nearest first: back to the previous call or 24.
fn setup(ins: &[Ins], k: usize) -> impl Iterator<Item = &Ins> {
    ins[k.saturating_sub(24)..k].iter().rev().take_while(|x| x.mnemonic != "call")
}

/// Whether the call ins[k] is given a float: xmm0's last write before it is one (or a zero).
fn gives_float(ins: &[Ins], k: usize) -> bool {
    setup(ins, k).find(|x| x.op_str.starts_with("xmm0,"))
        .is_some_and(|x| matches!(x.mnemonic.as_str(), "movss" | "minss") || is(x, "xorps", "xmm0, xmm0"))
}

/// Whether the call ins[k] posts a command with `tag` in [rdi]: `movabs R, tag; mov [rdi], R`.
fn posts(ins: &[Ins], k: usize, tag: &str) -> bool {
    let reg = setup(ins, k).find(|x| x.mnemonic == "movabs" && x.op_str.ends_with(&format!(", {tag}"))).and_then(|x| x.op_str.split(',').next());
    reg.is_some_and(|r| setup(ins, k).any(|x| is(x, "mov", &format!("qword ptr [rdi], {r}"))))
}

const RING_TAG: &str = "0x8000000000000000";
const PLAY_TAG: &str = "0x8000000000000001";

/// How many arguments a function has on the stack: up to the last slot above its frame it loads.
fn stack_args(ins: &[Ins]) -> usize {
    let mut frame = 8i64;
    let mut at = 0;
    for (k, x) in ins.iter().enumerate().take(12) {
        if x.mnemonic == "push" { frame += 8; }
        else if x.mnemonic == "sub" && x.op_str.starts_with("rsp, ") { frame += parse_int(&x.op_str[5..]).unwrap_or(0); at = k; break; }
    }
    // (before the function's own first push or sub after its frame, which would move rsp)
    ins[at + 1..].iter().take_while(|x| x.mnemonic != "push" && !(x.mnemonic == "sub" && x.op_str.starts_with("rsp")))
        .filter_map(|x| rmatch(r"\w+, \w+ ptr \[rsp \+ ((?:0x)?[0-9a-f]+)\]$", &x.op_str).and_then(|m| parse_int(&m[1])))
        .filter(|&d| d >= frame && d < frame + 0x80).max().map_or(0, |d| ((d - frame) / 8 + 1) as usize)
}

fn player(s: &Scan) -> R<Arc<Player>> {
    s.memo("services player", || {
        // the player, called by the notification player and the voice sounds, posts a Play command
        let (_, notification) = string_fn(s, "notification sound: playing")?;
        let (_, voice) = string_fn(s, "voice sound: off")?;
        let (ring_at, ring) = ring(s)?;
        let both: BTreeSet<u64> = s.lx_direct(&notification).into_iter().filter(|t| s.lx_direct(&voice).contains(t)).collect();
        let sends: BTreeSet<u64> = (0..ring.len()).filter(|&k| ring[k].mnemonic == "call" && posts(&ring, k, RING_TAG))
            .filter(|&k| setup(&ring, k).any(|x| x.mnemonic == "movss" && x.op_str.starts_with("dword ptr [rdi + 0x18], xmm")))
            .filter_map(|k| call_target(s, &ring[k])).collect();
        let send = one(sends, "sound_send (what the call ring posts its command with)")?;
        let mut plays = BTreeSet::new();
        for t in both {
            if s.lx_fn(t).is_none_or(|(b, e)| b != t || e - b > 0x200) { continue; }
            let ins = s.lx_body(t, None)?;
            if takes_float(&ins) && (0..ins.len()).any(|k| call_target(s, &ins[k]) == Some(send) && posts(&ins, k, PLAY_TAG)) { plays.insert(t); }
        }
        let play = one(plays, "sound_play")?;
        for c in s.call_sites(play) {
            let Some((b, _)) = s.lx_fn(c) else { miss!("sound_play: called from outside a function at {c:#x}") };
            let ins = s.lx_body(b, None)?;
            let Some(k) = ins.iter().position(|x| x.address == c) else { miss!("sound_play: no call at {c:#x}") };
            if !gives_float(&ins, k) { miss!("sound_play: the call at {c:#x} passes no volume"); }
        }
        // only the ring may send the ring's tag: its volume is scaled by it
        let Some(senders) = callers(s, send) else { miss!("sound_send: called from outside a function") };
        for c in senders {
            if c == ring_at { continue; }
            let ins = s.lx_body(c, None)?;
            if (0..ins.len()).any(|k| call_target(s, &ins[k]) == Some(send) && posts(&ins, k, RING_TAG)) { miss!("sound_send: {c:#x} sends the ring's command too"); }
        }
        Ok(Player { play, send })
    })
}

/// (once, looped)
fn voice_sounds(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("services voice sounds", || {
        // the voice engine's bundled sounds: only the call sounds actor plays them, both through the
        // same engine call: once (12 arguments, 5 of them on the stack) or looped (6, none there).
        // The fetched sounds (soundboard, entrance sounds) have a function of 11, left alone.
        let (actor_at, actor) = string_fn(s, "call sounds: the engine ended the ring")?;
        let mut kinds: BTreeMap<usize, Vec<(u64, BTreeSet<u64>)>> = BTreeMap::new();
        for t in s.lx_direct(&actor).into_iter().collect::<BTreeSet<_>>() {
            if s.lx_fn(t).is_none_or(|(b, e)| b != t || e - b > 0x400) { continue; }
            let ins = s.lx_body(t, None)?;
            if !takes_float(&ins) || callers(s, t) != Some(BTreeSet::from([actor_at])) { continue; }
            if !(0..actor.len()).filter(|&k| call_target(s, &actor[k]) == Some(t)).all(|k| gives_float(&actor, k)) { continue; }
            let floats = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && gives_float(&ins, k)).filter_map(|k| call_target(s, &ins[k])).collect();
            kinds.entry(stack_args(&ins)).or_default().push((t, floats));
        }
        let mut pairs = BTreeSet::new();
        for (p, pe) in kinds.get(&5).into_iter().flatten() {
            for (l, le) in kinds.get(&0).into_iter().flatten() {
                if pe.len() == 1 && pe == le { pairs.insert((*p, *l)); }
            }
        }
        one(pairs, "voice_sound_play and voice_sound_loop")
    })
}

// ---- NoPendingCount ----

struct Pending { row: u64, total: u64, requests: u64 }

/// The calls of a small function that adds two counts off its stack and saturates the sum to u32.
fn sum_calls(s: &Scan, ins: &[Ins]) -> Option<Vec<u64>> {
    let adds = ins.iter().any(|x| x.mnemonic == "add" && rmatch(r"r\w+, qword ptr \[rsp \+ ", &x.op_str).is_some());
    let top = ins.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with(", 0xffffffff"));
    (adds && top && ins.iter().any(|x| x.mnemonic == "cmovae")).then(|| s.lx_direct(ins))
}

/// Whether the total adds the message requests' low half, saturated: `add eax, R; .. cmov..`.
fn adds_requests(ins: &[Ins]) -> bool {
    let Some(k) = ins.iter().rposition(|x| x.mnemonic == "call") else { return false };
    let after = &ins[k + 1..];
    after.iter().position(|x| x.mnemonic == "add" && x.op_str.starts_with("eax, ")).is_some_and(|a| after[a..].iter().any(|x| x.mnemonic == "cmovb"))
}

fn pending(s: &Scan) -> R<Arc<Pending>> {
    s.memo("services pending", || {
        let small = |f: u64| -> R<Option<Vec<Ins>>> {
            Ok(match s.lx_fn(f) { Some((b, e)) if b == f && e - b <= 0x80 => Some(s.lx_body(f, None)?), _ => None })
        };
        let callees = |text: &str| -> R<BTreeSet<u64>> {
            let mut out = BTreeSet::new();
            for f in s.string_funcs(text) { out.extend(s.lx_direct(&s.lx_body(f, None)?)); }
            Ok(out)
        };
        let mut rows = BTreeSet::new();
        for f in callees("dm-friends-link")? {
            let Some(ins) = small(f)? else { continue };
            if let Some(c) = sum_calls(s, &ins) { if c.len() == 2 && c[0] != c[1] { rows.insert((f, c[0], c[1])); } }
        }
        let (row, a, b) = one(rows, "pending_friends_row (a sum of two counts the Friends row shows)")?;
        let shown = callees("dm-message-requests-link")?;
        let mut totals = BTreeSet::new();
        for f in callers(s, a).unwrap_or_default() {
            let Some(ins) = small(f)? else { continue };
            let Some(c) = sum_calls(s, &ins) else { continue };
            if c.len() == 3 && c[..2] == [a, b] && shown.contains(&c[2]) && adds_requests(&ins) { totals.insert((f, c[2])); }
        }
        let (total, requests) = one(totals, "pending_home_total")?;
        Ok(Pending { row, total, requests })
    })
}

// ---- CustomIdle ----

const PRESENCE: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/client/src\\ops\\presence.rs";
const TEN_MINUTES: &str = ", 0x927c0";

/// A function that boxes and spawns a future: (its vtable, its size, the future's offset the second
/// argument is stored at). `mov [rsp + X], rsi; .. lea rsi, [rsp + Y]; mov edx, N; .. lea R, [VTABLE]`.
fn spawn(ins: &[Ins]) -> Option<(u64, i64, i64)> {
    let writes_rsi = |x: &Ins| rmatch(r"(rsi|esi),", &x.op_str).is_some() && !matches!(x.mnemonic.as_str(), "cmp" | "test");
    let end = ins.iter().position(writes_rsi)?;
    let x = one(ins[..end].iter().filter(|x| x.mnemonic == "mov").filter_map(|x| rsp_slot(x.op_str.strip_suffix(", rsi")?)), "").ok()?;
    let k = ins.iter().position(|x| x.mnemonic == "lea" && x.op_str.starts_with("rsi, [rsp"))?;
    let y = rmatch(r"rsi, \[rsp( \+ ((?:0x)?[0-9a-f]+))?\]$", &ins[k].op_str)?.get(2).map_or(0, |d| parse_int(d.as_str()).unwrap_or(0));
    let n = ins[k + 1..].iter().take(3).find_map(|x| (x.mnemonic == "mov").then(|| x.op_str.strip_prefix("edx, ").and_then(parse_int)).flatten())?;
    let vt = ins[k + 1..].iter().take(8).find(|x| x.mnemonic == "lea" && x.op_str.contains("[rip")).and_then(rip_target)?;
    (x >= y && x - y < n && (x - y) % 8 == 0).then_some((vt, n, x - y))
}

/// Whether a poll takes the field at `off` as the timeout: read through self into a stack slot,
/// which the time since the last input is then compared with (`cmp elapsed, slot; adc state, 1`:
/// 1 idle, 2 active), and caps the AFK timeout (seconds * 1000) at the ten minutes.
fn polls_with(ins: &[Ins], off: i64) -> bool {
    let Some(me) = kept(ins, "rdi") else { return false };
    let field = if off == 0 { format!("qword ptr [{me}]") } else { format!("qword ptr [{me} + {off:#x}]") };
    let Some(c) = ins.windows(2).position(|w| w[0].mnemonic == "cmp" && w[0].op_str.contains(", qword ptr [rsp") && w[1].mnemonic == "adc" && w[1].op_str.ends_with(", 1")) else { return false };
    let Some(slot) = ins[c].op_str.split_once(", ").and_then(|(_, o)| rsp_slot(o)) else { return false };
    // the slot's last write before the compare, and what its register held
    let Some(w) = ins[..c].iter().rposition(|x| x.mnemonic == "mov" && x.op_str.split_once(", ").is_some_and(|(to, _)| to.starts_with("qword") && rsp_slot(to) == Some(slot))) else { return false };
    let reg = ins[w].op_str.rsplit(", ").next().unwrap_or("");
    let load = ins[..w].iter().rev().take(8).find(|x| x.op_str.starts_with(&format!("{reg},")) && !matches!(x.mnemonic.as_str(), "cmp" | "test"));
    load.is_some_and(|x| is(x, "mov", &format!("{reg}, {field}")))
        && ins.iter().any(|x| x.op_str.ends_with(TEN_MINUTES)) && ins.iter().any(|x| x.mnemonic == "imul" && x.op_str.ends_with(", 0x3e8"))
}

fn idle_timer(s: &Scan) -> R<Arc<(u64, i64)>> {
    s.memo("services idle timer", || {
        let mut found = BTreeSet::new();
        let mut tried = BTreeSet::new();
        for f in s.location_funcs_any(PRESENCE) {
            let ins = s.lx_body(f, None)?;
            if !ins.iter().any(|x| x.op_str.ends_with(TEN_MINUTES)) { continue; }
            for g in s.lx_direct(&ins) {
                if !tried.insert(g) || s.lx_fn(g).is_none_or(|(b, e)| b != g || e - b > 0x300) { continue; }
                let Some((vt, n, off)) = spawn(&s.lx_body(g, None)?) else { continue };
                // {drop, size, align, poll}
                if s.qword(vt + 8) as i64 != n || s.qword(vt + 16) != 8 { continue; }
                let poll = s.qword(vt + 24);
                if s.lx_fn(poll).is_none_or(|(b, _)| b != poll) || !polls_with(&s.lx_body(poll, None)?, off) { continue; }
                if s.refs(vt).iter().any(|&r| s.lx_fn(r).is_none_or(|(b, _)| b != g)) { miss!("idle_timer_poll: the timer {vt:#x} is spawned elsewhere too"); }
                found.insert((poll, off));
            }
        }
        one(found, "idle_timer_poll")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::finders::util::asm;

    // 2.0.102170's, cut to what matters

    #[test]
    fn the_evaluator_reads_a_definition() {
        let eval = "push rbx; mov rbx, rsi; test ecx, ecx; je 0x1; mov rsi, qword ptr [rbx + 0x10]; mov rdx, qword ptr [rbx + 0x18]; \
            mov rcx, qword ptr [rbx + 0x20]; mov rax, qword ptr [rbx + 0x28]; cmp rdx, qword ptr [rbx + 8]; mov rax, qword ptr [rbx]; \
            movzx eax, byte ptr [rbx + 0x38]; ret ";
        assert!(is_eval(&asm(eval)));
        assert!(is_eval(&asm(&eval.replace("movzx eax, byte ptr [rbx + 0x38]", "add rbx, 0x38; movzx eax, byte ptr [rbx]"))));
        for (a, b) in [("[rbx + 0x20]", "[rbx + 0x40]"), ("test ecx, ecx", "test edx, edx"), ("byte ptr [rbx + 0x38]", "byte ptr [rbx + 0x39]"), ("rbx, rsi", "rbx, rdx")] {
            assert!(!is_eval(&asm(&eval.replace(a, b))), "{a}");
        }
    }

    #[test]
    fn a_definition_is_the_second_argument() {
        let ins = asm("lea rsi, [rip + 0x100]; mov rdx, rbx; mov ecx, 1; call 0x5000");
        assert_eq!(def_before(&ins), Some(0x1101));
        assert_eq!(def_before(&asm("lea rsi, [rip + 0x100]; mov rsi, rbx; call 0x5000")), None);
        assert_eq!(def_before(&asm("lea rsi, [rip + 0x100]; call 0x1; mov rdx, rbx; call 0x5000")), None);
    }

    #[test]
    fn a_poll_starts_on_its_state() {
        let poll = "push rbx; mov rdx, rsi; mov rbx, rdi; movzx eax, byte ptr [rdi + 0x3f0]; lea rcx, [rip - 0x10b6ad95]; \
            movsxd rax, dword ptr [rcx + rax*4]; add rax, rcx; jmp rax";
        assert_eq!(poll_state(&asm(poll)), Some(0x3f0));
        assert_eq!(poll_state(&asm(&poll.replace("jmp rax", "ret "))), None);
        assert_eq!(poll_state(&asm(&poll.replace("[rdi + ", "[rsi + "))), None);
    }

    #[test]
    fn the_tray_picks_by_its_state_alone() {
        let pick = "mov r14d, edx; mov qword ptr [rsp + 0xa8], rax; movzx eax, sil; shl eax, 4; movups xmm0, xmmword ptr [rsp + rax + 0x50]; \
            lea rsi, [rip - 0x11c5311a]; call 0x1";
        assert_eq!(tray_pick(&asm(pick)), Some((2, 0x50)));
        assert_eq!(tray_pick(&asm(&pick.replace("lea rsi, [rip - 0x11c5311a]", "mov eax, esi"))), None, "the state is used again");
        assert_eq!(tray_pick(&asm(&pick.replace("mov r14d, edx", "mov ebp, esi"))), None, "the state is kept");
        assert_eq!(tray_pick(&asm(&pick.replace("shl eax, 4", "shl eax, 5"))), None);
    }

    #[test]
    fn the_roll_keeps_one_bit_of_two_uses() {
        let roll = "jae 0x134a26be; movabs rcx, 0x100000000; and rax, rcx; mov rcx, rax; shr rcx, 0x20; test rax, rax; \
            lea r15, [rcx + rcx*8 + 0x11]; lea rax, [rip - 0xe86d574]; lea r14, [rip - 0xe86d56a]; cmove r14, rax";
        assert!(is_roll(&asm(roll)));
        for (a, b) in [("jae", "ja"), ("0x100000000", "0x200000000"), ("0x11]", "0x12]"), ("and rax, rcx", "and rax, rdx"), ("cmove ", "cmovne ")] {
            assert!(!is_roll(&asm(&roll.replace(a, b))), "{a}");
        }
    }

    #[test]
    fn a_sound_has_one_volume() {
        // voice_sound_play's start, 5 of its 12 arguments on the stack
        let play = "push rbp; push r15; push r14; push r13; push r12; push rbx; sub rsp, 0x68; movss dword ptr [rsp + 4], xmm0; \
            mov rdi, qword ptr [rsp + 0xa8]; mov eax, dword ptr [rsp + 0xc0]; mov rcx, qword ptr [rsp + 0xb0]; push r10; mov rax, qword ptr [rsp + 0xe0]";
        assert!(takes_float(&asm(play)));
        assert_eq!(stack_args(&asm(play)), 5);
        assert_eq!(stack_args(&asm("push rbx; sub rsp, 0x80; mov rax, qword ptr [rsp + 0x70]")), 0);
        assert!(!takes_float(&asm("push rbx; movups xmm0, xmmword ptr [rsi]; ret ")));
        assert!(!takes_float(&asm("movss dword ptr [rsp + 4], xmm0; movss dword ptr [rsp + 8], xmm1")), "two floats");
        assert!(gives_float(&asm("call 0x1; movss xmm0, dword ptr [rsp + 0x30]; lea rdi, [rsp]; call 0x2"), 3));
        assert!(gives_float(&asm("xorps xmm0, xmm0; call 0x2"), 1), "silent");
        assert!(!gives_float(&asm("movss xmm0, dword ptr [rsp + 0x30]; call 0x1; lea rdi, [rsp]; call 0x2"), 3));
    }

    #[test]
    fn a_command_is_known_by_its_tag() {
        let ring = "movss dword ptr [rdi + 0x18], xmm1; movabs rax, 0x8000000000000000; mov qword ptr [rdi], rax; call 0x1";
        assert!(posts(&asm(ring), 3, RING_TAG) && !posts(&asm(ring), 3, PLAY_TAG));
        assert!(!posts(&asm(&ring.replace("[rdi], rax", "[rdi + 8], rax")), 3, RING_TAG));
    }

    #[test]
    fn the_total_adds_the_requests() {
        let total = "add r14, qword ptr [rsp + 0x50]; cmovae r14, rax; mov rdi, rbx; call 0x1; add eax, r14d; mov ecx, 0xffffffff; cmovb eax, ecx; ret ";
        assert!(adds_requests(&asm(total)));
        assert!(!adds_requests(&asm(&total.replace("cmovb eax, ecx; ", ""))));
        assert!(!adds_requests(&asm("add eax, r14d; cmovb eax, ecx; call 0x1; ret ")));
    }

    const SPAWN: &str = "mov rbx, rdi; mov qword ptr [rsp + 0x20], rcx; mov qword ptr [rsp + 0x10], rdx; mov qword ptr [rsp + 0x30], rsi; \
        mov byte ptr [rsp + 0x50], 0; mov edi, 0x118; mov esi, 8; call 0x1; lea rsi, [rsp + 0x10]; mov edx, 0x118; mov rdi, rax; call 0x2; \
        lea rcx, [rip + 0x100]; lea r9, [rip + 0x200]; call 0x3; ret ";

    #[test]
    fn the_timers_spawn_says_where_the_timeout_is() {
        assert_eq!(spawn(&asm(SPAWN)), Some((0x100d + 0x100, 0x118, 0x20)));
        assert_eq!(spawn(&asm(&SPAWN.replace("mov rbx, rdi", "mov rsi, rdx"))), None, "rsi is not the argument any more");
        assert_eq!(spawn(&asm(&SPAWN.replace("[rsp + 0x30], rsi", "[rsp + 0x138], rsi"))), None, "outside the future");
    }

    #[test]
    fn the_timers_poll_compares_with_the_timeout() {
        let poll = "mov rbx, rdi; mov rax, qword ptr [rbx + 0x20]; mov rdx, qword ptr [rbx + 0x20]; mov r14, qword ptr [rbx + 0x48]; \
            mov qword ptr [rsp + 0x10], rdx; call 0x1; cmovae rcx, rax; cmp rcx, qword ptr [rsp + 0x10]; adc r15b, 1; mov ecx, 0x927c0; imul rax, rax, 0x3e8; ret ";
        assert!(polls_with(&asm(poll), 0x20));
        assert!(!polls_with(&asm(poll), 0x18), "another field");
        assert!(!polls_with(&asm(&poll.replace("rdx, qword ptr [rbx + 0x20]", "rdx, qword ptr [rcx + 0x20]")), 0x20), "not through self");
        assert!(!polls_with(&asm(&poll.replace("adc r15b, 1", "setb r15b")), 0x20));
        assert!(!polls_with(&asm(&poll.replace("call 0x1", "mov rax, rcx; mov qword ptr [rsp + 0x10], rax")), 0x20), "the slot was written again");
    }
}
