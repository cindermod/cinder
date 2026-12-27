//! NotificationVolume: how Phoenix plays its own sounds, as commands to a sound thread.
//!
//!   - sound_play: play(_, _, &_, volume: f32, play: bool, _, _; on the stack: u8), which makes the command
//!     for a bundled sound (tag 0x8000000000000001, the volume at +0x48). Both the notification sound and
//!     the voice sounds (mute, unmute, push to talk) go through it.
//!   - sound_send: send(&mut command), which hands every command over. The call ring makes its own one: tag
//!     0x8000000000000000, the volume at +0x18, and only it does, so the plugin knows it by its tag.
use super::util::{one, parse_int, rmatch, Scan, R};
use super::plugin_ringtone;
use super::plugins::uses;
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const PLAY: &str = "rax, 0x8000000000000001";
const RING: &str = "0x8000000000000000";

pub fn play(s: &Scan) -> R<u64> { Ok(find(s)?.0) }
pub fn send(s: &Scan) -> R<u64> { Ok(find(s)?.1) }

fn find(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("plugins: sounds", || {
        let callees = |text: &str| -> R<BTreeSet<u64>> {
            Ok(s.string_funcs(text).into_iter().map(|f| s.lx_body(f, None).map(|i| s.lx_direct(&i))).collect::<R<Vec<_>>>()?.concat().into_iter().collect())
        };
        let mut hits = Vec::new();
        for &f in callees("notification sound: playing")?.intersection(&callees("voice sound: off")?) {
            let Some((b, e)) = s.lx_fn(f).filter(|&(b, e)| b == f && e - b <= 0x200) else { continue };
            if let Some(send) = plays(&s.disasm(b, e)?) { hits.push((f, send)); }
        }
        let (play, send) = one(hits, "sound_play")?;
        if !takes_a_command(&s.lx_body(send, None)?) { miss!("sound_send: {send:#x} takes other arguments"); }
        let ring = plugin_ringtone::picker(s)?;
        let mut senders = BTreeSet::new();
        for (b, e) in s.lx_callers(send).into_iter().filter_map(|at| s.lx_fn(at)) { senders.insert((b, e)); }
        for &(b, e) in &senders {
            let ins = s.disasm(b, e)?;
            if b == ring {
                if !rings(&ins, send) { miss!("sound_send: the call ring's command is another"); }
            } else if ins.iter().any(|x| x.mnemonic == "movabs" && x.op_str.ends_with(&format!(", {RING}"))) {
                miss!("sound_send: {b:#x} may send the ring's command too");
            }
        }
        if !senders.iter().any(|f| f.0 == ring) { miss!("sound_send: the call ring does not use it"); }
        Ok((play, send))
    })
}

/// The function a sound is sent with, when `ins` is the player: its arguments in their registers and one
/// byte on the stack, and the volume only passed on.
fn plays(ins: &[Ins]) -> Option<u64> {
    let pushes = ins.iter().take_while(|x| x.mnemonic == "push").count();
    let sub = ins.get(pushes).filter(|x| x.mnemonic == "sub")?;
    let base = parse_int(sub.op_str.strip_prefix("rsp, ")?)? + 8 * pushes as i64 + 8;
    let on_stack: Vec<&str> = ins.iter().filter(|x| rmatch(r".*\[rsp \+ (0x[0-9a-f]+)\]", &x.op_str).and_then(|m| parse_int(&m[1])).is_some_and(|a| a >= base)).map(|x| x.op_str.as_str()).collect();
    if on_stack.len() != 1 || !on_stack[0].ends_with(&format!("l, byte ptr [rsp + {base:#x}]")) { return None; }
    let call = ins.iter().position(|x| x.mnemonic == "call")?;
    let head = &ins[..call];
    let kept = head.iter().find_map(|x| rmatch(r"dword ptr (\[rsp \+ 0x[0-9a-f]+\]), xmm0$", &x.op_str).filter(|_| x.mnemonic == "movss").map(|m| m[1].to_string()))?;
    if !head.iter().any(|x| x.mnemonic == "test" && matches!(x.op_str.as_str(), "ecx, ecx" | "cl, cl")) || ins.iter().any(|x| (1..8).any(|n| x.op_str.contains(&format!("xmm{n}")))) { return None; }
    for r in ["r8", "r9"] { super::plugins::kept(head, r)?; }
    let tag = ins.iter().position(|x| x.mnemonic == "movabs" && x.op_str == PLAY)?;
    let volume = ins[call..tag].windows(2).any(|w| w[0].mnemonic == "movss" && w[0].op_str == format!("xmm0, dword ptr {kept}") && w[1].mnemonic == "movss" && w[1].op_str == "dword ptr [rdi + 0x48], xmm0");
    let sent = ins.get(tag + 1..tag + 3)?;
    (volume && sent[0].op_str == "qword ptr [rdi], rax" && sent[1].mnemonic == "call").then(|| parse_int(&sent[1].op_str)).flatten().map(|v| v as u64)
}

/// send(&mut command): nothing but rdi before its first call.
fn takes_a_command(ins: &[Ins]) -> bool {
    let head: Vec<&Ins> = ins.iter().take_while(|x| x.mnemonic != "call").collect();
    head.iter().any(|x| x.mnemonic == "mov" && x.op_str == "rbx, rdi") && !head.iter().any(|x| ["rsi", "rdx", "rcx", "r8", "r9"].iter().any(|r| uses(&x.op_str, r)) || x.op_str.contains("xmm"))
}

/// The ring's own command: its tag and its volume, set right before each call to `send`.
fn rings(ins: &[Ins], send: u64) -> bool {
    let calls: Vec<usize> = (0..ins.len()).filter(|&k| ins[k].mnemonic == "call" && parse_int(&ins[k].op_str) == Some(send as i64)).collect();
    !calls.is_empty() && calls.iter().all(|&k| {
        let before = &ins[k.saturating_sub(8)..k];
        let from = before.iter().rposition(|x| x.mnemonic == "call" || x.mnemonic.starts_with('j')).map_or(0, |i| i + 1);
        let has = |m: &str, p: &str| before[from..].iter().any(|x| x.mnemonic == m && rmatch(p, &x.op_str).is_some());
        has("movabs", &format!("rax, {RING}$")) && has("mov", r"qword ptr \[rdi\], rax$") && has("movss", r"dword ptr \[rdi \+ 0x18\], xmm\d$")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    const PLAYER: [&str; 13] = [
        "push rbx", "sub rsp, 0xa0", "mov bpl, byte ptr [rsp + 0xb0]", "test ecx, ecx", "mov r14, r9", "mov r15, r8",
        "movss dword ptr [rsp + 0xc], xmm0", "call 0x500", "movss xmm0, dword ptr [rsp + 0xc]", "movss dword ptr [rdi + 0x48], xmm0",
        "movabs rax, 0x8000000000000001", "mov qword ptr [rdi], rax", "call 0x1000",
    ];

    #[test]
    fn the_players_arguments_and_command() {
        assert_eq!(plays(&code(&PLAYER)), Some(0x1000));
        each_change_refused(&PLAYER, &[
            (2, "mov rbp, qword ptr [rsp + 0xb0]"), (2, "mov bpl, byte ptr [rsp + 0xb8]"), (3, "test edx, edx"), (4, "mov r14, qword ptr [rsp + 0xb8]"),
            (4, "nop "), (5, "nop "), (6, "movss dword ptr [rsp + 0xc], xmm1"), (8, "movss xmm0, dword ptr [rsp + 0x10]"),
            (9, "movss dword ptr [rdi + 0x4c], xmm0"), (10, "movabs rax, 0x8000000000000002"), (11, "mov qword ptr [rsi], rax"),
        ], |c| plays(c).is_some());
    }

    #[test]
    fn the_sender_takes_one_command() {
        each_change_refused(&["push rbx", "mov rbx, rdi", "call 0x500", "mov r14, rdx"], &[(0, "mov r14, rsi"), (0, "movss dword ptr [rsp], xmm0"), (1, "mov rbx, rsi")], takes_a_command);
    }

    const RINGER: [&str; 7] = ["call 0x500", "lea rdi, [rsp + 0x78]", "mov qword ptr [rdi + 8], r14", "movss dword ptr [rdi + 0x18], xmm1",
                               "movabs rax, 0x8000000000000000", "mov qword ptr [rdi], rax", "call 0x1000"];

    #[test]
    fn the_rings_command() {
        each_change_refused(&RINGER, &[
            (3, "movss dword ptr [rdi + 0x1c], xmm1"), (4, "movabs rax, 0x8000000000000001"), (5, "mov qword ptr [rdi + 8], rax"), (5, "jmp 0x2"), (6, "call 0x2000"),
        ], |c| rings(c, 0x1000));
    }
}
