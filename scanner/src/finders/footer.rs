//! Ports `_lx_footer_text` and `_lx_copy_field` (phxpatch.py): the settings footer
//! (LINUX_FOOTER_NAMES and its fields). See the Python docstrings for what each one is.
use super::util::{one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct Footer {
    copy_text: u64,
    version_child_call: u64,
    version_child: u64,
    text_new: u64,
    text_into_any: u64,
    fields: Fields,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let f = find(s)?;
    Ok(match name {
        "footer_copy_text" => f.copy_text,
        "footer_version_child_call" => f.version_child_call,
        "footer_version_child" => f.version_child,
        "footer_text_new" => f.text_new,
        "footer_text_into_any" => f.text_into_any,
        _ => return Err(Miss::Error(format!("_lx_footer_text has no {name}"))),
    })
}

/// `_lx_footer_text(img)["fields"]`.
pub fn fields(s: &Scan) -> R<Fields> { Ok(find(s)?.fields.clone()) }

fn find(s: &Scan) -> R<Arc<Footer>> { s.memo("_lx_footer_text", || search(s)) }

/// The instructions before `ins[k]`, nearest first, back to the previous call, at most `n`
/// (`args(k)` in `_lx_footer_text` with n = 4, `setup` in `_lx_copy_field` with n = 10).
fn back(ins: &[Ins], k: usize, n: usize) -> Vec<&Ins> {
    let mut out = Vec::new();
    for y in ins[k.saturating_sub(n)..k].iter().rev() {
        if y.mnemonic == "call" { break; }
        out.push(y);
    }
    out
}

/// The first capture of `pat` (anchored) in the op_str of the first `mnem` instruction that matches.
fn first_cap(ins: &[&Ins], mnem: &str, pat: &str) -> Option<String> {
    ins.iter().find_map(|y| if y.mnemonic == mnem { rmatch(pat, &y.op_str).map(|m| m[1].to_string()) } else { None })
}

/// `_lx_moved_string(ins, kv, kb)`: where the String passed in rcx to the call at kb was built, when
/// it was moved into rcx's slot just before kv (2.0.102033): `lea rcx, [rsp + A]`, `mov [rcx + 0x10], rax`
/// (rax from [rsp + B + 0x10]), `movaps [rcx], xmm0` (xmm0 from [rsp + B]), rcx unchanged up to kb.
fn moved_string(ins: &[Ins], kv: usize, kb: usize) -> Option<String> {
    let lo = kv.saturating_sub(8);
    let lea = (lo..kv).rev().find(|&j| ins[j].mnemonic == "lea"
        && rmatch(r"rcx, \[rsp \+ 0x[0-9a-f]+\]$", &ins[j].op_str).is_some())?;
    if ins[lea + 1..kb].iter().any(|x| x.op_str.starts_with("rcx,") || x.op_str.starts_with("ecx,")) {
        return None;
    }
    let (mut lo16, mut hi8): (Option<i64>, Option<i64>) = (None, None);
    let mut regs: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    for x in &ins[lo..(lea + 8).min(ins.len())] {
        if !matches!(x.mnemonic.as_str(), "mov" | "movups" | "movaps") {
            continue;
        }
        if let Some(m) = rmatch(r"(\w+), (?:xmm|q)word ptr \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str) {
            regs.insert(m[1].to_string(), parse_int(&m[2])?);
        }
        if let Some(m) = rmatch(r"(xmm|q)word ptr \[rcx( \+ 0x10)?\], (\w+)$", &x.op_str) {
            if let Some(&v) = regs.get(&m[3]) {
                if &m[1] == "xmm" && m.get(2).is_none() {
                    lo16 = Some(v);
                } else if &m[1] == "q" && m.get(2).is_some() {
                    hi8 = Some(v);
                }
            }
        }
    }
    let lo16 = lo16?;
    (hi8 == Some(lo16 + 0x10)).then(|| format!("{lo16:#x}"))
}

/// `_lx_copy_field(img, ins, k, args)`.
fn copy_field(s: &Scan, ins: &[Ins], k: usize) -> R<i64> {
    let info = first_cap(&back(ins, k, 4), "lea", r"^rsi, \[rsp \+ (0x[0-9a-f]+)\]$");
    let mut wrap: Vec<u64> = Vec::new();
    let mut j = k as i64 - 1;
    let stop = (k as i64 - 40).max(0);
    while j > stop {
        let ju = j as usize;
        j -= 1;
        if ins[ju].mnemonic != "call" { continue; }
        let setup = back(ins, ju, 10);
        // Python formats a missing info as "None", which no operand matches
        let want = info.as_ref().map(|i| format!("rdi, [rsp + {i}]"));
        if setup.iter().any(|y| y.mnemonic == "lea" && Some(&y.op_str) == want.as_ref()) {
            wrap = s.lx_direct(&ins[ju..ju + 1]);
            break;
        }
    }
    if info.is_none() || wrap.is_empty() { miss!("footer: the version info's builder not found"); }
    let calls = s.lx_direct(&s.lx_body(wrap[0], Some(0x200))?);
    for f in calls {
        let body = s.lx_body(f, None)?;
        for (i, x) in body.iter().enumerate() {
            if x.mnemonic != "call" || i < 3 { continue; }
            let pre: Vec<&Ins> = body[i.saturating_sub(4)..i].iter().collect();
            let sep = pre.iter().find(|y| y.mnemonic == "lea" && y.op_str.starts_with("rcx, [rip")).and_then(|y| rip_target(y));
            let Some(sep) = sep.filter(|&v| v != 0) else { continue };
            if !pre.iter().any(|y| y.mnemonic == "mov" && y.op_str == "r8d, 1") { continue; }
            if s.img.read(sep, 1).as_ref() != b" " { continue; }
            let out = first_cap(&pre, "lea", r"^rdi, \[rsp \+ (0x[0-9a-f]+)\]$");
            let lo = (i + 1).min(body.len());
            let hi = (i + 30).min(body.len());
            for a_i in lo..hi {
                let (a, Some(b)) = (&body[a_i], body.get(a_i + 1)) else { break };
                let Some(m) = rmatch(r"^xmmword ptr \[r\w+ \+ (0x[0-9a-f]+)\], xmm(\d+)$", &b.op_str) else { continue };
                let Some(out) = &out else { continue };
                if a.mnemonic == "movups"
                    && rmatch(&format!(r"^xmm{}, xmmword ptr \[rsp \+ {}\]$", &m[2], out), &a.op_str).is_some()
                {
                    return Ok(parse_int(&m[1]).unwrap());
                }
            }
        }
    }
    miss!("footer: the copied text's field not found")
}

/// Python's `str(v)` for an Optional int, as the Text::new error prints it.
fn py(v: Option<i64>) -> String { v.map_or("None".into(), |v| v.to_string()) }

/// `_lx_footer_text(img)`.
fn search(s: &Scan) -> R<Footer> {
    let foot = super::sites::symbol(s, "ui_site_settings_footer")?;
    let ins = s.lx_body(foot, None)?;
    let ver: BTreeSet<u64> = s.strings("settings-footer-version").into_iter().collect();
    let Some(kv) = ins.iter().position(|x| x.mnemonic == "lea" && x.op_str.contains("rip")
        && rip_target(x).is_some_and(|t| ver.contains(&t)))
    else { miss!("footer: no settings-footer-version reference") };
    let kb = (kv..(kv + 12).min(ins.len())).find(|&k| ins[k].mnemonic == "call");
    let Some(kb) = kb else { miss!("footer: the version element's builder call not as expected") };
    let slot_ins: Vec<&Ins> = ins[kv..kb].iter().collect();
    let Some(copy_slot) = first_cap(&slot_ins, "lea", r"^rcx, \[rsp \+ (0x[0-9a-f]+)\]$")
        .or_else(|| moved_string(&ins, kv, kb))
    else { miss!("footer: the version element's builder call not as expected") };
    let want = format!("rdi, [rsp + {copy_slot}]");
    let mut copy_text: Option<(usize, Vec<u64>)> = None;
    for k in (1..kv).rev() {
        if ins[k].mnemonic == "call" && back(&ins, k, 4).iter().any(|y| y.mnemonic == "lea" && y.op_str == want) {
            copy_text = Some((k, s.lx_direct(&ins[k..k + 1])));
            break;
        }
    }
    let (k, copy_text) = match copy_text {
        Some((k, c)) if !c.is_empty() && s.lx_ncallers(c[0]) == 1 => (k, c[0]),
        _ => miss!("footer: the copied text's builder not found"),
    };
    let copy_field = copy_field(s, &ins, k)?;
    let (mut moved, mut row_bytes, mut site): (Option<String>, Option<i64>, Option<&Ins>) = (None, None, None);
    for k in kb + 1..(kb + 120).min(ins.len()) {
        let x = &ins[k];
        if x.mnemonic != "call" { continue; }
        let prev = back(&ins, k, 4);
        let size = first_cap(&prev, "mov", r"^edx, (0x[0-9a-f]+)$").and_then(|v| parse_int(&v));
        let dest = first_cap(&prev, "mov", r"^rdi, (r\w+)$");
        if let Some(m) = &moved {
            let w = format!("rdx, {m}");
            if prev.iter().any(|y| y.mnemonic == "mov" && y.op_str == w) {
                site = Some(x);
                break;
            }
        }
        if let (Some(sz), Some(d)) = (size, dest) {
            if sz != 0 && s.lx_direct(&ins[k..k + 1]).is_empty() {   // memcpy: outside the image
                moved = Some(d);
                row_bytes = Some(sz);
            }
        }
    }
    let site = match site {
        Some(x) => {
            let b = s.img.read(x.address, 2);
            if b.first() == Some(&0xe8) || b.as_ref() == b"\xff\x15" { x } else { miss!("footer: the build line row's child call not found") }
        }
        None => miss!("footer: the build line row's child call not found"),
    };
    let mut news = BTreeSet::new();
    let targets: BTreeSet<u64> = s.lx_direct(&ins).into_iter().collect();
    for t in targets {
        let Some(fe) = s.lx_fn(t) else { continue };
        if fe.1 - fe.0 > 0x300 { continue; }
        let (mut word, mut zero) = (None, None);
        for x in s.disasm(fe.0, fe.1)? {
            if x.mnemonic != "mov" { continue; }
            if let Some(m) = rmatch(r"^word ptr \[r\w+ \+ (0x[0-9a-f]+)\], [a-z]\w*$", &x.op_str) { word = parse_int(&m[1]); }
            if let Some(m) = rmatch(r"^dword ptr \[r\w+ \+ (0x[0-9a-f]+)\], 0$", &x.op_str) { zero = parse_int(&m[1]); }
        }
        if let (Some(_), Some(z)) = (word, zero) { news.insert((t, z)); }
    }
    let (new, colour_off) = one(news, "footer Text::new")?;
    let k = ins.iter().position(|x| x.mnemonic == "call" && s.lx_direct(std::slice::from_ref(x)) == [new]).unwrap();
    let bk = &ins[k.saturating_sub(6)..k];
    let fwd = &ins[(k + 1).min(ins.len())..(k + 12).min(ins.len())];
    let (mut variant, mut loc, mut colour, mut size, mut into_any) = (None, None, None, None, None);
    for x in bk {
        if x.mnemonic == "mov" {
            if let Some(m) = rmatch(r"^esi, (0x[0-9a-f]+|\d+)$", &x.op_str) { variant = py_int0(&m[1]); }
        }
        if x.mnemonic == "lea" && x.op_str.starts_with("rcx, [rip") { loc = rip_target(x).map(|v| v as i64); }
    }
    let colour_pat = format!(r"^dword ptr \[r\w+ \+ {colour_off:#x}\], (0x[0-9a-f]+|\d+)$");
    for x in fwd {
        if x.mnemonic == "mov" {
            if let Some(m) = rmatch(&colour_pat, &x.op_str) { colour = py_int0(&m[1]); }
            if let Some(m) = rmatch(r"^edx, (0x[0-9a-f]+)$", &x.op_str) { size = parse_int(&m[1]); }
        }
        if size.is_some_and(|v| v != 0) && x.mnemonic == "call" && x.op_str.starts_with("0x") {
            into_any = parse_int(&x.op_str);
            break;
        }
    }
    let (Some(variant), Some(loc), Some(colour), Some(size), Some(into_any)) = (variant, loc, colour, size, into_any) else {
        miss!("footer: Text::new call not as expected ({}, {}, {}, {}, {})", py(variant), py(loc), py(colour), py(size), py(into_any))
    };
    let want = format!("edx, {size:#x}");
    if !s.lx_body(into_any as u64, Some(0x40))?.iter().any(|x| x.mnemonic == "mov" && x.op_str == want) {
        miss!("footer: the Text into_any does not move a Text");
    }
    let child = s.lx_direct(std::slice::from_ref(site));
    let Some(&child) = child.first() else { miss!("footer: the build line row's child call has no target") };
    let fields: Fields = [
        ("footer_text_variant", variant), ("footer_text_colour_off", colour_off), ("footer_text_colour", colour),
        ("footer_text_bytes", size), ("footer_text_loc", loc), ("footer_row_bytes", row_bytes.unwrap()),
        ("footer_copy_field", copy_field),
    ].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    Ok(Footer {
        copy_text, version_child_call: site.address, version_child: child, text_new: new,
        text_into_any: into_any as u64, fields,
    })
}

/// Python's `int(s, 0)` for capstone's immediates ("0x1f" or "5").
fn py_int0(s: &str) -> Option<i64> {
    if s.starts_with("0x") { parse_int(s) } else { s.parse().ok() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dis::tests::code;

    /// The footer of canary 2.0.102033: the String moved into the slot that goes along in rcx.
    fn moved(before: &str, after: &str) -> Option<String> {
        let ins = code(&format!("10 nop\n{before}20 mov r13b, 1\n30 lea rsi, [rip + 0x1000]\n34 lea rdi, [rsp + 0x2e0]\n{after}3c mov edx, 0x17\n40 call 0x900"));
        let at = |f: &dyn Fn(&Ins) -> bool| ins.iter().position(f).unwrap();
        moved_string(&ins, at(&|x| x.op_str.starts_with("rsi, [rip")), at(&|x| x.mnemonic == "call"))
    }
    const LEA: &str = "18 lea rcx, [rsp + 0xa60]\n";
    const LOAD_HI: &str = "18 mov rax, qword ptr [rsp + 0x248]\n";
    const STORE_HI: &str = "18 mov qword ptr [rcx + 0x10], rax\n";
    const LOAD_LO: &str = "18 movups xmm0, xmmword ptr [rsp + 0x238]\n";
    const STORE_LO: &str = "18 movaps xmmword ptr [rcx], xmm0\n";

    #[test]
    fn the_copied_text_may_be_moved_into_its_slot() {
        let slot = Some("0x238".to_string());
        assert_eq!(moved(&[LOAD_HI, LEA, STORE_HI, LOAD_LO, STORE_LO].concat(), ""), slot);
        assert_eq!(moved(&[LEA, LOAD_LO, STORE_LO, LOAD_HI, STORE_HI].concat(), ""), slot);   // its halves the other way round
        // the last qword from another String
        assert_eq!(moved(&[&LOAD_HI.replace("0x248", "0x250"), LEA, STORE_HI, LOAD_LO, STORE_LO].concat(), ""), None);
        assert_eq!(moved(&[LEA, LOAD_LO, STORE_LO].concat(), ""), None);                      // only its first 16 bytes
        assert_eq!(moved(&[LOAD_HI, LEA, STORE_HI, LOAD_LO, STORE_LO].concat(), "38 mov rcx, rbx\n"), None);   // rcx set again
        assert_eq!(moved(&[LOAD_HI, "18 lea rcx, [rbx]\n", STORE_HI, LOAD_LO, STORE_LO].concat(), ""), None);   // not a stack slot
        assert_eq!(moved(&[LOAD_HI, LOAD_LO].concat(), ""), None);                            // 2.0.101989 passes it later
    }
}
