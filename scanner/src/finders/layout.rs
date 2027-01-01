//! Where a build keeps the parts of a menu item, read from the code that writes them
//! (runtime/ui/nav_menus.cpp and runtime/core/context_menu.cpp).
//!
//! The runtime knows the layouts up to 2.0.102220 by their sizes. 2.0.102221 moved every part, so for a size
//! the runtime doesn't know the finders give each offset as a field:
//!   - an item of the message, user, channel, group DM, role, profile and search menus: its label from the
//!     constructor's template, which copies the label's three words in; its id, icon, second icon, disabled
//!     flag and danger variant from the small functions with which the message menu sets them. Each of
//!     those looks at the item's tag and writes at `item + 0x20 + K` for a plain one;
//!   - a record of the server menu: see navmenus.rs `record`.
//!
//! Every offset is checked against what the constructor writes there in a new item (no id, no icon, not
//! disabled, plain).
use super::util::{one, parse_int, rmatch, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};

/// An item's parts, as offsets into it.
#[derive(Clone, Debug, PartialEq)]
pub struct ItemLayout {
    pub label: i64,
    pub id: i64,
    pub icon: i64,
    /// The icon 2.0.102221 added: stock items have it beside the other one.
    pub icon_2: Option<i64>,
    pub disabled: i64,
    pub danger: i64,
}

/// Where a plain item's template begins (the constructor moves it there: `lea rdi, [item + 0x20]`).
pub const TEMPLATE: i64 = 0x20;

/// A register's full name and how many of its bytes this name stands for.
pub fn family(reg: &str) -> Option<(String, usize)> {
    let old = |r: &str| matches!(r, "ax" | "bx" | "cx" | "dx" | "si" | "di" | "bp" | "sp");
    if let Some(n) = reg.strip_prefix('r').filter(|n| n.starts_with(|c: char| c.is_ascii_digit())) {
        let digits = n.trim_end_matches(|c: char| c.is_ascii_alphabetic());
        let width = match &n[digits.len()..] { "" => 8, "d" => 4, "w" => 2, "b" => 1, _ => return None };
        return Some((format!("r{digits}"), width));
    }
    if let Some(r) = reg.strip_prefix('r').filter(|r| old(r)) { return Some((format!("r{r}"), 8)); }
    if let Some(r) = reg.strip_prefix('e').filter(|r| old(r)) { return Some((format!("r{r}"), 4)); }
    if old(reg) { return Some((format!("r{reg}"), 2)); }
    let r = reg.strip_suffix('l')?;
    let full = if r.len() == 1 { format!("{r}x") } else { r.to_string() };
    old(&full).then(|| (format!("r{full}"), 1))
}

/// The bytes a constructor stores at `[base + K]`, where they are plain numbers: K -> byte. Follows
/// numbers through registers (`mov cl, 0xff; mov byte ptr [rbx + 0x218], cl`), in a function without
/// loops or branches before its `ret`.
pub fn stores(ins: &[Ins], base: &str) -> BTreeMap<i64, u8> {
    let mut regs: BTreeMap<String, Vec<u8>> = BTreeMap::new();   // the low bytes that are known
    let mut out = BTreeMap::new();
    let to = format!(r"(byte|word|dword|qword|xmmword) ptr \[{base}(?: \+ (0x[0-9a-f]+|[0-9]))?\], (\S+)$");
    for x in ins {
        if x.mnemonic == "ret" { break; }
        if x.mnemonic == "call" { regs.clear(); continue; }
        if let Some(m) = rmatch(&to, &x.op_str).filter(|_| x.mnemonic.starts_with("mov")) {
            let at = m.get(2).map_or(0, |v| parse_int(v.as_str()).unwrap());
            let n = match &m[1] { "byte" => 1, "word" => 2, "dword" => 4, "qword" => 8, _ => 16 };
            let value = match family(&m[3]) {
                Some((r, _)) => regs.get(&r).cloned().unwrap_or_default(),
                None => parse_int(&m[3]).map_or(Vec::new(), |v| v.to_le_bytes().to_vec()),
            };
            for k in 0..n {
                match value.get(k as usize) {
                    Some(&b) => { out.insert(at + k, b); }
                    None => { out.remove(&(at + k)); }
                }
            }
            continue;
        }
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        if matches!(dst, "ah" | "bh" | "ch" | "dh") { regs.clear(); }
        let Some((r, width)) = family(dst).filter(|_| x.mnemonic != "push") else { continue };
        let value = match x.mnemonic.as_str() {
            "xor" if dst == src => Some(0),
            "mov" | "movabs" => parse_int(src).filter(|_| family(src).is_none()),
            _ => None,
        };
        match value {
            Some(v) => {
                // A 4-byte write clears the rest of the register, a smaller one leaves it.
                let new = if width == 4 { (v as u32 as u64).to_le_bytes() } else { v.to_le_bytes() };
                let known = if width >= 4 { 8 } else { width };
                let mut old = regs.remove(&r).unwrap_or_default();
                if old.len() < known { old = vec![0; known]; }
                old[..known].copy_from_slice(&new[..known]);
                regs.insert(r, old);
            }
            None => { regs.remove(&r); }
        }
    }
    out
}

/// Whether the constructor leaves exactly these bytes at `at`.
pub fn writes(made: &BTreeMap<i64, u8>, at: i64, bytes: &[u8]) -> bool {
    bytes.iter().enumerate().all(|(k, b)| made.get(&(at + k as i64)) == Some(b))
}

/// Where a template constructor, (out, &label, ...), puts the label's 24 bytes: `movups xmm0, [rsi]`,
/// then `movups [out + L], xmm0`, and the third word at L + 0x10.
pub fn template_label(ins: &[Ins]) -> R<i64> {
    if !ins.iter().take(3).any(|x| x.mnemonic == "mov" && x.op_str == "rax, rdi") { miss!("the menu item's template does not keep where it goes"); }
    let mut found = BTreeSet::new();
    for w in ins.windows(2) {
        if w[0].mnemonic != "movups" || w[0].op_str != "xmm0, xmmword ptr [rsi]" || w[1].mnemonic != "movups" { continue; }
        let Some(m) = rmatch(r"xmmword ptr \[rax \+ (0x[0-9a-f]+)\], xmm0$", &w[1].op_str) else { continue };
        let at = parse_int(&m[1]).unwrap();
        if ins.iter().any(|x| x.mnemonic == "mov" && rmatch(&format!(r"qword ptr \[rax \+ {:#x}\], r\w+$", at + 0x10), &x.op_str).is_some()) { found.insert(at); }
    }
    one(found, "the menu item template's label")
}

/// What one of the small functions that set a part of an item sets.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Part { Icon, Enabled, Byte }

/// `set(out, item, value)` for `size`-byte items: where in the template it writes, and what. The item's
/// tag picks the template's place (0x20 in a plain item, 0x30 in one with a submenu); then one store at
/// `[item + place + K]`, a u16 (an icon), `!value` as a byte (the disabled flag) or a byte as it is.
pub fn setter(ins: &[Ins], size: u64) -> Option<(Part, i64)> {
    let end = ins.iter().position(|x| x.mnemonic == "ret")?;
    let ins = &ins[..end];
    let has = |mn: &str, op: &str| ins.iter().any(|x| x.mnemonic == mn && x.op_str == op);
    if end > 32 || !has("mov", "rcx, qword ptr [rsi]") || !has("sub", "rcx, 2") || !has("mov", "eax, 0x20") || !has("mov", "eax, 0x30")
        || !has("mov", &format!("edx, {size:#x}")) || !has("mov", "rdi, rbx") { return None; }
    let mut puts = ins.iter().enumerate().filter_map(|(k, x)| {
        let m = rmatch(r"(byte|word|dword|qword|xmmword) ptr \[rsi \+ rax \+ (0x[0-9a-f]+)\], (\S+)$", &x.op_str)?;
        Some((k, m[1].to_string(), parse_int(&m[2])?, m[3].to_string()))
    });
    let (k, width, at, value) = puts.next()?;
    if puts.next().is_some() { return None; }
    let flipped = k > 0 && ins[k - 1].mnemonic == "xor" && ins[k - 1].op_str == "dl, 1";
    match (width.as_str(), value.as_str(), flipped) {
        ("word", "dx", false) => Some((Part::Icon, at)),
        ("byte", "dl", true) => Some((Part::Enabled, at)),
        ("byte", "dl", false) => Some((Part::Byte, at)),
        _ => None,
    }
}

/// Where `set_id(out, item, id SmolStr)` puts the id in the template: `lea R, [item + rax]; add R, K`,
/// then the id's 16 bytes at [R] and its last word at [R + 0x10].
pub fn id_setter(ins: &[Ins], size: u64) -> Option<i64> {
    let has = |mn: &str, pat: &str| ins.iter().any(|x| x.mnemonic == mn && rmatch(pat, &x.op_str).is_some());
    if !has("mov", "eax, 0x20$") || !has("mov", "eax, 0x30$") || !has("mov", &format!("edx, {size:#x}$")) { return None; }
    let found: BTreeSet<i64> = ins.windows(2).filter_map(|w| {
        let m = rmatch(r"(r\w+), \[r\w+ \+ rax\]$", &w[0].op_str).filter(|_| w[0].mnemonic == "lea" && w[1].mnemonic == "add")?;
        let k = rmatch(&format!(r"{}, (0x[0-9a-f]+)$", &m[1]), &w[1].op_str)?;
        (has("movups", &format!(r"xmmword ptr \[{}\], xmm0$", &m[1])) && has("mov", &format!(r"qword ptr \[{} \+ 0x10\], r\w+$", &m[1])))
            .then(|| parse_int(&k[1]).unwrap())
    }).collect();
    if found.len() == 1 { found.into_iter().next() } else { None }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn code(lines: &str) -> Vec<Ins> {
        lines.lines().enumerate().map(|(k, l)| {
            let (mnemonic, op_str) = l.trim().split_once(' ').unwrap_or((l.trim(), ""));
            Ins { address: k as u64, size: 1, mnemonic: mnemonic.into(), op_str: op_str.into() }
        }).collect()
    }

    /// 2.0.102221's template, cut to the parts that matter.
    const TEMPLATE_NEW: &str = "mov rax, rdi\nmov dil, 0xff\nmov byte ptr [rax + 0xf0], dil\nmovups xmm0, xmmword ptr [rsi]\n\
        movups xmmword ptr [rax + 0xd8], xmm0\nmov rsi, qword ptr [rsi + 0x10]\nmov qword ptr [rax + 0xe8], rsi\nxor esi, esi\n\
        mov byte ptr [rax + 0x22e], dl\nmov byte ptr [rax + 0x23c], sil\nmov word ptr [rax + 0x220], 0xffff\n\
        mov qword ptr [rax + 0x222], 0xffffffffffffffff\nmov qword ptr [rax + 0x231], rsi\nret";

    #[test]
    fn a_templates_bytes_are_followed_through_registers() {
        let ins = code(TEMPLATE_NEW);
        assert_eq!(template_label(&ins).unwrap(), 0xd8);
        let made = stores(&ins, "rax");
        assert!(writes(&made, 0xf0, &[0xff]) && writes(&made, 0x220, &[0xff, 0xff]) && writes(&made, 0x226, &[0xff, 0xff]));
        assert!(writes(&made, 0x231, &[0; 8]) && writes(&made, 0x23c, &[0]) && !writes(&made, 0x22e, &[0]));
        assert!(!made.contains_key(&0xd8) && !made.contains_key(&0xe8));   // the label is no number
        assert!(template_label(&code(&TEMPLATE_NEW.replace("[rax + 0xe8], rsi", "[rax + 0xf8], rsi"))).is_err());
    }

    #[test]
    fn registers_keep_the_bytes_a_small_write_leaves() {
        let made = stores(&code("xor eax, eax\nmov al, 5\nmov dword ptr [rbx + 0x10], eax\nmovabs rax, 0xff000000ffffffff\nmov qword ptr [rbx], rax\nmov r14w, 0x258\nmov dword ptr [rbx + 8], r14d"), "rbx");
        assert!(writes(&made, 0x10, &[5, 0, 0, 0]) && writes(&made, 0, &[0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0xff]));
        assert!(writes(&made, 8, &[0x58, 2]) && !made.contains_key(&10));
        assert!(stores(&code("mov cl, 1\ncall 0x100\nmov byte ptr [rbx + 1], cl"), "rbx").is_empty());
    }

    pub const SETTER: &str = "push rbx\nmov rbx, rdi\nmov rcx, qword ptr [rsi]\nsub rcx, 2\nmov eax, 1\ncmovae rax, rcx\ntest rax, rax\nje 0x10\n\
        cmp rax, 1\njne 0x20\nmov eax, 0x30\njmp 0x18\nmov eax, 0x20\nmov word ptr [rsi + rax + 0x220], dx\nmov edx, 0x270\nmov rdi, rbx\n\
        call qword ptr [rip + 0x100]\nmov rax, rbx\npop rbx\nret";

    #[test]
    fn each_setter_says_what_it_sets() {
        assert_eq!(setter(&code(SETTER), 0x270), Some((Part::Icon, 0x220)));
        assert_eq!(setter(&code(SETTER), 0x220), None);   // items of another size
        let byte = SETTER.replace("mov word ptr [rsi + rax + 0x220], dx", "mov byte ptr [rsi + rax + 0x23c], dl");
        assert_eq!(setter(&code(&byte), 0x270), Some((Part::Byte, 0x23c)));
        let flag = SETTER.replace("mov word ptr [rsi + rax + 0x220], dx", "xor dl, 1\nmov byte ptr [rsi + rax + 0x231], dl");
        assert_eq!(setter(&code(&flag), 0x270), Some((Part::Enabled, 0x231)));
        let two = SETTER.replace("mov edx, 0x270", "mov word ptr [rsi + rax + 0x222], dx\nmov edx, 0x270");
        assert_eq!(setter(&code(&two), 0x270), None);
        let fixed = SETTER.replace("mov word ptr [rsi + rax + 0x220], dx", "mov byte ptr [rsi + rax + 0x23c], 2");
        assert_eq!(setter(&code(&fixed), 0x270), None);
    }

    #[test]
    fn the_id_goes_where_the_lea_and_the_add_say() {
        let set = "mov eax, 0x30\njmp 0x5\nmov eax, 0x20\nlea r12, [r15 + rax]\nadd r12, 0xf0\nmov rdi, r12\ncall 0x100\n\
            mov rax, qword ptr [r14 + 0x10]\nmov qword ptr [r12 + 0x10], rax\nmovups xmm0, xmmword ptr [r14]\nmovups xmmword ptr [r12], xmm0\nmov edx, 0x270\nret";
        assert_eq!(id_setter(&code(set), 0x270), Some(0xf0));
        assert_eq!(id_setter(&code(set), 0x220), None);
        assert_eq!(id_setter(&code(&set.replace("movups xmmword ptr [r12], xmm0", "movups xmmword ptr [r13], xmm0")), 0x270), None);
    }
}
