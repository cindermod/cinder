//! StickerPaste: whether a picked sticker goes in the message box or is sent at once
//! (runtime/ui/composer_sticker.cpp). cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). Checked on
//! 2.0.101989, 2.0.102170 and 2.0.102204.
//!
//!   - composer_sticker_draft(core, u64 channel, u8 source, text, len) -> bool: looks up the channel's uploads and
//!     stickers and asks the rule (RULE, the whole function): the box when there are any; else for source 0 when there
//!     is text, for 1 when there are two words, for others never. The rule has a second caller with its arguments in
//!     other places (forum posts), so the check is the one that keeps edx and gives it on. Its only caller takes the
//!     source in esi. The runtime changes source 0 only, so the sticker picker has to pass 0 and the message box's
//!     autocomplete 1 on this build too.
use super::util::{one, parse_int, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;

/// rule(u8 source, text, len, bool has_uploads, bool has_stickers), but for what it calls.
const RULE: &str = concat!(
    r"\x41\x56\x53\x48\x83\xec\x18\x44\x09\xc1\xb3\x01\x75\x42\x40\x84\xff\x74\x27\x40\x0f\xb6\xc7\x83\xf8\x01\x75\x32",
    r"\x49\x89\xe6\x4c\x89\xf7.{6}\x49\x83\x7e\x10\x02\x0f\x93\xc3\x4c\x89\xf7.{5}\xeb\x16",
    r"\x48\x89\xf7\x48\x89\xd6.{6}\x48\x85\xd2\x0f\x95\xc3\xeb\x02\x31\xdb\x89\xd8\x48\x83\xc4\x18\x5b\x41\x5e\xc3");

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "composer_sticker_draft" => composer_sticker_draft(s),
        _ => Err(Miss::Error(format!("stickers has no {name}"))),
    }
}

fn composer_sticker_draft(s: &Scan) -> R<u64> {
    let what = "composer_sticker_draft";
    let rule = one(s.lx_scan(RULE, Some(0x60), Some(1)).into_iter().filter(|(b, at)| at == &[*b]).map(|(b, _)| b), &format!("{what}: the rule"))?;
    let mut checks = Vec::new();
    for site in s.lx_callers(rule) {
        if gives_on(&before(s, site)?, "edx", "edi") { checks.push(s.func_of(site)?.0); }
    }
    let f = one(checks, &format!("{what}: the check that takes the source in edx"))?;
    let ask = one(s.lx_callers(f), &format!("{what}: the check's caller"))?;
    if !gives_on(&before(s, ask)?, "esi", "edx") { miss!("{what}: the caller at {ask:#x} does not give its own source on"); }
    let picker = s.crate_location_funcs("discord-desktop-expressions", "expression_picker_refresh/search.rs");
    let box_ = s.crate_location_funcs("discord-desktop-chat", "chat/autocomplete.rs");
    let (mut from_picker, mut from_box) = (Vec::new(), Vec::new());
    for site in s.lx_callers(s.func_of(ask)?.0) {
        let g = s.func_of(site)?.0;
        if !picker.contains(&g) && !box_.contains(&g) { continue; }
        let source = passes_in_esi(&before(s, site)?);
        if picker.contains(&g) { from_picker.push(source); } else { from_box.push(source); }
    }
    if from_picker != [Some(0)] { miss!("{what}: the sticker picker does not pass 0"); }
    if from_box != [Some(1)] { miss!("{what}: the autocomplete does not pass 1"); }
    Ok(f)
}

/// The function around `site`, up to it.
fn before(s: &Scan, site: u64) -> R<Vec<Ins>> {
    let (b, _) = s.func_of(site)?;
    s.disasm(b, site)
}

/// Whether the function keeps `src` (rdx or rsi as it came in) in a register it saves, which nothing else writes, and
/// gives its low byte on in `dst`, right before the call.
fn gives_on(ins: &[Ins], src: &str, dst: &str) -> bool {
    let Some(at) = ins.iter().position(|x| x.mnemonic == "mov" && rmatch(&format!(r"(ebx|ebp|r1[2-5]d), {src}$"), &x.op_str).is_some()) else { return false };
    if ins[..at].iter().any(|x| x.mnemonic == "call" || writes(x, src)) { return false; }
    let kept = ins[at].op_str.split(", ").next().unwrap().to_string();
    if ins.iter().enumerate().any(|(k, x)| k != at && x.mnemonic != "push" && writes(x, &kept)) { return false; }
    let low = match kept.as_str() { "ebx" => "bl".to_string(), "ebp" => "bpl".to_string(), r => r.replace('d', "b") };
    let last = ins.iter().rev().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')).find(|x| writes(x, dst));
    last.is_some_and(|x| x.mnemonic == "movzx" && x.op_str == format!("{dst}, {low}"))
}

/// The constant the instructions right before a call leave in esi.
fn passes_in_esi(ins: &[Ins]) -> Option<i64> {
    let x = ins.iter().rev().take_while(|x| x.mnemonic != "call" && !x.mnemonic.starts_with('j')).find(|x| writes(x, "esi"))?;
    match (x.mnemonic.as_str(), x.op_str.as_str()) {
        ("xor", "esi, esi") => Some(0),
        ("mov", o) => parse_int(o.strip_prefix("esi, ")?),
        _ => None,
    }
}

/// Whether `x` writes the register whose 32-bit name is `r` (any width of it as the first operand).
fn writes(x: &Ins, r: &str) -> bool {
    if matches!(x.mnemonic.as_str(), "cmp" | "test" | "push" | "call") || x.mnemonic.starts_with('j') { return false; }
    let names = match r {
        "ebx" => "rbx|ebx|bx|bl|bh", "ebp" => "rbp|ebp|bp|bpl", "edx" => "rdx|edx|dx|dl|dh", "esi" => "rsi|esi|si|sil",
        "edi" => "rdi|edi|di|dil",
        r => return rmatch(&format!(r"{}[dwb]?(,|$)", r.trim_end_matches('d')), &x.op_str).is_some(),
    };
    rmatch(&format!(r"({names})(,|$)"), &x.op_str).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ins(text: &str) -> Vec<Ins> {
        text.split("; ").enumerate().map(|(k, t)| {
            let (m, o) = t.split_once(' ').unwrap_or((t, ""));
            Ins { address: k as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn a_source_is_given_on_only_when_nothing_changed_it() {
        assert!(gives_on(&ins("push rbp; mov ebp, edx; call 0x1; movzx edi, bpl; mov rsi, r14"), "edx", "edi"));
        assert!(gives_on(&ins("push r12; mov r12d, esi; call 0x1; movzx edx, r12b"), "esi", "edx"));
        for bad in ["push rbp; mov ebp, edx; call 0x1; mov ebp, eax; movzx edi, bpl",
                    "push rbp; mov ebp, ecx; call 0x1; movzx edi, bpl",
                    "push rbp; mov edx, eax; mov ebp, edx; movzx edi, bpl",
                    "push rbp; mov ebp, edx; movzx edi, bpl; xor edi, edi",
                    "push rbp; mov ebp, edx; movzx edi, bpl; call 0x1"] {
            assert!(!gives_on(&ins(bad), "edx", "edi"), "{bad}");
        }
    }

    #[test]
    fn the_source_a_caller_passes() {
        assert_eq!(passes_in_esi(&ins("mov rdi, r14; xor esi, esi; mov rdx, r15")), Some(0));
        assert_eq!(passes_in_esi(&ins("mov esi, 1; mov rdx, r15")), Some(1));
        assert_eq!(passes_in_esi(&ins("mov esi, ebp; mov rdx, r15")), None);
        assert_eq!(passes_in_esi(&ins("mov esi, 1; call 0x1; mov rdx, r15")), None);
    }
}
