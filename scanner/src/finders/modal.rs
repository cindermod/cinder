//! `_linux_modal` (phxpatch.py): modals on Linux (runtime/ui/modal.cpp), and GPUI's per-frame
//! closure. See the Python docstring for how the openers, the hook table and its builder are found.
use super::util::{esc, one, rip_target, rmatch, rsearch, Miss, Scan, R};
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub struct Modal {
    pub modal_open: u64,
    pub modal_close: u64,
    pub modal_opts_vtable_lea: u64,
    pub workspace_lookup: u64,
    pub smol_str_new: u64,
    pub window_request_frame: u64,
    /// The hook table: what returns it for an App, and the functions its builder puts into it.
    pub getter: u64,
    pub hooks: std::collections::HashMap<u64, u64>,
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
    let mut hooks = std::collections::HashMap::new();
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
