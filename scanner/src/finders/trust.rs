//! The questions a click on a link asks, on Linux (runtime/plugins/alwaysTrust): no Python finder there,
//! cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY).
//!
//!   - masked_link_domain_trusted(ctx, url, len, ...) -> al: getOnClick (the one function naming itself) asks it,
//!     and so does the "trust this domain" save, a small function that saves only after a no. The trusted
//!     protocol's check looks the same, but makes its key with the function its own save calls next; the
//!     domain's check does not. ..._ret and ..._ret2 are where getOnClick's calls return to (older builds have
//!     one call, 2.0.101989 two), each going on to `test al, al; jne`.
//!   - masked_link_download_warning(out, url, len): the check with a panic Location in markup's
//!     suspicious_download.rs that getOnClick calls. ..._ret: where that call returns to, and
//!     ..._attachment_ret: where the attachment links' classifier's does. Both compare out's first word with
//!     -1 (None), and both give it the 24 bytes the runtime writes.
use super::util::*;
use crate::dis::Ins;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "masked_link_domain_trusted" => domain(s)?.check,
        "masked_link_domain_trusted_ret" => domain(s)?.rets[0],
        "masked_link_domain_trusted_ret2" => match domain(s)?.rets.get(1) {
            Some(&r) => r,
            None => return Err(Miss::Absent("getOnClick asks for the trusted domain once on this build".into())),
        },
        "masked_link_download_warning" => download(s)?.0,
        "masked_link_download_ret" => download(s)?.1,
        "masked_link_download_attachment_ret" => attachment(s)?,
        _ => return Err(Miss::Error(format!("trust has no {name}"))),
    })
}

/// The direct call `ins` is, if it is one.
fn target(x: &Ins) -> Option<u64> {
    if x.mnemonic != "call" || !x.op_str.starts_with("0x") { return None; }
    parse_int(&x.op_str).map(|v| v as u64)
}

fn on_click(s: &Scan) -> R<Arc<(u64, Vec<Ins>)>> {
    s.memo("_lx_get_on_click", || {
        let f = one(s.string_funcs("getOnClick"), "getOnClick")?;
        Ok((f, s.lx_body(f, None)?))
    })
}

struct Domain { check: u64, rets: Vec<u64> }

/// What a save asks before it saves, and what it calls right after a no: `call check; test al, al; jne;
/// ...; call key`.
fn save(ins: &[Ins]) -> Option<(u64, u64)> {
    let k = ins.windows(3).position(|w| target(&w[0]).is_some() && w[1].mnemonic == "test" && w[1].op_str == "al, al" && w[2].mnemonic == "jne")?;
    if ins[..k].iter().any(|x| x.mnemonic == "call") { return None; }
    Some((target(&ins[k])?, ins[k + 3..].iter().find(|x| x.mnemonic == "call").and_then(target)?))
}

/// Whether the call at `ins[k]` goes on to `test al, al; jne`, at once or with one jump.
fn asks_al(ins: &[Ins], k: usize) -> bool {
    let mut at = k + 1;
    if ins.get(at).is_some_and(|x| x.mnemonic == "jmp") {
        let to = parse_int(&ins[at].op_str).map(|v| v as u64);
        match ins.iter().position(|x| Some(x.address) == to) {
            Some(p) => at = p,
            None => return false,
        }
    }
    ins.get(at).is_some_and(|x| x.mnemonic == "test" && x.op_str == "al, al") && ins.get(at + 1).is_some_and(|x| x.mnemonic == "jne")
}

fn domain(s: &Scan) -> R<Arc<Domain>> {
    s.memo("_lx_trusted_domain", || {
        let click = on_click(s)?;
        let (mut domains, mut protocols) = (BTreeSet::new(), BTreeSet::new());
        for check in s.lx_direct(&click.1).into_iter().collect::<BTreeSet<u64>>() {
            let from: BTreeSet<(u64, u64)> = s.lx_callers(check).into_iter().filter_map(|c| s.lx_fn(c)).collect();
            if from.len() != 2 || !from.iter().any(|f| f.0 == click.0) { continue; }
            let Some(&(b, e)) = from.iter().find(|f| f.0 != click.0 && f.1 - f.0 <= 0x80) else { continue };
            let Some((asked, key)) = save(&s.disasm(b, e)?) else { continue };
            if asked != check { continue; }
            let own_key = s.lx_direct(&s.lx_body(check, None)?).contains(&key);
            if own_key { protocols.insert(check); } else { domains.insert(check); }
        }
        let check = one(domains, "masked_link_domain_trusted (getOnClick and the domain's save ask it)")?;
        one(protocols, "masked_link_domain_trusted: the trusted protocol's check beside it")?;
        let calls: Vec<usize> = (0..click.1.len()).filter(|&k| target(&click.1[k]) == Some(check)).collect();
        if calls.is_empty() || calls.len() > 2 || !calls.iter().all(|&k| asks_al(&click.1, k)) {
            miss!("masked_link_domain_trusted_ret: getOnClick's {} calls of {check:#x} do not all test its answer", calls.len());
        }
        Ok(Domain { check, rets: calls.iter().map(|&k| click.1[k].address + click.1[k].size as u64).collect() })
    })
}

/// Where the one call of `check` in `ins` returns to, when it then compares the answer's first word with None.
fn none_ret(ins: &[Ins], check: u64, what: &str) -> R<u64> {
    let k = one((0..ins.len()).filter(|&k| target(&ins[k]) == Some(check)), what)?;
    let given = ins[..k].iter().rev().take(6).find_map(|x| rmatch(r"rdi, (\[rsp( \+ (0x[0-9a-f]+|\d))?\])$", &x.op_str).filter(|_| x.mnemonic == "lea").map(|m| m[1].to_string()));
    let next = &ins[k + 1];
    match given {
        Some(g) if next.mnemonic == "cmp" && next.op_str == format!("qword ptr {g}, -1") => Ok(next.address),
        _ => Err(Miss::Error(format!("{what}: {:#x} does not compare the answer with None", next.address))),
    }
}

fn download(s: &Scan) -> R<Arc<(u64, u64)>> {
    s.memo("_lx_download_warning", || {
        let click = on_click(s)?;
        let path = format!("{}crates/markup/src\\suspicious_download.rs", DESKTOP_SRC.strip_suffix("desktop/").unwrap_or(DESKTOP_SRC));
        let named = s.location_funcs_any(&path);
        let check = one(s.lx_direct(&click.1).into_iter().filter(|t| named.contains(t)), "masked_link_download_warning (suspicious_download.rs, called by getOnClick)")?;
        Ok((check, none_ret(&click.1, check, "masked_link_download_ret")?))
    })
}

/// The attachment links' classifier: called where a link's fresh address could not be had, it asks the
/// download check and keeps only whether there is a warning.
fn attachment(s: &Scan) -> R<u64> {
    let check = download(s)?.0;
    let mut hits = BTreeSet::new();
    for f in s.string_funcs("attachment link: URL refresh failed") {
        for g in s.lx_direct(&s.lx_body(f, None)?).into_iter().collect::<BTreeSet<u64>>() {
            let Some((b, e)) = s.lx_fn(g).filter(|&(b, e)| b == g && e - b <= 0x100) else { continue };
            let ins = s.disasm(b, e)?;
            if ins.iter().any(|x| target(x) == Some(check)) { hits.insert(none_ret(&ins, check, "masked_link_download_attachment_ret")?); }
        }
    }
    one(hits, "masked_link_download_attachment_ret")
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

    #[test]
    fn a_save_names_its_check_and_its_key() {
        let f = ["mov rbx, rdi", "call 0x100", "test al, al", "jne 0x9", "mov rdi, r12", "call 0x200", "call 0x300"];
        assert_eq!(save(&code(&f)), Some((0x100, 0x200)));
        let mut late = f;
        late[0] = "call 0x50";                 // not the first thing it does
        assert_eq!(save(&code(&late)), None);
        let mut other = f;
        other[3] = "je 0x9";                   // saves after a yes
        assert_eq!(save(&code(&other)), None);
    }

    #[test]
    fn a_domain_call_must_test_the_answer() {
        let f = code(&["call 0x100", "jmp 0x3", "nop", "test al, al", "jne 0x9", "call 0x100", "test al, al", "jne 0x9", "call 0x100", "jmp 0x2"]);
        assert!(asks_al(&f, 0) && asks_al(&f, 5) && !asks_al(&f, 8));
    }

    #[test]
    fn a_download_call_must_compare_its_answer_with_none() {
        let f = ["lea rdi, [rsp + 0x80]", "call 0x100", "cmp qword ptr [rsp + 0x80], -1"];
        assert_eq!(none_ret(&code(&f), 0x100, "x"), Ok(2));
        for other in ["cmp qword ptr [rsp + 0x88], -1", "cmp qword ptr [rsp + 0x80], 0", "test al, al"] {
            assert!(none_ret(&code(&[f[0], f[1], other]), 0x100, "x").is_err(), "{other}");
        }
        assert!(none_ret(&code(&[f[0], f[1], f[2], f[0], f[1], f[2]]), 0x100, "x").is_err(), "two calls");
    }
}
