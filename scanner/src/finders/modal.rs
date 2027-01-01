//! `_linux_modal` (phxpatch.py): modals on Linux (runtime/ui/modal.cpp), and GPUI's per-frame
//! closure. See the Python docstring for how the openers, the hook table and its builder are found.
//!
//! Unlike there, each symbol has a search of its own, so a build that changes one of them costs that one
//! only. What they share: the openers (`openers`) and the hook table (`table`).
//!
//! Since 2.0.102240 there is one more way to open a modal, a hook at a slot of its own, whose openers
//! get a key that is already made. They have nothing to say about smol_str_new.
//!
//! The same table has the opener of right-click menus (context_menu_open, cinder-scan only): open(&WeakEntity<Workspace>
//! (rdi), key: SmolStr (rsi), x (xmm0), y (xmm1), items: Vec (rdx), &mut App (rcx)), key and items moved in. The
//! slot is not the same on every build, so it is read from the role menu (menu_role_open), which opens that way.
use super::util::{esc, one, rip_target, rmatch, rsearch, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "modal_open" => modal_open(s),
        "modal_close" => modal_close(s),
        "modal_opts_vtable_lea" => Ok(openers(s)?.vt_lea),
        "workspace_lookup" => workspace_lookup(s),
        "smol_str_new" => smol_str_new(s),
        "window_request_frame" => window_request_frame(s),
        "context_menu_open" => context_menu_open(s),
        _ => Err(Miss::Error(format!("_linux_modal has no {name}"))),
    }
}

/// Phoenix's open_modal::<V> functions: who hands out the hook table, and which slots they call.
struct Openers {
    /// The function that returns the hook table.
    getter: u64,
    /// The slot of the hook that opens with options.
    open_slot: u64,
    /// The first opener's `lea` of the options' vtable.
    vt_lea: u64,
    /// The openers that don't use that slot: (function, slot).
    others: Vec<(u64, u64)>,
}

fn openers(s: &Scan) -> R<Arc<Openers>> {
    s.memo("_lx_modal_openers", || {
        let all: BTreeSet<u64> = s.funcs_referencing("leyline::modal::ModalView")?.into_iter().map(|f| f.0).collect();
        let (mut with_opts, mut no_opts) = (Vec::new(), Vec::new());
        for &f in &all {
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
        let open_slot = one(with_opts.iter().map(|w| w.1), "modal open slot")?;
        one(with_opts.iter().map(|w| w.3), "modal options vtable")?;
        let vt_lea = with_opts.iter().map(|w| w.2).min().unwrap();
        Ok(Openers { getter, open_slot, vt_lea, others: no_opts.into_iter().filter(|o| o.1 == getter).map(|o| (o.0, o.2)).collect() })
    })
}

/// The hook table, slot by slot, from the function that fills it.
fn table(s: &Scan) -> R<Arc<HashMap<u64, u64>>> {
    s.memo("_lx_modal_table", || {
        let open_slot = openers(s)?.open_slot;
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
        Ok(hooks)
    })
}

fn modal_open(s: &Scan) -> R<u64> {
    let Some(&open) = table(s)?.get(&openers(s)?.open_slot) else { miss!("modal open slot not stored by the table builder") };
    Ok(open)
}

fn modal_close(s: &Scan) -> R<u64> {
    let r = s.memo("_lx_modal_close", || {
        // The Escape handler: [hook A](out, ...) then `cmp byte ptr [out], 0xff`, then [hook B](ws, ptr, len, app).
        let mut slots = BTreeSet::new();
        for site in s.lx_callers(openers(s)?.getter) {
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
                            slots.insert(super::util::parse_int(&m[1]).unwrap() as u64);
                            break;
                        }
                    }
                }
            }
        }
        let slot = one(slots, "modal close slot (Escape handler)")?;
        let Some(&close) = table(s)?.get(&slot) else { miss!("modal close slot not stored by the table builder") };
        Ok(close)
    })?;
    Ok(*r)
}

/// What open's implementation calls first: upgrade a handle and compare its TypeId with the Workspace's.
fn workspace_lookup(s: &Scan) -> R<u64> {
    let imp = s.lx_direct(&s.lx_body(modal_open(s)?, Some(0x80))?);
    if imp.len() != 1 { miss!("modal open: {} calls", imp.len()); }
    let first = s.lx_direct(&s.lx_body(imp[0], Some(0x40))?);
    if first.is_empty() { miss!("modal open implementation: no calls"); }
    let lookup = first[0];
    let lb = s.img.read(lookup, 0x60);
    if !lb.windows(4).any(|w| w == b"\x66\x0f\x74\x05") { miss!("workspace lookup: no TypeId compare"); }
    Ok(lookup)
}

/// SmolStr::new(out, ptr, len): what every opener of one slot calls before the hook, to make the key from
/// a text, and what makes one.
fn smol_str_new(s: &Scan) -> R<u64> {
    let o = openers(s)?;
    let mut common: BTreeMap<u64, BTreeSet<u64>> = BTreeMap::new();   // slot -> called by all its openers
    for &(f, slot) in &o.others {
        let body = s.lx_body(f, Some(0x200))?;
        // calls before the hook's own `call reg` (landing pads come after it)
        let cut = body.iter().position(|x| x.mnemonic == "call" && rmatch(r"r\w+$", &x.op_str).is_some()).unwrap_or(body.len());
        let c: BTreeSet<u64> = s.lx_direct(&body[..cut]).into_iter().filter(|&t| t != o.getter).collect();
        common.entry(slot).and_modify(|p| *p = &*p & &c).or_insert(c);
    }
    let mut makers = Vec::new();
    for f in common.into_values().flatten() {
        if s.lx_fn(f).is_some() && makes_smol_str(&s.lx_body(f, None)?) { makers.push(f); }
    }
    one(makers, "smol_str_new (openers without options)")
}

/// (out, ptr, len): a short text stays inside, else the tag 0x19 and an Arc<str> with a copy of the text.
fn makes_smol_str(ins: &[Ins]) -> bool {
    let kept = |arg: &str| ins.iter().take_while(|x| x.mnemonic != "call")
        .filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(&format!(r"(r\w+), {arg}$"), &x.op_str).map(|m| m[1].to_string()));
    let (Some(out), Some(ptr), Some(len)) = (kept("rdi"), kept("rsi"), kept("rdx")) else { return false };
    let Some(k) = ins.iter().position(|x| x.mnemonic == "cmp" && x.op_str.starts_with("byte ptr [") && x.op_str.ends_with(", 0xff")) else { return false };
    let has = |m: &str, ops: String| ins[k..].iter().any(|x| x.mnemonic == m && x.op_str == ops);
    ins.len() < 0x40 && ins[..k].iter().filter(|x| x.mnemonic == "call").count() == 1 && ins[k..].iter().filter(|x| x.mnemonic == "call").count() == 2
        && has("mov", format!("rdi, {len}")) && has("mov", format!("rsi, {ptr}")) && has("mov", format!("rdx, {len}"))
        && has("mov", format!("byte ptr [{out}], 0x19"))
}

/// GPUI's closure for a frame, the one function that names its "frame duration".
pub fn window_request_frame(s: &Scan) -> R<u64> {
    let r = s.memo("_lx_request_frame", || one(s.funcs_referencing("frame duration")?.into_iter().map(|f| f.0), "window_request_frame"))?;
    Ok(*r)
}

/// What the role menu hands its own (workspace, key, items, x, y) to, from the hook table.
fn context_menu_open(s: &Scan) -> R<u64> {
    let role = super::navmenus::symbol(s, "menu_role_open")?;
    let Some(slot) = menu_slot(&s.lx_body(role, None)?, openers(s)?.getter) else {
        miss!("context_menu_open: menu_role_open {role:#x} does not call a hook with (workspace, key, x, y, items, App)");
    };
    let Some(&open) = table(s)?.get(&slot) else { miss!("context_menu_open: slot {slot:#x} not stored by the table builder") };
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

    /// 2.0.102204's, the same on 2.0.102247.
    const NEW: &[&str] = &["push r15", "push r14", "push r13", "push r12", "push rbx", "sub rsp, 0x20", "mov r14, rdx", "mov r15, rsi", "mov rbx, rdi",
        "lea r12, [rsp + 8]", "mov rdi, r12", "call 0x1000", "cmp byte ptr [r12], 0xff", "je 0x20", "mov rax, qword ptr [rsp + 0x18]",
        "mov qword ptr [rbx + 0x10], rax", "movups xmm0, xmmword ptr [rsp + 8]", "movups xmmword ptr [rbx], xmm0", "jmp 0x40",
        "mov rdi, r14", "call 0x2000", "mov r12, rax", "mov r13, rdx", "lea rdi, [rax + 0x10]", "mov rsi, r15", "mov rdx, r14", "call 0x3000",
        "mov qword ptr [rbx + 8], r12", "mov qword ptr [rbx + 0x10], r13", "mov byte ptr [rbx], 0x19", "mov rax, rbx", "add rsp, 0x20",
        "pop rbx", "pop r12", "pop r13", "pop r14", "pop r15", "ret"];

    fn with(at: usize, line: &str) -> Vec<Ins> {
        let mut l = NEW.to_vec();
        l[at] = line;
        l.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }

    #[test]
    fn a_key_is_made_from_a_text() {
        assert!(makes_smol_str(&with(0, NEW[0])));
        assert!(!makes_smol_str(&with(29, "mov byte ptr [rbx], 0x1a")));   // another tag for a long text
        assert!(!makes_smol_str(&with(12, "cmp byte ptr [r12], 0x1a")));   // or for "doesn't fit"
        assert!(!makes_smol_str(&with(7, "mov r15, rcx")));                // another argument
        assert!(!makes_smol_str(&with(8, "mov rbx, rsi")));
        assert!(!makes_smol_str(&with(26, "nop")));                        // the text isn't copied
    }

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
