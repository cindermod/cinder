//! DisableCallIdle: where Phoenix decides whether an idle DM call is left (its call idle manager).
//!
//! The handler that names "call_idle_disconnect" asks the experiment "2026-10-camp-in-dm" and goes on to
//! leave the call only for the answer 1: `call accessor; cmp rax, 1; jne <its end>`. The accessor
//! gives 0 or 1, so the plugin turns the 1 into 0x7f while it is on: the jne is then always taken.
use super::util::{one, parse_int, rip_target, Scan, R};
use crate::dis::Ins;
use crate::miss;

const CMP: [u8; 4] = [0x48, 0x83, 0xf8, 0x01];

pub fn check(s: &Scan) -> R<u64> {
    let by_name = |t: &str| s.string_funcs(t);
    let accessor = one(by_name("2026-10-camp-in-dm").intersection(&by_name("CallIdleManager")).copied(), "voice_call_idle_check: the experiment's accessor")?;
    if !answers_0_or_1(&s.lx_body(accessor, None)?) { miss!("voice_call_idle_check: {accessor:#x} may answer something else than 0 or 1"); }
    let handler = one(by_name("call_idle_disconnect"), "voice_call_idle_check: the handler")?;
    let event = s.strings("call_idle_disconnect");
    let ins = s.lx_body(handler, None)?;
    let at = one(checks(&ins, accessor, |x| rip_target(x).is_some_and(|t| event.contains(&t))), "voice_call_idle_check")?;
    if s.img.read(at, 4)[..] != CMP { miss!("voice_call_idle_check: {at:#x} is `cmp rax, 1` in another form"); }
    Ok(at)
}

/// rax is written last as `movzx eax, byte; xor rax, 1` or as 0, and nowhere after the last call.
fn answers_0_or_1(ins: &[Ins]) -> bool {
    let Some(end) = ins.iter().position(|x| x.mnemonic == "ret") else { return false };
    let from = ins[..end].iter().rposition(|x| x.mnemonic == "call").map_or(0, |k| k + 1);
    let last: Vec<(&str, &str)> = ins[from..end].iter().filter(|x| super::plugins::uses(x.op_str.split(", ").next().unwrap_or(""), "rax"))
        .filter(|x| !matches!(x.mnemonic.as_str(), "cmp" | "test")).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
    last.len() == 3 && last[0].0 == "movzx" && last[0].1.starts_with("eax, byte ptr [") && last[1] == ("xor", "rax, 1") && last[2] == ("xor", "eax, eax")
        && ins.iter().filter(|x| x.mnemonic == "ret").count() == 1
}

/// The compares right after a call to the accessor, whose jne goes forward past everything that leaves the call.
fn checks(ins: &[Ins], accessor: u64, names_event: impl Fn(&Ins) -> bool) -> Vec<u64> {
    let named: Vec<u64> = ins.iter().filter(|x| names_event(x)).map(|x| x.address).collect();
    ins.windows(3).filter(|w| w[0].mnemonic == "call" && parse_int(&w[0].op_str) == Some(accessor as i64) && w[1].mnemonic == "cmp" && w[1].op_str == "rax, 1" && w[2].mnemonic == "jne")
        .filter(|w| {
            let to = parse_int(&w[2].op_str).unwrap_or(0) as u64;
            ins.iter().any(|x| x.address == to) && !named.is_empty() && named.iter().all(|&n| w[2].address < n && n < to)
        }).map(|w| w[1].address).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::each_change_refused;

    const ACCESSOR: [&str; 7] = ["call 0x500", "movzx eax, byte ptr [r15]", "xor rax, 1", "jmp 0x5", "xor eax, eax", "mov rdx, rbx", "ret "];

    #[test]
    fn the_accessors_answers() {
        each_change_refused(&ACCESSOR, &[
            (1, "mov rax, qword ptr [r15]"), (2, "xor rax, 2"), (4, "mov eax, 2"), (5, "mov eax, edx"), (6, "nop "),
        ], answers_0_or_1);
    }

    const HANDLER: [&str; 7] = ["call 0x1000", "cmp rax, 1", "jne 0x6", "mov r14, rdx", "lea rax, [rip + 0x40]", "call 0x500", "ret "];

    #[test]
    fn the_handlers_check() {
        let found = |c: &[Ins]| checks(c, 0x1000, |x| x.op_str.contains("rip"));
        each_change_refused(&HANDLER, &[
            (0, "call 0x2000"), (1, "cmp rax, 2"), (1, "cmp rdx, 1"), (2, "je 0x6"),
            (2, "jne 0x3"),                                    // the call is left that way too
            (2, "jne 0x100"), (4, "nop "),
        ], |c| found(c) == [1]);
    }
}
