//! Ports the finders for what the runtime itself uses beyond the page builders (phxpatch.py): the node
//! API, the embedded assets, the experiment evaluator, the account panel's slot, the tray icon and the
//! voice panel's status line.
use super::plugins::smol_funcs;
use super::{by_pattern, callee, callees, callers, first, has, int0, kept};
use crate::dis::Ins;
use crate::finders::util::{hex, one, parse_int, rip_target, rmatch, Miss, Scan, DESKTOP, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "ui_node_new_node" => Ok(nodes(s)?.new_node),
        "ui_node_add_cached" => Ok(nodes(s)?.add_cached),
        "ui_node_keyed_element" => Ok(nodes(s)?.keyed),
        "asset_embedded_get" => asset_get(s),
        "experiment_eval_bool" => experiment_eval(s),
        "user_panels_child_call" => user_panels_child_call(s),
        "tray_icon_load" => tray_icon_load(s),
        "rtc_panel_text" => rtc_panel_text(s),
        _ => Err(Miss::Error(format!("the system group has no {name}"))),
    }
}

// ---------------------------------------------------------------- the node API

struct Nodes { new_node: u64, add_cached: u64, keyed: u64 }

/// `_node_api`: around the reaction bar's keyed element ("reaction-bar-"):
///     node = new_node(); box = alloc(8, 8); *box = node; block = {5, box}
///     wrapper(&out, &key, &env, &block); add_cached(bar, &out)
/// new_node is the call whose result is stored into the box, the wrapper the first call after `mov
/// qword ptr [r], 5`, add_cached the next, keyed_element the wrapper's call that takes a vtable in r9.
fn nodes(s: &Scan) -> R<Arc<Nodes>> {
    s.memo("_node_api", || {
        let builders = smol_funcs(s, "reaction-bar-");
        if builders.len() != 1 { miss!("node api: expected 1 reaction bar builder, found {}", builders.len()); }
        let keys: BTreeSet<u64> = s.strings("reaction-bar-").into_iter().map(|t| t.wrapping_sub(1)).collect();
        let ins = s.lx_body(builders.into_iter().next().unwrap(), None)?;
        let Some(start) = ins.iter().position(|x| x.mnemonic == "lea" && rip_target(x).is_some_and(|t| keys.contains(&t))) else { miss!("node api: reaction bar key not found") };
        let (mut new_node, mut wrapper, mut add_cached, mut last, mut five) = (None, None, None, None, false);
        let mut results: HashMap<&str, u64> = HashMap::new();   // the register holding a call's result
        for x in &ins[start..ins.len().min(start + 120)] {
            if let Some(t) = callee(x) {
                if five && wrapper.is_none() { wrapper = Some(t); } else if wrapper.is_some() { add_cached = Some(t); break; }
                last = Some(t);
                continue;
            }
            if x.mnemonic == "mov" {
                match (x.op_str.strip_suffix(", rax"), last) {
                    (Some(_), Some(t)) if !x.op_str.contains('[') => { results.insert(first(x), t); }
                    _ => if let Some(r) = x.op_str.strip_prefix("qword ptr [rax], ") { new_node = results.get(r).copied(); }
                        else if x.op_str.starts_with("qword ptr [r") && x.op_str.ends_with("], 5") { five = true; },
                }
            } else if x.mnemonic != "nop" { last = None; }
        }
        let (Some(new_node), Some(wrapper), Some(add_cached)) = (new_node, wrapper, add_cached) else { miss!("node api: shape not found (new_node {new_node:x?}, wrapper {wrapper:x?}, add_cached {add_cached:x?})") };
        let (mut keyed, mut vtable) = (BTreeSet::new(), false);
        for x in s.lx_body(wrapper, None)? {
            if x.mnemonic == "lea" && x.op_str.starts_with("r9, [rip") { vtable = true; }
            else if let Some(t) = callee(&x) { if std::mem::take(&mut vtable) { keyed.insert(t); } }
        }
        let keyed = one(keyed, "node api: keyed element call in its wrapper")?;
        if callers(s, keyed).len() < 10 || callers(s, add_cached).len() < 50 || s.call_sites(new_node).len() < 500 { miss!("node api: a found call is not as widely used as the node API is"); }
        Ok(Nodes { new_node, add_cached, keyed })
    })
}

// ---------------------------------------------------------------- the embedded assets

/// `_asset_tables`: the descriptors {names, count, entries, count, ..} of the embedded asset bundles that
/// hold `name`: each points at a sorted table of names {ptr, len, index}.
fn asset_bundles(s: &Scan, name: &str) -> Vec<u64> {
    let (lo, n) = s.img.rdata();
    let blob = s.img.rodata_bytes();
    let (base, hi) = (s.img.base(), lo + n.min(blob.len() as u64));
    let word = |rva: u64| rva.checked_sub(lo).and_then(|o| blob.get(o as usize..(o as usize).checked_add(8)?)).map(|b| u64::from_le_bytes(b.try_into().unwrap()));
    let entry = |rva: u64| -> Option<&[u8]> {
        let (p, len, index) = (word(rva)?, word(rva + 8)?, word(rva + 16)?);
        if len == 0 || len >= 512 || index > 1 << 20 { return None; }
        let at = p.checked_sub(base)?.checked_sub(lo)? as usize;
        blob.get(at..at.checked_add(len as usize)?)
    };
    let mut out = Vec::new();
    for at in s.strings(name) {
        for i in s.pointers_to(at).into_iter().filter(|i| (lo..hi).contains(i) && word(i + 8) == Some(name.len() as u64)) {
            let (mut start, mut end) = (i, i);
            while entry(start - 24).is_some() { start -= 24; }
            while entry(end).is_some() { end += 24; }
            let count = (end - start) / 24;
            if !(0..count).map(|k| entry(start + 24 * k)).is_sorted() { continue; }
            out.extend(s.pointers_to(start).into_iter().filter(|d| (lo..hi).contains(d) && word(d + 8) == Some(count) && word(d + 24) == Some(count)));
        }
    }
    out
}

/// `sym_asset_embedded_get`: get(out, bundle, path, len) -> out, the lookup in those bundles: the call
/// the descriptor of the one holding mana/status-online.svg is passed to in rdx, that writes a Vec or
/// None (-2) to its out.
fn asset_get(s: &Scan) -> R<u64> {
    let bundles = asset_bundles(s, "mana/status-online.svg");
    if bundles.is_empty() { miss!("asset_embedded_get: no bundle holds mana/status-online.svg"); }
    let mut hits = BTreeSet::new();
    for r in bundles.into_iter().flat_map(|d| s.refs(d)) {
        let ins = s.disasm(r, r + 0x30)?;
        if !ins.first().is_some_and(|x| x.op_str.starts_with("rdx, ")) { continue; }
        hits.extend(ins[1..ins.len().min(8)].iter().find(|x| x.mnemonic == "call" || matches!(first(x), "rdx" | "edx")).and_then(callee));
    }
    let mut good = Vec::new();
    for t in hits {
        let Some((b, e)) = s.lx_fn(t).filter(|r| r.0 == t) else { continue };
        let ins = s.disasm(b, e.min(b + 0x800))?;
        let head = &ins[..ins.len().min(24)];
        let (Some(out), Some(bundle)) = (kept(head, 24, "rcx"), kept(head, 24, "rdx")) else { continue };
        let stores = |at: &str| has(&ins, "mov", |o| o.split(',').next() == Some(&format!("qword ptr [{out}{at}]")));
        let entries = has(head, "mov", |o| o.ends_with(&format!("qword ptr [{bundle} + 0x10]")) || o.ends_with("qword ptr [rdx + 0x10]"));
        if entries && stores("") && stores(" + 8") && stores(" + 0x10") && has(&ins, "mov", |o| o == format!("qword ptr [{out}], 0xfffffffffffffffe")) { good.push(t); }
    }
    one(good, "asset_embedded_get: the bundle lookup")
}

// ---------------------------------------------------------------- experiments

/// EXPERIMENT_OVERRIDES: the experiments Cinder can switch, which have to be read through the evaluator.
const EXPERIMENT_OVERRIDES: &[&str] = &["2026-11-media-picture-in-picture"];

/// `_experiment_defs`: {definition: name} for every (name, length) that points at a date-shaped
/// experiment id: the definition starts 0x10 bytes before.
fn experiment_defs(s: &Scan) -> BTreeMap<u64, String> {
    let (lo, n) = s.img.rdata();
    let blob = s.img.rodata_bytes();
    let base = s.img.base();
    let mut out = BTreeMap::new();
    for (sec, size) in s.qword_sections() {
        let found = crate::image::sweep(s.img.pool(), (size / 8).saturating_sub(1) as usize, |r| {
            let mut out = Vec::new();
            let at = sec + 8 * r.start as u64;
            let raw = s.img.read(at, 8 * (r.len() as u64 + 1));
            let word = |k: usize| u64::from_le_bytes(raw[8 * k..8 * k + 8].try_into().unwrap());
            for k in 0..(raw.len() / 8).saturating_sub(1) {
                let len = word(k + 1);
                if !(10..=100).contains(&len) { continue; }
                let Some(o) = word(k).checked_sub(base + lo).filter(|o| *o < n.saturating_sub(128)) else { continue };
                let Some(name) = blob.get(o as usize..(o + len) as usize) else { continue };
                if is_experiment(name) { out.push((at + 8 * k as u64, String::from_utf8_lossy(name).into_owned())); }
            }
            out
        });
        out.extend(found.into_iter().map(|(at, name)| (at.wrapping_sub(0x10), name)));
    }
    out
}

/// `_EXPERIMENT_NAME`: 20dd-dd-, then a lower case word with dashes.
fn is_experiment(name: &[u8]) -> bool {
    let shape = b"2000-00-";
    name.len() > shape.len() && name.starts_with(b"20") && name.iter().zip(shape).all(|(c, w)| if *w == b'-' { *c == b'-' } else { c.is_ascii_digit() })
        && name[8] != b'-' && name[8..].iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// `_call_after`: what a definition loaded into rdx at `site` is given to: the first call within 10
/// instructions, if nothing writes rdx before it.
fn given_to(s: &Scan, site: u64) -> R<Option<u64>> {
    let ins = s.disasm(site, site + 0x60)?;
    if !ins.first().is_some_and(|x| x.mnemonic == "lea" && x.op_str.starts_with("rdx,")) { return Ok(None); }
    for x in ins.iter().skip(1).take(10) {
        if x.mnemonic == "call" { return Ok(callee(x)); }
        if matches!(x.mnemonic.as_str(), "ret" | "jmp") || (matches!(x.op_str.split_once(',').map(|o| o.0), Some("rdx" | "edx" | "dx" | "dl")) && !matches!(x.mnemonic.as_str(), "cmp" | "test")) { return Ok(None); }
    }
    Ok(None)
}

/// `_experiment_eval_shape`: the evaluator keeps the definition (rdx) in a register R, tests r9b (track
/// the exposure?), and reads the values [R], the held-out list [R + 0x20] and the default [R + 0x38].
fn evaluates(s: &Scan, f: u64) -> R<bool> {
    let Some((b, e)) = super::small(s, f, 0x200) else { return Ok(false) };
    let ins = s.disasm(b, e)?;
    let keep: BTreeSet<&str> = ins.iter().take(8).filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", rdx"))
        .filter(|r| matches!(*r, "rbx" | "rsi" | "rdi" | "rbp" | "r12" | "r13" | "r14" | "r15")).collect();
    let (Some(r), 1) = (keep.first(), keep.len()) else { return Ok(false) };
    let reads = |at: &str| has(&ins, "mov", |o| o.split_once(',').is_some_and(|x| x.1.trim() == format!("qword ptr [{r}{at}]")));
    let byte = |x: &Ins, at: &str| x.mnemonic == "movzx" && x.op_str.ends_with(&format!("byte ptr [{r}{at}]"));
    let default = ins.iter().any(|x| byte(x, " + 0x38")) || ins.windows(2).any(|w| super::is(&w[0], "add", &format!("{r}, 0x38")) && byte(&w[1], ""));
    Ok(reads("") && reads(" + 8") && reads(" + 0x20") && reads(" + 0x28") && default && has(&ins, "test", |o| o == "r9b, r9b"))
}

/// `sym_experiment_eval_bool`: of the functions given 20 or more definitions, the one of that shape
/// (the bucket lookup gets many too). An experiment Cinder switches that this build has must be read
/// through it.
fn experiment_eval(s: &Scan) -> R<u64> {
    let defs = experiment_defs(s);
    let mut given: BTreeMap<u64, BTreeSet<u64>> = BTreeMap::new();
    for &d in defs.keys() {
        for site in s.refs(d) { if let Some(t) = given_to(s, site)? { given.entry(t).or_default().insert(d); } }
    }
    let most = given.values().map(|d| d.len()).max().unwrap_or(0);
    if most < 20 { miss!("experiment evaluator: no call target gets 20 or more experiment definitions ({most} at most)"); }
    let mut hits = Vec::new();
    for (&t, d) in &given { if d.len() >= 20 && evaluates(s, t)? { hits.push(t); } }
    let f = one(hits, "experiment evaluator (bool)")?;
    for name in EXPERIMENT_OVERRIDES {
        let mut mine = defs.iter().filter(|d| d.1 == name && !s.refs(*d.0).is_empty()).peekable();
        if mine.peek().is_some() && !mine.any(|d| given[&f].contains(d.0)) { miss!("experiment evaluator: {name} is not read through {f:#x} on this build"); }
    }
    Ok(f)
}

// ---------------------------------------------------------------- the account panel

/// `sym_user_panels_child_call`: where the account panel's frame region adds its card to the host, the
/// one ui_child_any(out, &host, &card) after the host's id: a `call rel32` the runtime redirects.
fn user_panels_child_call(s: &Scan) -> R<u64> {
    let mut both = &s.funcs_referencing("user-panels-host")? & &s.funcs_referencing("user-panels-card")?;
    if both.len() != 1 { miss!("user_panels_child_call: {} functions name both user-panels-host and user-panels-card", both.len()); }
    let (b, e) = both.pop_first().unwrap();
    let sites = |text: &str| -> Vec<u64> { s.strings(text).into_iter().flat_map(|t| s.refs(t)).filter(|r| (b..e).contains(r)).collect() };
    let (host, card) = (sites("user-panels-host"), sites("user-panels-card"));
    let ([host], [card]) = (&host[..], &card[..]) else { miss!("user_panels_child_call: host ids at {host:x?}, card ids at {card:x?}") };
    if card > host { miss!("user_panels_child_call: host ids at {host:x?}, card ids at {card:x?}"); }
    let child = by_pattern(s, "ui_child_any")?;
    let calls: Vec<Ins> = s.disasm(b, e)?.into_iter().filter(|x| x.address > *host && callee(x) == Some(child)).collect();
    match &calls[..] {
        [x] if x.size == 5 && s.img.bytes(x.address, 1) == Some(&[0xe8]) => Ok(x.address),
        _ => miss!("user_panels_child_call: {} ui_child_any calls after the host's id, want one call rel32", calls.len()),
    }
}

// ---------------------------------------------------------------- the tray icon

/// `_TRAY_NAMES`, back to back in .rdata.
const TRAY_NAMES: &[&str] = &["tray.png", "tray-unread.png", "tray-connected.png", "tray-speaking.png", "tray-muted.png", "tray-deafened.png"];
/// `_RDX_IMPLICIT`: instructions that use rdx without naming it.
const RDX_IMPLICIT: &[&str] = &["div", "idiv", "mulx", "cqo", "cdq", "cwd", "cmpxchg8b", "cmpxchg16b", "rdtsc", "rdtscp", "cpuid", "syscall", "rdmsr", "wrmsr", "xgetbv", "xsetbv", "rdpid", "rdpkru", "wrpkru"];

/// `_tray_icon_load`: load(out, state in dl, ..), the function that builds a table of those names on its
/// stack and picks one by the state. The state must be used for nothing else, on every path: the
/// runtime changes it for this call.
fn tray_icon_load(s: &Scan) -> R<u64> {
    let what = "tray_icon_load";
    let [base] = s.strings(&TRAY_NAMES.concat())[..] else { miss!("{what}: the tray file names are not in .rdata once") };
    let f = one(s.refs(base).into_iter().filter_map(|r| s.lx_fn(r)).map(|r| r.0), "tray_icon_load: the function that references the tray file names")?;
    let ins = s.lx_body(f, None)?;
    let names: Vec<(u64, u64)> = TRAY_NAMES.iter().scan(base, |at, n| { let here = *at; *at += n.len() as u64; Some((here, n.len() as u64)) }).collect();
    let loads = |rva: u64| ins.iter().enumerate().filter(move |(_, x)| x.mnemonic == "lea" && rip_target(x) == Some(rva)).map(|(k, _)| k);
    for &(at, _) in &names { if loads(at).next().is_none() { miss!("{what}: {f:#x} does not load the name at {at:#x}"); } }
    let picks: Vec<usize> = (1..ins.len()).filter(|&k| super::is(&ins[k - 1], "movzx", "eax, dl") && super::is(&ins[k], "shl", "eax, 4")).collect();
    let [pick] = picks[..] else { miss!("{what}: {f:#x} does not pick a 16-byte entry by dl once") };
    // the table: `mov reg, qword ptr [base + rax + D]`, each entry {ptr, len}, the first two these
    let read = ins[pick + 1..ins.len().min(pick + 3)].iter().filter(|x| x.mnemonic == "mov").find_map(|x| rmatch(r"\w+, qword ptr \[(\w+) \+ rax \+ (0x[0-9a-f]+|\d+)\]$", &x.op_str));
    let Some(read) = read else { miss!("{what}: {f:#x} does not read the picked entry from its table") };
    let (reg, at) = (&read[1], int0(&read[2]).unwrap_or(0));
    for (k, &(name, len)) in names.iter().enumerate().take(2) {
        // a write of `want` to entry k's qword at `off`
        let writes = |x: &Ins, off: u64, want: &dyn Fn(&str) -> bool| x.mnemonic == "mov" && rmatch(r"qword ptr \[(\w+) \+ (0x[0-9a-f]+|\d+)\], (\w+)$", &x.op_str)
            .is_some_and(|m| &m[1] == reg && int0(&m[2]) == Some(at + 16 * k as u64 + off) && want(&m[3]));
        if !loads(name).any(|j| ins[j + 1..ins.len().min(j + 4)].iter().any(|x| writes(x, 0, &|v| v == first(&ins[j])))) { miss!("{what}: {f:#x} does not keep {} as table entry {k}", TRAY_NAMES[k]); }
        if !ins.iter().any(|x| writes(x, 8, &|v| v.starts_with(|c: char| c.is_ascii_digit()) && int0(v) == Some(len))) { miss!("{what}: {f:#x} does not store the length of table entry {k}"); }
    }
    if let Err(why) = only_read_at(&ins, pick - 1) { miss!("{what}: {f:#x} {why}"); }
    Ok(f)
}

/// Whether, on every path from the start of `ins` until something overwrites it, rdx is read only by
/// instruction `pick`, which one of the paths reaches.
fn only_read_at(ins: &[Ins], pick: usize) -> Result<(), String> {
    let names_rdx = |o: &str| o.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).any(|w| matches!(w, "dl" | "dh" | "dx" | "edx" | "rdx"));
    let by_address: HashMap<u64, usize> = ins.iter().enumerate().map(|(k, x)| (x.address, k)).collect();
    let (mut todo, mut seen) = (vec![0], BTreeSet::new());
    while let Some(mut k) = todo.pop() {
        while k < ins.len() && seen.insert(k) {
            let x = &ins[k];
            let (m, o) = (x.mnemonic.as_str(), x.op_str.as_str());
            let comma = o.split_once(',');
            if RDX_IMPLICIT.contains(&m) || (matches!(m, "mul" | "imul") && comma.is_none()) { return Err(format!("uses the state register at {:#x} ({m} {o}, implicitly)", x.address)); }
            let dst = comma.map_or(if m == "pop" { o } else { "" }, |c| c.0);
            let kills = (matches!(m, "mov" | "lea" | "movzx" | "movsx" | "movsxd" | "pop") && matches!(dst, "rdx" | "edx")) || (m == "xor" && matches!(o, "edx, edx" | "rdx, rdx"));
            let src = if kills && matches!(m, "xor" | "pop") { "" } else { comma.map_or(o, |c| c.1) };
            if k != pick && (names_rdx(src) || (!kills && names_rdx(o))) { return Err(format!("uses the state register at {:#x} ({m} {o})", x.address)); }
            if kills { break; }
            let direct = o.starts_with("0x");
            if m == "call" || m == "ret" || (m == "jmp" && !direct) { return Err(format!("reaches {m} at {:#x} with the state still in rdx", x.address)); }
            if m.starts_with('j') && direct {
                let Some(&to) = parse_int(o).and_then(|t| by_address.get(&(t as u64))) else { return Err(format!("branches out at {:#x} with the state in rdx", x.address)) };
                todo.push(to);
                if m == "jmp" { break; }
            }
            k += 1;
        }
    }
    if seen.contains(&pick) { Ok(()) } else { Err("does not reach its pick from the start".into()) }
}

// ---------------------------------------------------------------- the voice panel's status line

/// `sym_rtc_panel_text`: rtc_panel_text.rs's function that calls rtc_status_label and is called by the
/// voice panel (its own crate from 2.0.101989 on).
fn rtc_panel_text(s: &Scan) -> R<u64> {
    let label = by_pattern(s, "rtc_status_label")?;
    let mut panel = s.location_funcs_any(&format!("{DESKTOP}discord-desktop-voice/src\\voice\\panel.rs"));
    panel.extend(s.location_funcs_any(&format!("{DESKTOP}discord-desktop-voice-view/src\\voice_panel.rs")));
    let mut hits = Vec::new();
    for f in s.location_funcs_any(&format!("{DESKTOP}discord-desktop-app-api/src\\voice\\rtc_panel_text.rs")) {
        if callees(s, f)?.contains(&label) && !callers(s, f).is_disjoint(&panel) { hits.push(f); }
    }
    let [f] = hits[..] else { miss!("rtc_panel_text: expected 1 status line of the voice panel, found [{}]", hits.iter().map(|&h| hex(h)).collect::<Vec<_>>().join(", ")) };
    Ok(f)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn experiment_names() {
        for ok in ["2026-11-media-picture-in-picture", "2026-10-a"] { assert!(is_experiment(ok.as_bytes()), "{ok}"); }
        for no in ["2026-10-", "2026-10--a", "2026-1-media", "1999-10-a", "2026-10-A", "2026-10-a b", "2026/10-a"] { assert!(!is_experiment(no.as_bytes()), "{no}"); }
    }

    fn code(ops: &[(&str, &str)]) -> Vec<Ins> {
        ops.iter().enumerate().map(|(k, o)| Ins { address: 0x1000 + k as u64, size: 1, mnemonic: o.0.into(), op_str: o.1.into() }).collect()
    }

    /// What tray_icon_load has to hold: the state (dl) is read by the pick only.
    #[test]
    fn a_register_read_in_one_place() {
        let ok = [("test", "rax, rax"), ("je", "0x1003"), ("nop", ""), ("movzx", "eax, dl"), ("mov", "edx, 5"), ("call", "0x5000"), ("ret", "")];
        assert_eq!(only_read_at(&code(&ok), 3), Ok(()));
        let with = |k: usize, op: (&'static str, &'static str)| { let mut c = ok; c[k] = op; only_read_at(&code(&c), 3) };
        assert!(with(2, ("mov", "ecx, edx")).is_err(), "read on one of the paths");
        assert!(with(2, ("cqo", "")).is_err(), "used without being named");
        assert!(with(2, ("call", "0x5000")).is_err(), "a call may read it");
        assert!(with(1, ("je", "0x9000")).is_err(), "a branch out of the function");
        assert!(with(4, ("mov", "dl, 5")).is_err(), "only part of it overwritten");
        assert!(with(0, ("jmp", "0x1004")).is_err(), "the pick is never reached");
    }
}
