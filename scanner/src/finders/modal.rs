//! `_linux_modal` (phxpatch.py): modals on Linux (runtime/ui/modal.cpp), and GPUI's per-frame
//! closure. See the Python docstring for how the openers, the hook table and its builder are found.
//!
//! The same table has the opener of right-click menus (context_menu_open, cinder-scan only): open(&WeakEntity<Workspace>
//! (rdi), key: SmolStr (rsi), x (xmm0), y (xmm1), items: Vec (rdx), &mut App (rcx)), key and items moved in. The
//! slot is not the same on every build, so it is read from the role menu (menu_role_open), which opens that way.
use super::util::{esc, one, rip_target, rmatch, rsearch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

pub struct Modal {
    pub modal_open: u64,
    pub modal_close: u64,
    pub modal_opts_vtable_lea: u64,
    pub workspace_lookup: u64,
    pub smol_str_new: u64,
    pub window_request_frame: u64,
    /// The function that returns the hook table, and the table, slot by slot.
    getter: u64,
    hooks: HashMap<u64, u64>,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let m = find(s)?;
    Ok(match name {
        "modal_open" => m.modal_open,
        "modal_close" => m.modal_close,
        "modal_opts_vtable_lea" => m.modal_opts_vtable_lea,
        "workspace_lookup" => m.workspace_lookup,
        "smol_str_new" => m.smol_str_new,
        "window_request_frame" => m.window_request_frame,
        "context_menu_open" => context_menu_open(s, &m)?,
        _ => return Err(Miss::Error(format!("_linux_modal has no {name}"))),
    })
}

pub fn find(s: &Scan) -> R<Arc<Modal>> {
    s.memo("_linux_modal", || search(s))
}

fn search(s: &Scan) -> R<Modal> {
    let openers: BTreeSet<u64> = s.funcs_referencing("leyline::modal::ModalView")?.into_iter().map(|f| f.0).collect();
    let (mut with_opts, mut no_opts) = (Vec::new(), Vec::new());
    for &f in &openers {
        let ins = s.lx_body(f, Some(0x400))?;
        if !ins.iter().any(|x| x.mnemonic == "mov" && rmatch(r"qword ptr \[r\w+ \+ 0x30\], 0x19$", &x.op_str).is_some()) {
            continue;
        }
        for i in 0..ins.len().saturating_sub(1) {
            let x = &ins[i];
            if x.mnemonic != "call" || !x.op_str.starts_with("0x") { continue; }
            let joined = ins[i + 1..(i + 4).min(ins.len())].iter().map(|y| y.op_str.as_str()).collect::<Vec<_>>().join(" ");
            let Some(m) = rsearch(r"\[rax \+ (0x[0-9a-f]+)\]$", &joined) else { continue };
            let g = super::util::parse_int(&x.op_str).unwrap() as u64;
            let slot = super::util::parse_int(&m[1]).unwrap() as u64;
            let lea = ins[i..].iter().find(|y| y.mnemonic == "lea" && y.op_str.starts_with("r8, [rip"));
            match lea {
                Some(l) if ins.iter().any(|y| y.op_str == "ecx, 1") => with_opts.push((g, slot, l.address, rip_target(l))),
                _ => no_opts.push((f, g, slot)),
            }
            break;
        }
    }
    if with_opts.is_empty() { miss!("modal openers with options: none"); }
    let getter = one(with_opts.iter().map(|w| w.0), "modal hook table getter")?;
    let open_slot = one(with_opts.iter().filter(|w| w.0 == getter).map(|w| w.1), "modal open slot")?;
    one(with_opts.iter().map(|w| w.3), "modal options vtable")?;
    let vt_lea = with_opts.iter().map(|w| w.2).min().unwrap();
    let builder = s.lx_scan(
        &(r"\x4c\x8d[\x05\x0d\x15\x1d\x25\x2d\x35\x3d].{4}\x4c\x89[\x87\x8f\x97\x9f\xa7\xaf\xb7\xbf]".to_string()
            + &esc(&super::util::le32(open_slot as i64, "modal open slot")?)),
        None, None);
    let bf = one(builder.keys().copied(), "modal hook table builder")?;
    let mut hooks = HashMap::new();
    let ins = s.lx_body(bf, None)?;
    for w in ins.windows(2) {
        let (a, b) = (&w[0], &w[1]);
        let Some(m) = rmatch(r"qword ptr \[rdi \+ (0x[0-9a-f]+)\], (\w+)$", &b.op_str) else { continue };
        if a.mnemonic == "lea" && a.op_str.contains("[rip") && b.mnemonic == "mov" && a.op_str.split(',').next() == Some(&m[2]) {
            hooks.insert(super::util::parse_int(&m[1]).unwrap() as u64, rip_target(a).unwrap());
        }
    }
    let Some(&open) = hooks.get(&open_slot) else { miss!("modal open slot not stored by the table builder") };
    // The Escape handler: [hook A](out, ...) then `cmp byte ptr [out], 0xff`, then [hook B](ws, ptr, len, app).
    let mut close_slots = BTreeSet::new();
    for site in s.lx_callers(getter) {
        let Some(fe) = s.lx_fn(site) else { continue };
        if fe.1 - fe.0 > 0x400 { continue; }
        let body = s.disasm(fe.0, fe.1)?;
        for (i, x) in body.iter().enumerate() {
            if x.mnemonic == "call" && rmatch(r"qword ptr \[rax \+ 0x[0-9a-f]+\]$", &x.op_str).is_some()
                && body[i + 1..(i + 3).min(body.len())].iter()
                    .any(|y| y.mnemonic == "cmp" && y.op_str.starts_with("byte ptr [") && y.op_str.ends_with(", 0xff"))
            {
                for y in body.iter().skip(i + 3) {
                    if y.mnemonic != "call" { continue; }
                    if let Some(m) = rmatch(r"qword ptr \[rax \+ (0x[0-9a-f]+)\]$", &y.op_str) {
                        close_slots.insert(super::util::parse_int(&m[1]).unwrap() as u64);
                        break;
                    }
                }
            }
        }
    }
    let close_slot = one(close_slots, "modal close slot (Escape handler)")?;
    let Some(&close) = hooks.get(&close_slot) else { miss!("modal close slot not stored by the table builder") };
    let imp = s.lx_direct(&s.lx_body(open, Some(0x80))?);
    if imp.len() != 1 { miss!("modal open: {} calls", imp.len()); }
    let first = s.lx_direct(&s.lx_body(imp[0], Some(0x40))?);
    if first.is_empty() { miss!("modal open implementation: no calls"); }
    let lookup = first[0];
    let lb = s.img.read(lookup, 0x60);
    if !lb.windows(4).any(|w| w == b"\x66\x0f\x74\x05") { miss!("workspace lookup: no TypeId compare"); }
    let mut common: Option<BTreeSet<u64>> = None;
    for &(f, g, _) in &no_opts {
        if g != getter { continue; }
        let body = s.lx_body(f, Some(0x200))?;
        // calls before the hook's own `call reg` (landing pads come after it)
        let cut = body.iter().position(|x| x.mnemonic == "call" && rmatch(r"r\w+$", &x.op_str).is_some()).unwrap_or(body.len());
        let c: BTreeSet<u64> = s.lx_direct(&body[..cut]).into_iter().filter(|&t| t != getter).collect();
        common = Some(match common { None => c, Some(p) => &p & &c });
    }
    let smol = one(common.unwrap_or_default(), "smol_str_new (openers without options)")?;
    let frame = one(s.funcs_referencing("frame duration")?.into_iter().map(|f| f.0), "window_request_frame")?;
    Ok(Modal { modal_open: open, modal_close: close, modal_opts_vtable_lea: vt_lea, workspace_lookup: lookup, smol_str_new: smol, window_request_frame: frame, getter, hooks })
}

/// What the role menu hands its own (workspace, key, items, x, y) to, from the hook table.
fn context_menu_open(s: &Scan, m: &Modal) -> R<u64> {
    let role = super::navmenus::symbol(s, "menu_role_open")?;
    let Some(slot) = menu_slot(&s.lx_body(role, None)?, m.getter) else {
        miss!("context_menu_open: menu_role_open {role:#x} does not call a hook with (workspace, key, x, y, items, App)");
    };
    let Some(&open) = m.hooks.get(&slot) else { miss!("context_menu_open: slot {slot:#x} not stored by the table builder") };
    Ok(open)
}

/// The hook table's slot called with (rdi as it came, key, xmm0 and xmm1 as they came, items, what the table was asked
/// of).
fn menu_slot(ins: &[Ins], getter: u64) -> Option<u64> {
    let op = |m: &str, ops: &str| ins.iter().position(|x| x.mnemonic == m && x.op_str == ops);
    let kept = |arg: &str, to: &str| ins.iter().take(16).find_map(|x| {
        let m = if x.op_str.starts_with("dword") { "movss" } else { "mov" };
        (x.mnemonic == m).then(|| rmatch(&format!("{to}, {arg}$"), &x.op_str).map(|c| c[1].to_string())).flatten()
    });
    let (reg, mem) = (r"(rbx|rbp|r1[2-5])", r"(dword ptr \[rsp(?: \+ \w+)?\])");
    let (ws, x, y) = (kept("rdi", reg)?, kept("xmm0", mem)?, kept("xmm1", mem)?);
    let got = op("call", &super::util::hex(getter))?;
    let app = ins[..got].iter().rev().find(|i| i.op_str.starts_with("rdi, ")).and_then(|i| rmatch(r"rdi, (r\w+)$", &i.op_str).map(|m| m[1].to_string()))?;
    let (hook, slot) = ins[got..].iter().find_map(|i| (i.mnemonic == "mov").then(|| rmatch(r"(r\w+), qword ptr \[rax \+ (0x[0-9a-f]+)\]$", &i.op_str)).flatten()
        .map(|m| (m[1].to_string(), m[2].to_string())))?;
    let call = got + ins[got..].iter().position(|i| i.mnemonic == "call" && i.op_str == hook)?;
    let args = &ins[got + ins[got..call].iter().rposition(|i| i.mnemonic == "call")?..call];
    let has = |m: &str, ops: String| args.iter().any(|i| i.mnemonic == m && i.op_str == ops);
    let made = |r: &str| args.iter().any(|i| i.mnemonic == "lea" && i.op_str.starts_with(&format!("{r}, [rsp")));
    (has("mov", format!("rdi, {ws}")) && made("rsi") && made("rdx") && has("mov", format!("rcx, {app}"))
        && has("movss", format!("xmm0, {x}")) && has("movss", format!("xmm1, {y}"))).then(|| super::util::parse_int(&slot).unwrap() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2.0.102204's.
    const ROLE: &[&str] = &["sub rsp, 0x68", "mov r14, rdx", "movss dword ptr [rsp + 0xc], xmm1", "movss dword ptr [rsp + 8], xmm0", "mov rbx, rsi",
        "mov r12, rdi", "mov r15, qword ptr [rcx]", "mov bpl, 1", "mov rdi, r15", "call 0x1000", "test rax, rax", "je 0x90",
        "mov r13, qword ptr [rax + 0x6c0]", "lea rdi, [rsp + 0x30]", "call 0x2000", "lea rdi, [rsp + 0x10]", "call 0x3000",
        "lea rdx, [rsp + 0x30]", "lea rsi, [rsp + 0x50]", "mov rdi, r12", "movss xmm0, dword ptr [rsp + 8]", "movss xmm1, dword ptr [rsp + 0xc]",
        "mov rcx, r15", "call r13", "ret"];

    #[test]
    fn a_menu_is_opened_with_what_the_role_menu_got() {
        let slot = |at: usize, line: &str| {
            let mut l = ROLE.to_vec();
            l[at] = line;
            menu_slot(&lines(&l), 0x1000)
        };
        assert_eq!(slot(0, ROLE[0]), Some(0x6c0));
        assert_eq!(slot(12, "mov r13, qword ptr [rax + 0x6e0]"), Some(0x6e0));
        assert_eq!(slot(9, "call 0x4000"), None);                              // another table
        assert_eq!(slot(20, "movss xmm0, dword ptr [rsp + 0xc]"), None);       // y for x
        assert_eq!(slot(22, "mov rcx, rbx"), None);                            // not App
        assert_eq!(slot(18, "mov rsi, r14"), None);                            // no key made here
        assert_eq!(slot(23, "call r12"), None);                                // the hook isn't called
    }

    fn lines(l: &[&str]) -> Vec<Ins> {
        l.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
}
