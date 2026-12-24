//! Links in messages, and what a jump to a message asks, on Linux. No Python finder, cinder-scan only
//! (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - msg_image_link_hide, msg_image_link_reply (ImageLink): the only two functions that test an
//!     embed's type against "gifv" and "image" and then a text node's kind against a bit mask. Both call
//!     the same "is it drawn inline" check. The first is given the text and the embeds (it begins with
//!     `cmp rcx, 1`, one embed), the second the message alone.
//!   - masked_link_domain_trusted and its _ret, _ret2 (AlwaysTrust): getOnClick's check that the
//!     dialog's "trust this domain" also asks before it saves "libdiscord.masked_link.trusted"; both hand
//!     it the function that takes the domain from the url (the check for other schemes gets none).
//!     The other two are the return addresses of getOnClick's two calls.
//!   - masked_link_download_warning (AlwaysTrust): the function with a panic Location in the markup crate's
//!     suspicious_download.rs, which writes -1 (no warning) to its first argument and returns it. Its
//!     _ret is the return address of getOnClick's call, _attachment_ret that of the attachment
//!     classifier's: the caller that keeps only whether there was a warning, next to the url.
//!   - jump_rejection_for_message (NoUnblockToJump): the function that writes the three reasons as
//!     niche tags (1 << 63, and that plus 1 and 2) to its first argument, tests the author's spammer
//!     flag (1 << 20), and is asked by the pins page.
use super::message::points_at;
use super::util::{one, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const DOWNLOAD_RS: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/crates/markup/src/suspicious_download.rs";

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "msg_image_link_hide" => image_links(s)?.0,
        "msg_image_link_reply" => image_links(s)?.1,
        "masked_link_domain_trusted" => domain(s)?.0,
        "masked_link_domain_trusted_ret" => domain(s)?.1[0],
        "masked_link_domain_trusted_ret2" => match domain(s)?.1.get(1) {
            Some(&a) => a,
            None => return Err(Miss::Absent("getOnClick asks for the domain once on this build".into())),
        },
        "masked_link_download_warning" => download(s)?,
        "masked_link_download_ret" => one(returns(s, on_click(s)?, download(s)?)?, "masked_link_download_ret (getOnClick's call)")?,
        "masked_link_download_attachment_ret" => attachment(s)?,
        "jump_rejection_for_message" => jump(s)?,
        _ => return Err(Miss::Error(format!("links has no {name}"))),
    })
}

/// (msg_image_link_hide, msg_image_link_reply)
fn image_links(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_image_links", || {
        let mut hits = Vec::new();
        for &f in s.lx_scan(r"\x81[\x38-\x3f]gifv", Some(0x400), None).keys() {
            let ins = s.lx_body(f, None)?;
            if let Some(two) = image_check(&ins) { hits.push((f, two, s.lx_direct(&ins).into_iter().collect::<BTreeSet<u64>>())); }
        }
        let hide = one(hits.iter().filter(|h| h.1).map(|h| h.0), "msg_image_link_hide (given the text and its embeds)")?;
        let reply = one(hits.iter().filter(|h| !h.1).map(|h| h.0), "msg_image_link_reply (given the message)")?;
        let calls = |f: u64| hits.iter().find(|h| h.0 == f).unwrap().2.clone();
        if calls(hide).len() != 1 || !calls(hide).is_subset(&calls(reply)) {
            miss!("image links: {hide:#x} and {reply:#x} do not ask the same inline check");
        }
        Ok((hide, reply))
    })
}

/// Whether the function is one of the two, and if so whether it is given one embed's slice in rdx, rcx
/// (true) or picks the embeds from its first argument itself (false).
fn image_check(ins: &[Ins]) -> Option<bool> {
    let has = |m: &str, re: &str| ins.iter().any(|x| x.mnemonic == m && rmatch(re, &x.op_str).is_some());
    let kinds = has("mov", "e\\w+, 0x67616d69$")   // "imag"
        && ins.windows(4).any(|w| w[0].mnemonic == "cmp" && w[1].mnemonic == "ja" && w[2].mnemonic == "mov" && w[3].mnemonic == "bt")
        && ins.windows(2).any(|w| w[0].mnemonic == "cmp" && w[0].op_str.ends_with(", 1") && w[1].mnemonic == "sete");
    if !kinds { return None; }
    let head = &ins[..ins.iter().position(|x| x.mnemonic == "call")?];
    let first = head.iter().find(|x| x.mnemonic == "cmp")?;
    if first.op_str == "rcx, 1" && head.iter().any(|x| x.op_str.contains("ptr [rdx + ")) { return Some(true); }
    let reads = |r: &str| head.iter().any(|x| x.op_str.split_once(", ").is_some_and(|(d, src)| src == r && !d.contains('[')) || x.op_str.contains(&format!("[{r} ")));
    (reads("rdi") && !reads("rcx") && !reads("r8") && !reads("r9")).then_some(false)
}

fn on_click(s: &Scan) -> R<u64> { one(s.string_funcs("getOnClick"), "getOnClick") }

/// The return addresses of `f`'s calls of `target`, in order.
fn returns(s: &Scan, f: u64, target: u64) -> R<Vec<u64>> {
    let (b, e) = s.func_of(f)?;
    let sites: BTreeSet<u64> = s.lx_callers(target).into_iter().filter(|c| (b..e).contains(c)).collect();
    Ok(s.disasm(b, e)?.iter().filter(|x| sites.contains(&x.address)).map(|x| x.address + x.size as u64).collect())
}

/// The trusted-domain check and the return addresses of getOnClick's calls of it (one or two).
fn domain(s: &Scan) -> R<Arc<(u64, Vec<u64>)>> {
    s.memo("_lx_masked_link_domain", || {
        let click = on_click(s)?;
        let mut hits = BTreeSet::new();
        for f in s.lx_direct(&s.lx_body(click, None)?).into_iter().collect::<BTreeSet<u64>>() {
            let from: BTreeSet<u64> = s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).map(|c| c.0).collect();
            if from.len() != 2 { continue; }
            let save = *from.iter().find(|&&c| c != click).unwrap();
            let ins = s.lx_body(save, Some(0x200))?;
            // The save asks, and only on a no writes the setting, whose name is one load away.
            let asked = ins.windows(3).position(|w| w[0].mnemonic == "call" && s.lx_direct(&w[..1]) == [f]
                && w[1].mnemonic == "test" && w[1].op_str == "al, al" && w[2].mnemonic == "jne");
            let Some(k) = asked.filter(|&k| hands_key(s, &ins[..k])) else { continue };
            if ins[k..].iter().any(|x| rip_target(x).is_some_and(|v| names(s, v)) || points_at(s, x, TRUSTED)) { hits.insert(f); }
        }
        let f = one(hits, "masked_link_domain_trusted (asked by getOnClick and the dialog's save)")?;
        let rets = returns(s, click, f)?;
        if !(1..=2).contains(&rets.len()) { miss!("masked_link_domain_trusted: getOnClick asks {} times", rets.len()); }
        Ok((f, rets))
    })
}

/// Whether the code before a call loads its fourth argument with a function: how the domain check is
/// told which part of the url to look up. The sibling for other schemes ("trust this protocol") has none.
fn hands_key(s: &Scan, before: &[Ins]) -> bool {
    before.iter().rev().take(4).any(|x| x.mnemonic == "mov" && x.op_str.starts_with("rcx, qword ptr [rip ")
        && rip_target(x).map(|v| s.qword(v)).is_some_and(|f| s.lx_fn(f).is_some_and(|r| r.0 == f)))
}

const TRUSTED: &str = "libdiscord.masked_link.trusted";

/// Whether the qword at `v` points at the setting's name.
fn names(s: &Scan, v: u64) -> bool { v % 8 == 0 && *s.img.read(s.qword(v), TRUSTED.len() as u64) == *TRUSTED.as_bytes() }

fn download(s: &Scan) -> R<u64> {
    let f = one(s.location_funcs_any(DOWNLOAD_RS), "masked_link_download_warning (its Location)")?;
    if !answers_none(&s.lx_body(f, None)?) { miss!("masked_link_download_warning {f:#x}: does not write -1 to what it returns"); }
    Ok(f)
}

/// Whether it keeps its first argument, writes -1 to it, and returns it.
fn answers_none(ins: &[Ins]) -> bool {
    let Some(out) = ins.iter().take(20).filter(|x| x.mnemonic == "mov").find_map(|x| x.op_str.strip_suffix(", rdi").filter(|r| !r.contains('['))) else { return false };
    let has = |o: String| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == o);
    has(format!("qword ptr [{out}], 0xffffffffffffffff")) && has(format!("rax, {out}"))
}

/// The attachment classifier's return address: a small function that asks about the url of its second
/// argument, compares the answer with -1 and writes {whether, the url} to its first.
fn attachment(s: &Scan) -> R<u64> {
    let f = download(s)?;
    let mut hits = BTreeSet::new();
    for site in s.lx_callers(f) {
        let Some((b, e)) = s.lx_fn(site).filter(|&(b, e)| e - b <= 0x100) else { continue };
        let ins = s.disasm(b, e)?;
        let Some(k) = ins.iter().position(|x| x.address == site) else { continue };
        if classifies(&ins, k) { hits.insert(site + ins[k].size as u64); }
    }
    one(hits, "masked_link_download_attachment_ret (the attachment classifier)")
}

fn classifies(ins: &[Ins], call: usize) -> bool {
    let head = &ins[..call];
    let kept = |arg: &str| head.iter().filter(|x| x.mnemonic == "mov").find_map(|x| x.op_str.strip_suffix(&format!(", {arg}")).filter(|r| !r.contains('[')).map(str::to_string));
    let (Some(out), Some(url)) = (kept("rdi"), kept("rsi")) else { return false };
    let none = ins.get(call + 1).is_some_and(|x| x.mnemonic == "cmp" && rmatch(r"qword ptr \[rsp( \+ \w+)?\], -1$", &x.op_str).is_some());
    none && head.iter().any(|x| x.op_str == format!("rdx, qword ptr [{url} + 0x10]"))
        && ins[call..].iter().any(|x| x.mnemonic == "movups" && rmatch(&format!(r"xmmword ptr \[{out} \+ 8\], xmm\d$"), &x.op_str).is_some())
}

fn jump(s: &Scan) -> R<u64> {
    let pins = s.crate_location_funcs("discord-desktop-chat", "nav/pins.rs");
    let mut hits = BTreeSet::new();
    // movabs rax, 1 << 63; or rax, 2; mov [out], rax: the likely-ignored reason.
    for &f in s.lx_scan(r"\x48\xb8\x00\x00\x00\x00\x00\x00\x00\x80\x48\x83\xc8\x02", Some(0x1000), None).keys() {
        if !rejects(&s.lx_body(f, None)?) { continue; }
        if s.lx_callers(f).into_iter().filter_map(|c| s.lx_fn(c)).any(|c| pins.contains(&c.0)) { hits.insert(f); }
    }
    one(hits, "jump_rejection_for_message (writes the three reasons, asked by the pins page)")
}

fn rejects(ins: &[Ins]) -> bool {
    let Some(out) = ins.iter().take(20).filter(|x| x.mnemonic == "mov").find_map(|x| x.op_str.strip_suffix(", rdi").filter(|r| !r.contains('['))) else { return false };
    let mut tags = BTreeSet::new();
    for (k, x) in ins.iter().enumerate() {
        if x.mnemonic != "movabs" || x.op_str != "rax, 0x8000000000000000" { continue; }
        let mut tag = 0;
        for y in ins[k + 1..].iter().take(2) {
            match (y.mnemonic.as_str(), y.op_str.as_str()) {
                ("inc", "rax") => tag = 1,
                ("or", "rax, 2") => tag = 2,
                ("mov", o) if o == format!("qword ptr [{out}], rax") => { tags.insert(tag); break; }
                _ => break,
            }
        }
    }
    tags == BTreeSet::from([0, 1, 2]) && ins.iter().any(|x| matches!(x.mnemonic.as_str(), "and" | "test") && x.op_str.ends_with(", 0x100000"))
        && ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rax, {out}"))
}

#[cfg(test)]
mod tests {
    use super::super::message::tests::code;
    use super::*;

    const HIDE: [&str; 14] = ["cmp rcx, 1", "jne 0xd", "cmp qword ptr [rdx + 0x30], -1", "mov ecx, 0x67616d69", "mov rsi, r8", "mov rdx, r9", "call 0x1000",
                              "cmp ecx, 0x18", "ja 0xd", "mov esi, 0x1600000", "bt esi, ecx", "cmp r14, 1", "sete al", "ret"];

    #[test]
    fn the_two_image_checks_are_told_apart_by_what_they_are_given() {
        assert_eq!(image_check(&code(&HIDE)), Some(true));
        let mut reply = HIDE.to_vec();
        reply.splice(0..6, ["mov r14, rdi", "cmp byte ptr [r15 + 0x60], 1", "mov ecx, 0x67616d69", "mov rdi, rbx"]);
        assert_eq!(image_check(&code(&reply)), Some(false));
        let no_mask: Vec<&str> = HIDE.iter().map(|l| if l.starts_with("bt") { "nop" } else { l }).collect();
        assert_eq!(image_check(&code(&no_mask)), None);
    }

    #[test]
    fn no_warning_is_minus_one_in_the_result() {
        let f = ["mov rbx, rdi", "mov qword ptr [rbx], 0xffffffffffffffff", "mov rax, rbx", "ret"];
        assert!(answers_none(&code(&f)));
        assert!(!answers_none(&code(&["mov rbx, rdi", "mov qword ptr [rbx], 0", "mov rax, rbx", "ret"])));
    }

    #[test]
    fn the_attachment_classifier_keeps_the_url_and_whether() {
        let f = ["mov rbx, rsi", "mov r14, rdi", "mov rsi, qword ptr [rsi + 8]", "mov rdx, qword ptr [rbx + 0x10]", "lea rdi, [rsp + 8]", "call 0x1000",
                 "cmp qword ptr [rsp + 8], -1", "movups xmm0, xmmword ptr [rbx]", "movups xmmword ptr [r14 + 8], xmm0", "ret"];
        assert!(classifies(&code(&f), 5));
        let other: Vec<&str> = f.iter().map(|l| if l.starts_with("cmp") { "test al, al" } else { l }).collect();
        assert!(!classifies(&code(&other), 5));
    }

    #[test]
    fn a_jump_is_refused_for_three_reasons() {
        let f = ["mov rbx, rdi", "movabs rax, 0x8000000000000000", "inc rax", "mov qword ptr [rbx], rax",
                 "movabs rax, 0x8000000000000000", "or rax, 2", "mov qword ptr [rbx], rax", "and r12d, 0x100000",
                 "movabs rax, 0x8000000000000000", "mov qword ptr [rbx], rax", "mov rax, rbx", "ret"];
        assert!(rejects(&code(&f)));
        let two: Vec<&str> = f.iter().map(|l| if *l == "inc rax" { "nop" } else { l }).collect();
        assert!(!rejects(&code(&two)));
    }
}
