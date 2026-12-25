//! What a screen reader is told: accesskit's node properties and where gpui's elements keep theirs. For
//! platform/linux/a11y_text.cpp (no invisible marks in names) and ui/native_page.cpp (names and roles of plugins'
//! own elements). cinder-scan only (patcher/cinder_symbols.py LINUX_RUST_ONLY). The same code on 2.0.101686 and
//! 2.0.101989.
//!
//!   - a11y_node_set: accesskit's `Properties::set(&mut self, PropertyId: sil, PropertyValue: &rdx)`, which every property
//!     but the role and the flags goes through. It is one of the few functions with a panic Location in accesskit's lib.rs:
//!     it looks the property (87 of them, `cmp sil, 0x56`) up in the node's index at +0x18.
//!   - `Interactivity::write_a11y(self, node: rsi)`, not in the map: the one caller that sets AuthorId, Label, Description
//!     and RoleDescription from four SharedStrings in a row, each only when its first byte isn't 0xff (None). Where it
//!     tests the label's is the field a11y_label (from the Interactivity).
//!   - its own callers, gpui's element prepaints, read the element's role: a11y_role, 0xff for none, and 0xe
//!     (GenericContainer) as good as none. They write it into the new node, whose address they pass on: a11y_node_role.
use super::util::{one, parse_int, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// PropertyId's Label, and the four SharedStrings in the order they stand in the element.
const LABEL: usize = 1;
const NAMES: [&str; 4] = ["esi, 0x13", "esi, 0xf", "esi, 0x10", "esi, 0x19"];

pub struct A11y { set: u64, label: u64, role: u64, node_role: u64 }

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "a11y_node_set" => Ok(find(s)?.set),
        _ => Err(Miss::Error(format!("a11y has no {name}"))),
    }
}

pub fn fields(s: &Scan) -> R<Fields> {
    let a = find(s)?;
    Ok(vec![("a11y_label".into(), a.label as i64), ("a11y_role".into(), a.role as i64), ("a11y_node_role".into(), a.node_role as i64)])
}

fn find(s: &Scan) -> R<Arc<A11y>> { s.memo("access", || search(s)) }

fn op(x: &Ins) -> (&str, &str) { (x.mnemonic.as_str(), x.op_str.as_str()) }

/// The functions that call `f`, each with its call sites.
fn callers(s: &Scan, f: u64) -> BTreeMap<(u64, u64), BTreeSet<u64>> {
    let mut out: BTreeMap<(u64, u64), BTreeSet<u64>> = BTreeMap::new();
    for site in s.lx_callers(f) {
        if let Some(func) = s.lx_fn(site) { out.entry(func).or_default().insert(site); }
    }
    out
}

/// The offsets of the four strings when `ins` is write_a11y: before each of the calls at `sites`, the property and the
/// `cmp byte ptr [r + off], 0xff` that skips it, and the kind 3 of a String.
fn names(ins: &[Ins], sites: &BTreeSet<u64>) -> Option<[u64; 4]> {
    let mut out = [0u64; 4];
    for (k, _) in ins.iter().enumerate().filter(|(_, x)| sites.contains(&x.address)) {
        let before = &ins[k.saturating_sub(45)..k];
        let Some(i) = before.iter().rev().take(4).map(op).find(|o| o.0 == "mov" && o.1.starts_with("esi, "))
            .and_then(|o| NAMES.iter().position(|n| *n == o.1)) else { continue };
        let guard = before.iter().rposition(|x| x.mnemonic == "cmp" && x.op_str.ends_with(", 0xff"))?;
        let off = rmatch(r"byte ptr \[r\w+ \+ (0x[0-9a-f]+)\], 0xff$", &before[guard].op_str).and_then(|m| parse_int(&m[1]))?;
        let string = before[guard..].iter().any(|x| x.mnemonic == "mov" && x.op_str.starts_with("byte ptr [rsp") && x.op_str.ends_with(", 3"));
        if !string || out[i] != 0 { return None; }
        out[i] = off as u64;
    }
    (out[0] != 0 && (1..4).all(|i| out[i] == out[i - 1] + 0x18)).then_some(out)
}

/// `(role in the element, role in the node)` from a caller of write_a11y.
fn roles(ins: &[Ins], sites: &BTreeSet<u64>) -> Option<(u64, u64)> {
    let k = ins.iter().position(|x| sites.contains(&x.address))?;
    let node = ins[..k].iter().rev().take(4).find_map(|x| (x.mnemonic == "lea").then(|| rmatch(r"^rsi, \[rsp \+ (0x[0-9a-f]+)\]$", &x.op_str)
        .and_then(|m| parse_int(&m[1]))).flatten())?;
    let before = &ins[k.saturating_sub(80)..k];
    let mut found = None;
    for (j, x) in before.iter().enumerate() {
        let Some(m) = (x.mnemonic == "movzx").then(|| rmatch(r"^(e\w+), byte ptr \[r\w+ \+ (0x[0-9a-f]+)\]$", &x.op_str)).flatten() else { continue };
        let next = &before[j + 1..];
        let is = |v: &str| next.iter().take(8).any(|y| y.mnemonic == "cmp" && y.op_str == format!("{}, {v}", &m[1]));
        if !is("0xe") || !is("0xff") { continue; }
        // `mov byte ptr [rsp + node + role], al`
        let low = match &m[1] { "eax" => "al", "ecx" => "cl", "edx" => "dl", "ebx" => "bl", _ => continue };
        let at = next.iter().filter(|y| y.mnemonic == "mov").find_map(|y| rmatch(r"^byte ptr \[rsp \+ (0x[0-9a-f]+)\], (\w+)$", &y.op_str)
            .filter(|c| &c[2] == low).and_then(|c| parse_int(&c[1])))?;
        if found.is_some() || at <= node { return None; }
        found = Some((parse_int(&m[2])? as u64, (at - node) as u64));
    }
    found
}

/// accesskit's lib.rs as panic Locations name it, whatever its version.
fn paths(s: &Scan) -> BTreeSet<String> {
    const CRATE: &str = "external/+desktop_crates+ld_desktop_crates__accesskit-0.";
    s.strings(CRATE).into_iter().filter_map(|at| {
        let text = String::from_utf8_lossy(&s.img.read(at, 120)).into_owned();
        rmatch(r"^[\w/+.-]*?__accesskit-0\.[0-9.]+/src/lib\.rs", &text).map(|m| m[0].to_string())
    }).collect()
}

fn search(s: &Scan) -> R<A11y> {
    let mut hits = Vec::new();
    for path in paths(s) {
        for f in s.location_funcs_any(&path) {
            let (b, e) = s.func_of(f)?;
            if e - b > 0x200 { continue; }
            let ins = s.disasm(b, e)?;
            if !ins.iter().any(|x| op(x) == ("cmp", "sil, 0x56"))
                || !ins.iter().any(|x| rmatch(r"^e\w+, byte ptr \[rdi \+ r\w+ \+ 0x18\]$", &x.op_str).is_some()) { continue; }
            for ((cb, ce), sites) in callers(s, b) {
                if sites.len() < 4 || ce - cb > 0x2000 { continue; }
                if let Some(n) = names(&s.disasm(cb, ce)?, &sites) { hits.push((b, cb, n[LABEL])); }
            }
        }
    }
    let (set, write, label) = one(hits, "Interactivity::write_a11y")?;
    let mut found = BTreeSet::new();
    let mut n = 0;
    for ((b, e), sites) in callers(s, write) {
        if let Some(r) = roles(&s.disasm(b, e)?, &sites) { found.insert(r); n += 1; }
    }
    if n < 2 { miss!("a11y role: only {n} of write_a11y's callers read one"); }
    let (role, node_role) = one(found, "a11y role")?;
    if !(0x400..0x1000).contains(&role) || !(0x70..0x100).contains(&node_role) {
        miss!("a11y role: {role:#x} in the element, {node_role:#x} in the node");
    }
    Ok(A11y { set, label, role, node_role })
}
