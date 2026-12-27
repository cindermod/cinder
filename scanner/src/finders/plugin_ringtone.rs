//! SecretRingToneEnabler: where Phoenix rolls for one of the two secret call rings.
//!
//! The function that names them both takes a random number, and one in 1000 is secret: `jae` goes to the
//! plain ring otherwise. One more random bit then picks between the two names, and their lengths. The
//! plugin changes the first byte of that jump's distance and the `and` that keeps the bit, so everything
//! from the roll to the two names has to be exactly this, and nothing may jump into it.
use super::util::{one, parse_int, rip_target, Scan, R};
use crate::dis::Ins;
use crate::miss;

const BEAT: &str = "call_ringing_beat";
const SNOW: &str = "call_ringing_snow_halation";
/// jae +0x4c; movabs rcx, 1 << 32; and rax, rcx: what the plugin checks again (native.cpp kRolls).
const BYTES: [u8; 15] = [0x73, 0x4c, 0x48, 0xb9, 0, 0, 0, 0, 1, 0, 0, 0, 0x48, 0x21, 0xc8];

/// The function that picks the incoming call's ring, and sends it (plugin_sounds.rs).
pub fn picker(s: &Scan) -> R<u64> {
    one(s.string_funcs(BEAT).intersection(&s.string_funcs(SNOW)).copied(), "the function picking the call ring")
}

pub fn roll(s: &Scan) -> R<u64> {
    let is = |at: u64, name: &str| s.img.read(at, name.len() as u64)[..] == *name.as_bytes();
    let at = one(rolls(&s.lx_body(picker(s)?, None)?, is), "ringtone_secret_roll")?;
    if s.img.read(at, 15)[..] != BYTES { miss!("ringtone_secret_roll: {at:#x} is the known roll in other bytes"); }
    Ok(at)
}

const BEFORE: [(&str, &str); 7] = [
    ("movabs", "rcx, 0x1cac083126e978d5"), ("imul", "rcx, rax"), ("movabs", "rdx, 0x1cac083126e978d1"), ("add", "rdx, rcx"),
    ("ror", "rdx, 3"), ("movabs", "rcx, 0x4189374bc6a7f0"), ("cmp", "rdx, rcx"),
];
const AFTER: [(&str, &str); 6] = [
    ("movabs", "rcx, 0x100000000"), ("and", "rax, rcx"), ("mov", "rcx, rax"), ("shr", "rcx, 0x20"), ("test", "rax, rax"),
    ("lea", "r15, [rcx + rcx*8 + 0x11]"),
];

fn rolls(ins: &[Ins], is: impl Fn(u64, &str) -> bool) -> Vec<u64> {
    let same = |a: &[Ins], b: &[(&str, &str)]| a.iter().zip(b).all(|(x, o)| (x.mnemonic.as_str(), x.op_str.as_str()) == *o);
    let names = |x: &Ins, to: &str, name: &str| x.mnemonic == "lea" && x.op_str.starts_with(&format!("{to}, ")) && rip_target(x).is_some_and(|t| is(t, name));
    let targets: Vec<i64> = ins.iter().filter(|x| x.mnemonic.starts_with('j')).filter_map(|x| parse_int(&x.op_str)).collect();
    ins.windows(18).filter(|w| {
        let jae = &w[7];
        same(&w[..7], &BEFORE) && jae.mnemonic == "jae" && same(&w[8..14], &AFTER)
            && names(&w[14], "rax", BEAT) && names(&w[15], "r14", SNOW)
            && w[16].mnemonic == "cmove" && w[16].op_str == "r14, rax" && w[17].mnemonic == "jmp" && w[17].op_str == jae.op_str
            && !w[1..].iter().any(|x| targets.contains(&(x.address as i64)))
    }).map(|w| w[7].address).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::plugins::tests::{code, each_change_refused};

    fn text() -> Vec<String> {
        let mut out: Vec<String> = BEFORE.iter().map(|(m, o)| format!("{m} {o}")).collect();
        out.push("jae 0x13".into());
        out.extend(AFTER.iter().map(|(m, o)| format!("{m} {o}")));
        // the names are at 0x100 and 0x200
        out.extend(["lea rax, [rip + 0xf1]", "lea r14, [rip + 0x1f0]", "cmove r14, rax", "jmp 0x13", "jmp 0x40", "mov rdi, rbx"].map(String::from));
        out
    }
    fn is(at: u64, name: &str) -> bool { (at, name) == (0x100, BEAT) || (at, name) == (0x200, SNOW) }

    #[test]
    fn the_whole_roll() {
        let t = text();
        let lines: Vec<&str> = t.iter().map(String::as_str).collect();
        assert_eq!(rolls(&code(&lines), is), [7]);
        let mut changes: Vec<(usize, &str)> = (0..18).map(|k| (k, "nop ")).collect();
        changes.extend([(7, "jae 0x14"), (15, "lea r14, [rip + 0xf0]"), (17, "jmp 0x14"), (18, "jmp 0x8"), (18, "je 0xe")]);
        each_change_refused(&lines, &changes, |c| !rolls(c, is).is_empty());
    }
}
