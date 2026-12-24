//! Phoenix's notice bar (core/notice.cpp): the "shown notice", one free text per account scope
//! (shown_notice.rs), and the bar that draws it. Only cinder-scan looks for it on Linux
//! (LINUX_RUST_ONLY). Arguments as on Windows, in System V order.
//!   - the bar's renderer uses the element id "shown-notice" (its length, 0xc, beside it) and calls
//!     shown_notice_get(out, a, b, app), a small clone of the slot: `lea rdi, [KEY]; call lookup;
//!     cmp [rax], -1`. KEY is the static that names the app-global map of slots;
//!   - KEY has three more users: dismiss (calls get, to report the failed game start), clear (its
//!     first argument is a selector: `cmp dword [rdi], 1`) and set (moves its third argument in);
//!   - the Dismiss button's click closure is dismiss's one caller: `rdi = [self]; rsi = [self + 8]`;
//!   - message_notice_new is the renderer's callee that leaves a MessageNotice without a second
//!     button (`byte [out + 0x58] = 0xff`), its colour at +0x90 and no dismiss handler at +0x80:
//!     the fields core/notice.cpp writes.
use super::util::{one, parse_int, rip_target, rmatch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

const ID: &str = "shown-notice";

struct Notice { get: u64, set: u64, clear: u64, dismiss_click: u64, render_ret: u64, new: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let n = find(s)?;
    Ok(match name {
        "shown_notice_get" => n.get,
        "shown_notice_set" => n.set,
        "shown_notice_clear" => n.clear,
        "shown_notice_dismiss_click" => n.dismiss_click,
        "shown_notice_render_ret" => n.render_ret,
        "message_notice_new" => n.new,
        _ => return Err(Miss::Error(format!("notice has no {name}"))),
    })
}

/// The static a slot lookup names: `lea rdi, [rip + KEY]` before the function's first call.
fn key(ins: &[Ins]) -> Option<u64> {
    let first = ins.iter().position(|x| x.mnemonic == "call")?;
    ins[..first].iter().find(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdi, [rip")).and_then(rip_target)
}

/// get(out, a, b, app): keeps `out`, looks KEY up with a, b and app still in their registers, and
/// writes None (-1) where the slot is empty.
fn is_get(ins: &[Ins]) -> bool {
    let Some(first) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    key(ins).is_some()
        && ins[..first].iter().all(|x| !rmatch(r"r(si|dx|cx),", &x.op_str).is_some_and(|_| x.mnemonic == "mov"))
        && ins[first..].iter().any(|x| x.mnemonic == "cmp" && x.op_str == "qword ptr [rax], -1")
}

fn is_clear(ins: &[Ins]) -> bool {
    ins.iter().take(16).any(|x| x.mnemonic == "cmp" && x.op_str == "dword ptr [rdi], 1")
}

/// set(a, b, value, app): the lookup, then the value (kept from rdx) moved into the slot it gave.
fn is_set(ins: &[Ins]) -> bool {
    let Some(first) = ins.iter().position(|x| x.mnemonic == "call") else { return false };
    let kept = ins[..first].iter().filter(|x| x.mnemonic == "mov")
        .find_map(|x| rmatch(r"(r\w+), rdx$", &x.op_str).map(|m| m[1].to_string()));
    let Some(v) = kept else { return false };
    let after: Vec<String> = ins[first + 1..].iter().take(3).map(|x| format!("{} {}", x.mnemonic, x.op_str)).collect();
    after.len() == 3 && after[..2].contains(&"mov rdi, rax".to_string()) && after[..2].contains(&format!("mov rsi, {v}"))
        && after[2].starts_with("call ")
}

/// The Dismiss closure, (self, event, window, app): `dismiss(self[0], self[1], app)` as a tail call.
fn is_dismiss_click(ins: &[Ins]) -> bool {
    let a = ins.iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(r"(r\w+), qword ptr \[rdi\]$", &x.op_str).map(|m| m[1].to_string()));
    let Some(a) = a else { return false };
    let has = |o: &str| ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == o);
    has("rsi, qword ptr [rdi + 8]") && has("rdx, rcx") && (a == "rdi" || has(&format!("rdi, {a}")))
        && ins.last().is_some_and(|x| x.mnemonic == "jmp")
}

fn is_message_notice_new(ins: &[Ins]) -> bool {
    let out: Vec<String> = ins.iter().filter(|x| x.mnemonic == "mov")
        .filter_map(|x| rmatch(r"byte ptr \[(r\w+) \+ 0x58\], 0xff$", &x.op_str).map(|m| m[1].to_string())).collect();
    out.iter().any(|r| {
        let has = |p: &str| ins.iter().any(|x| x.mnemonic == "mov" && rmatch(p, &x.op_str).is_some());
        has(&format!(r"byte ptr \[{r} \+ 0x90\], \w+$")) && has(&format!(r"qword ptr \[{r} \+ 0x80\], 0$"))
    })
}

/// Whether the reference at `ins[k]` passes ID with its length: `mov edx, 0xc` close by.
fn with_length(ins: &[Ins], k: usize) -> bool {
    let want = format!("edx, {:#x}", ID.len());
    ins[k.saturating_sub(8)..ins.len().min(k + 9)].iter().any(|x| x.mnemonic == "mov" && x.op_str == want)
}

fn find(s: &Scan) -> R<Arc<Notice>> {
    s.memo("notice", || {
        let data = s.img.sections.get(".data").copied().unwrap_or((0, 0));
        // the renderer and get
        let mut hits = BTreeSet::new();
        for st in s.strings(ID) {
            for site in s.refs(st) {
                let Some((b, _)) = s.lx_fn(site) else { continue };
                let ins = s.lx_body(b, None)?;
                let Some(k) = ins.iter().position(|x| x.address == site) else { continue };
                if !with_length(&ins, k) { continue; }
                for x in ins.iter().filter(|x| x.mnemonic == "call") {
                    let Some(t) = parse_int(&x.op_str).map(|t| t as u64) else { continue };
                    let Some((tb, te)) = s.lx_fn(t) else { continue };
                    if tb != t || te - tb > 0x60 { continue; }
                    let body = s.disasm(tb, te)?;
                    if !is_get(&body) { continue; }
                    let k = key(&body).unwrap();
                    if (data.0..data.0 + data.1).contains(&k) { hits.insert((b, t, k, x.address + x.size as u64)); }
                }
            }
        }
        let (renderer, get, key, render_ret) = one(hits, "shown_notice_get (its call in the notice bar)")?;
        // the key's other users
        let (mut set, mut clear, mut dismiss) = (Vec::new(), Vec::new(), Vec::new());
        let users: BTreeSet<u64> = s.refs(key).into_iter().filter_map(|r| s.lx_fn(r).map(|f| f.0)).filter(|&f| f != get).collect();
        for &f in &users {
            let ins = s.lx_body(f, None)?;
            if s.lx_direct(&ins).contains(&get) { dismiss.push(f); }
            else if is_clear(&ins) { clear.push(f); }
            else if is_set(&ins) { set.push(f); }
            else { miss!("notice: {f:#x} uses the shown notice in a way not known"); }
        }
        let set = one(set, "shown_notice_set")?;
        let clear = one(clear, "shown_notice_clear")?;
        let dismiss = one(dismiss, "the shown notice's dismiss")?;
        let clicks: BTreeSet<u64> = s.rel32_sites(0xE9, dismiss).into_iter().chain(s.call_sites(dismiss))
            .filter_map(|c| s.lx_fn(c)).filter(|(b, e)| e - b <= 0x20).map(|f| f.0).collect();
        let dismiss_click = one(clicks, "shown_notice_dismiss_click")?;
        if !is_dismiss_click(&s.lx_body(dismiss_click, None)?) { miss!("shown_notice_dismiss_click: {dismiss_click:#x} has another shape"); }
        let mut news = BTreeSet::new();
        for t in s.lx_direct(&s.lx_body(renderer, None)?) {
            if s.lx_fn(t).is_some_and(|(b, e)| b == t && e - b <= 0x200) && is_message_notice_new(&s.lx_body(t, None)?) { news.insert(t); }
        }
        Ok(Notice { get, set, clear, dismiss_click, render_ret, new: one(news, "message_notice_new")? })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::finders::util::asm;

    // 2.0.102170's, cut to what matters
    const GET: &str = "push rbx; mov rbx, rdi; lea rdi, [rip + 0x9a97b51]; call 0x11dbb5a0; test rax, rax; je 0x11df31bf; xor esi, esi; \
        cmp qword ptr [rax], -1; cmovne rsi, rax; mov rdi, rbx; call 0x11d8807a; jmp 0x11df31c6; mov qword ptr [rbx], 0xffffffffffffffff; \
        mov rax, rbx; pop rbx; ret ";
    const SET: &str = "push rax; mov rbx, rcx; mov r14, rdx; mov r15, rsi; mov r12, rdi; lea rdi, [rip + 0x9a97e7c]; mov rsi, r12; \
        mov rdx, r15; call 0x11dbb65f; mov rdi, rax; mov rsi, r14; call 0x1a9ca270; jmp 0x11b97750";
    const CLEAR: &str = "sub rsp, 0x38; mov rbx, rdx; mov ebp, esi; cmp dword ptr [rdi], 1; jne 0x11df3315";
    const CLICK: &str = "mov rax, qword ptr [rdi]; mov rsi, qword ptr [rdi + 8]; mov rdi, rax; mov rdx, rcx; jmp 0x11df31cb";
    const NEW: &str = "mov byte ptr [r14 + 0x90], bpl; movups xmmword ptr [r14 + 0x28], xmm0; mov byte ptr [r14 + 0x58], 0xff; \
        mov qword ptr [r14 + 0x80], 0; ret ";

    #[test]
    fn tells_the_slots_functions_apart() {
        for (name, f, own) in [("get", is_get as fn(&[Ins]) -> bool, GET), ("set", is_set, SET), ("clear", is_clear, CLEAR),
                               ("click", is_dismiss_click, CLICK), ("new", is_message_notice_new, NEW)] {
            for other in [GET, SET, CLEAR, CLICK, NEW] {
                assert_eq!(f(&asm(other)), other == own, "{name} on {other}");
            }
        }
    }

    #[test]
    fn refuses_other_fields_and_arguments() {
        assert!(!is_message_notice_new(&asm(&NEW.replace("0x58", "0x60"))));
        assert!(!is_message_notice_new(&asm(&NEW.replace("r14 + 0x80", "r15 + 0x80"))));
        assert!(!is_set(&asm(&SET.replace("mov rsi, r14", "mov rsi, r15"))));
        assert!(!is_dismiss_click(&asm(&CLICK.replace("rdx, rcx", "rdx, rsi"))));
        assert!(!is_get(&asm(&GET.replace("[rax], -1", "[rax], 0"))));
        assert!(with_length(&asm("lea rsi, [rip + 1]; mov edx, 0xc"), 0));
        assert!(!with_length(&asm("lea rsi, [rip + 1]; mov edx, 0xd"), 0));
    }
}
