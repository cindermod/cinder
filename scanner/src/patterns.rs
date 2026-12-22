//! Finds functions by byte pattern, as phxpatch.py's pattern_copies does with native_patterns.py: the
//! start of a function with every part that moves between builds left open, plus what else must hold
//! (where a call goes, what an operand points at, what the function refers to). And by anchor rule
//! (anchor_rules.py): the function that shares the most source files and strings with the one the
//! rule was made from.
//!
//! The tables are data (src/tables, written by gen_tables.py). What the engine has to know about
//! instructions is `Arch`: another processor needs its own table and its own `Arch`, nothing else.
//! A pattern can leave single bits open (`Bytes`), as ARM64 needs, whose branches keep the opcode and
//! the distance in the same byte.
use crate::finders::util::{hex, par_map_by, rip_target, Miss, Scan, R, SRC_RENAMES};
use crate::miss;
use capstone::prelude::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

/// One entry of native_patterns.PATTERNS.
pub struct Pattern {
    pub name: &'static str,
    /// "55 48 ?? 8d": the bytes from the function's start, ?? any byte; "x&m" (hex) compares only the
    /// bits set in m.
    pub bytes: &'static str,
    /// The function has no entry in the function table: the bytes may be anywhere in the code.
    pub leaf: bool,
    /// The symbol has a finder of its own and the pattern only speeds phxpatch up (its FAST): here
    /// the finder decides on every build, and the pattern serves the `calls` of others.
    pub scanned: bool,
    /// (offset, symbol): the call or jump at that offset goes to the symbol (any of its copies).
    pub calls: &'static [(u64, &'static str)],
    /// (offset, hex): the operand at that offset points at data holding these bytes from +8 on (past
    /// a pointer: a Location's length, line and column).
    pub data: &'static [(u64, &'static str)],
    /// (symbol, distance): the function is that far from the symbol.
    pub near: Option<(&'static str, i64)>,
    /// What the function referred to when the pattern was made (`refers_to`): a match must still
    /// refer to one of them.
    pub refs: &'static [&'static str],
}

/// One of native_anchors.ANCHORS' rules: the function that shares at least `need` of `refs`, and
/// more of them than any other does.
pub struct Rule { pub refs: &'static [&'static str], pub need: usize }

/// The tables for one kind of build.
pub struct Tables { pub patterns: &'static [Pattern], pub anchors: &'static [(&'static str, &'static [Rule])], pub arch: &'static dyn Arch }

/// What the engine asks about instructions.
pub trait Arch: Sync {
    /// Where the direct call or jump at `at` goes; None if there is none.
    fn branch_target(&self, s: &Scan, at: u64) -> Option<u64>;
    /// The address the instruction at `at` takes from the code around it (x64: its RIP-relative
    /// operand); None if it takes none.
    fn data_target(&self, s: &Scan, at: u64) -> Option<u64>;
    /// Every address the function beg..end refers to that way, in code order.
    fn data_targets(&self, s: &Scan, beg: u64, end: u64) -> R<Vec<u64>>;
    /// The function at `f` with what depends on where it lies taken out, to compare copies.
    fn normal_form(&self, s: &Scan, f: u64) -> R<Normal>;
}

/// A function's instructions made comparable: its size, then each instruction's bytes without the
/// distances in them, and what those led to.
#[derive(PartialEq)]
pub struct Normal { size: u64, code: Vec<(Vec<u8>, Target)> }

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Target {
    None,
    /// An address in the code (or in no section).
    At(i64),
    /// An offset in the function itself.
    Local(u64),
    /// Data: 16 bytes from +8 on. Copies of a generic function can each have their own copy of a
    /// constant (a track_caller Location), so its content counts, past a leading pointer.
    Data([u8; 16]),
}

// ---------------------------------------------------------------- bytes

/// A pattern's bytes, with the bits that count in each.
pub struct Bytes { want: Vec<u8>, mask: Vec<u8> }

impl Bytes {
    fn parse(text: &str) -> Result<Bytes, String> {
        let (mut want, mut mask) = (Vec::new(), Vec::new());
        for t in text.split(' ') {
            let byte = |h: &str| u8::from_str_radix(h, 16).map_err(|_| format!("pattern byte {t:?}"));
            let (w, m) = if t == "??" { (0, 0) } else if let Some((w, m)) = t.split_once('&') { (byte(w)?, byte(m)?) } else { (byte(t)?, 0xff) };
            want.push(w & m);
            mask.push(m);
        }
        Ok(Bytes { want, mask })
    }

    fn len(&self) -> usize { self.want.len() }

    /// Whether `b` starts with the pattern.
    fn fits(&self, b: &[u8]) -> bool {
        b.len() >= self.len() && b.iter().zip(&self.want).zip(&self.mask).all(|((b, w), m)| b & m == *w)
    }

    /// The first of the longest runs of whole bytes: (offset, length).
    fn longest_run(&self) -> (usize, usize) {
        let (mut best, mut start) = ((0, 0), 0);
        for i in 0..=self.len() {
            if i < self.len() && self.mask[i] == 0xff { continue; }
            if i - start > best.1 { best = (start, i - start); }
            start = i + 1;
        }
        best
    }

    /// The first four bytes, if none of their bits is open.
    fn head(&self) -> Option<[u8; 4]> {
        (self.len() >= 4 && self.mask[..4] == [0xff; 4]).then(|| self.want[..4].try_into().unwrap())
    }
}

/// phxpatch stops looking after this many matches.
const MAX_HITS: usize = 4096;
/// phxpatch's find_pattern refuses a pattern whose longest run of whole bytes is shorter.
const MIN_RUN: usize = 4;

/// Every pattern's matches (`find_pattern`): function starts, in address order; for a leaf pattern
/// any place in the code. One pass over the functions serves all patterns: phxpatch searches the
/// code once for each.
fn matches(s: &Scan, patterns: &[Pattern]) -> R<Vec<Result<Vec<u64>, String>>> {
    let bytes: Vec<Result<Bytes, String>> = patterns.iter().map(|p| Bytes::parse(p.bytes).and_then(|b| {
        if b.longest_run().1 < MIN_RUN { Err(format!("pattern has no fixed run of {MIN_RUN} bytes")) } else { Ok(b) }
    })).collect();
    let (mut by_head, mut headless): (HashMap<[u8; 4], Vec<usize>>, Vec<usize>) = Default::default();
    for (i, b) in bytes.iter().enumerate() {
        let (Ok(b), false) = (b, patterns[i].leaf) else { continue };
        match b.head() { Some(h) => by_head.entry(h).or_default().push(i), None => headless.push(i) }
    }
    let (text, t0) = (s.img.text_bytes(), s.img.text().0);
    let starts = &s.img.funcs()?.0;
    let hits = crate::image::sweep(s.img.pool(), starts.len(), |r| {
        let mut out = Vec::new();
        for i in r {
            // a function table can list a range twice (handlers folded into one)
            if i > 0 && starts[i - 1] == starts[i] { continue; }
            let Some(code) = (starts[i] as u64).checked_sub(t0).and_then(|o| text.get(o as usize..)) else { continue };
            let listed = code.get(..4).and_then(|h| by_head.get(h));
            for &p in listed.into_iter().flatten().chain(&headless) {
                if bytes[p].as_ref().is_ok_and(|b| b.fits(code)) { out.push((p, starts[i])); }
            }
        }
        out
    });
    let mut out: Vec<Result<Vec<u64>, String>> = bytes.iter().map(|b| match b { Ok(_) => Ok(Vec::new()), Err(e) => Err(e.clone()) }).collect();
    for (p, at) in hits {
        if let Ok(v) = &mut out[p] { if v.len() < MAX_HITS { v.push(at as u64); } }
    }
    let leaves: Vec<usize> = (0..patterns.len()).filter(|&i| patterns[i].leaf && bytes[i].is_ok()).collect();
    let found = crate::image::sweep_by(s.img.pool(), leaves.len(), 1, |r| r.map(|k| {
        let b = bytes[leaves[k]].as_ref().ok().expect("checked above");
        let (at, n) = b.longest_run();
        let finder = memchr::memmem::Finder::new(&b.want[at..at + n]);
        let (mut v, mut i) = (Vec::new(), 0);
        while let Some(p) = finder.find(&text[i..]) {
            i += p + 1;
            let Some(start) = (i - 1).checked_sub(at) else { continue };
            if b.fits(&text[start..]) { v.push(t0 + start as u64); if v.len() == MAX_HITS { break; } }
        }
        v
    }).collect());
    for (&i, v) in leaves.iter().zip(found) { out[i] = Ok(v); }
    Ok(out)
}

// ---------------------------------------------------------------- patterns

fn tables(s: &Scan) -> R<&'static Tables> {
    crate::finders::registry(s.img).tables.ok_or_else(|| Miss::Error("no patterns for this kind of build".into()))
}

/// The finder of a symbol found by its pattern alone: the first of `copies`.
pub fn symbol(s: &Scan, name: &str) -> R<u64> { Ok(copies(s, name)?[0]) }

/// `pattern_copies(img, name)`: every address the pattern of `name` resolves to, in order. Identical
/// copies count as one function.
/// (A pattern waits for those its `calls` and `near` name: the tables have no circle, tests check it.)
pub fn copies(s: &Scan, name: &str) -> R<Arc<Vec<u64>>> {
    s.memo(&format!("pattern_copies/{name}"), || {
        let t = tables(s)?;
        let Some(i) = t.patterns.iter().position(|p| p.name == name) else { miss!("no pattern for {name}") };
        let p = &t.patterns[i];
        let all = s.memo("patterns", || matches(s, t.patterns))?;
        let mut hits = all[i].clone().map_err(Miss::Error)?;
        for &(off, other) in p.calls {
            let want = copies(s, other)?;
            hits.retain(|h| t.arch.branch_target(s, h + off).is_some_and(|x| want.contains(&x)));
        }
        for &(off, want) in p.data {
            hits.retain(|h| t.arch.data_target(s, h + off).is_some_and(|x| hex_bytes(&s.img.read(x + 8, 16)) == want));
        }
        if let Some((other, delta)) = p.near {
            let anchors = copies(s, other)?;
            hits.retain(|h| anchors.contains(&h.wrapping_sub(delta as u64)));
        }
        if !p.refs.is_empty() {
            // gpui's own files name thousands of functions: when the function referred to anything
            // of Discord's, a match must share that.
            let own: Vec<&str> = p.refs.iter().copied().filter(|r| !r.contains(SRC_RENAMES[0].0)).collect();
            let want = if own.is_empty() { p.refs.to_vec() } else { own };
            let shares = par_map_by(s.img.pool(), &hits, 1, |&h| Ok(refers_to(s, h)?.iter().any(|r| want.contains(&r.as_str()))));
            let shares = shares.into_iter().collect::<R<Vec<bool>>>()?;
            hits = hits.into_iter().zip(shares).filter(|x| x.1).map(|x| x.0).collect();
        }
        if hits.is_empty() || (hits.len() > 1 && (p.leaf || !same_code(s, &hits)?)) {
            miss!("pattern matched {} functions", hits.len());
        }
        Ok(hits)
    })
}

/// `find_pattern(img, pattern, limit)`: the first `limit` functions that start with the pattern of
/// `name`, whatever else it asks for.
pub fn raw_matches(s: &Scan, name: &str, limit: usize) -> R<Vec<u64>> {
    let t = tables(s)?;
    let Some(i) = t.patterns.iter().position(|p| p.name == name) else { miss!("no pattern for {name}") };
    let mut hits = s.memo("patterns", || matches(s, t.patterns))?[i].clone().map_err(Miss::Error)?;
    hits.truncate(limit);
    Ok(hits)
}

fn hex_bytes(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }

/// `func_refs(img, func)`: what a function refers to that stays put between builds: "L:path" for the
/// source file of each panic Location in Discord's own code, "S:text" for the start of each string (8
/// to 24 characters). Nothing for a function without an entry in the function table.
pub fn refers_to(s: &Scan, func: u64) -> R<Arc<BTreeSet<String>>> {
    s.memo(&format!("func_refs/{func}"), || {
        let mut out = BTreeSet::new();
        let Some((b, e)) = s.lx_fn(func) else { return Ok(out) };
        let (lo, n) = s.img.rdata();
        let rdata = lo..lo + n;
        for t in tables(s)?.arch.data_targets(s, b, e)? {
            if !rdata.contains(&t) { continue; }
            let raw = s.img.read(t, 24);
            let text = raw.iter().take_while(|c| (0x20..=0x7e).contains(*c)).count();
            if text >= 8 {
                out.insert(format!("S:{}", String::from_utf8_lossy(&raw[..text])));
                continue;
            }
            if raw.len() < 24 { continue; }
            let word = |i: usize| u64::from_le_bytes(raw[i..i + 8].try_into().unwrap());
            let (p, n) = (word(0).wrapping_sub(s.img.base()), word(8));
            if !(5..300).contains(&n) || !rdata.contains(&p) { continue; }
            let path = s.img.read(p, n);
            // Discord's own files only: the standard library's and other crates' are shared by
            // thousands of functions.
            if !path.iter().all(|c| (32..127).contains(c)) { continue; }
            let path = String::from_utf8_lossy(&path);
            if path.ends_with(".rs") && path.contains("desktop") && !path.starts_with("/rustc/") && !path.contains("crates.io") {
                out.insert(format!("L:{}", canon_src_path(&path)));
            }
        }
        Ok(out)
    })
}

/// `canon_src_path`: the path with every renamed folder under its old name, as the tables have it.
fn canon_src_path(path: &str) -> String { SRC_RENAMES.iter().fold(path.to_string(), |p, (old, new)| p.replace(new, old)) }

/// `same_code(img, rvas)`: whether the functions are copies of one: the compiler emits some generic
/// functions several times, differing only in where they lie and which (identical) copies of other
/// functions and constants they use.
pub fn same_code(s: &Scan, funcs: &[u64]) -> R<bool> {
    for &f in &funcs[1..] {
        if !same_pair(s, funcs[0], f, 3)? { return Ok(false); }
    }
    Ok(true)
}

/// Whether two functions have the same instructions, wherever they lead: copies made for different
/// closures, say, each with its own vtable.
pub fn same_instructions(s: &Scan, x: u64, y: u64) -> bool {
    let (Some(a), Some(b)) = (normal(s, x), normal(s, y)) else { return false };
    a.size == b.size && a.code.len() == b.code.len() && a.code.iter().zip(&b.code).all(|(a, b)| a.0 == b.0)
}

fn normal(s: &Scan, f: u64) -> Option<Arc<Normal>> {
    s.memo(&format!("norm_code/{f}"), || tables(s)?.arch.normal_form(s, f)).ok()
}

fn same_pair(s: &Scan, x: u64, y: u64, depth: usize) -> R<bool> {
    if x == y { return Ok(true); }
    let (Some(a), Some(b)) = (normal(s, x), normal(s, y)) else { return Ok(false) };
    if a.size != b.size || a.code.len() != b.code.len() { return Ok(false); }
    for ((ra, ta), (rb, tb)) in a.code.iter().zip(&b.code) {
        if ra != rb { return Ok(false); }
        if ta == tb { continue; }
        // other functions: the same if they are copies themselves
        let (Target::At(p), Target::At(q)) = (ta, tb) else { return Ok(false) };
        let (Ok(p), Ok(q)) = (u64::try_from(*p), u64::try_from(*q)) else { return Ok(false) };
        if depth == 0 || !same_pair(s, p, q, depth - 1)? { return Ok(false); }
    }
    Ok(true)
}

// ---------------------------------------------------------------- anchor rules

/// anchor_rules.MAX_FUNCS: a reference that names more functions tells nothing apart.
const MAX_FUNCS: usize = 400;
/// How many places of a string funcs_by_ref looks at.
const MAX_STRINGS: usize = 64;

/// `anchor_rules.resolve_symbol` with native_anchors' rules: the function every rule of `name` that
/// resolves agrees on. None if it has no rules.
pub fn by_anchor(s: &Scan, name: &str) -> Option<R<u64>> {
    let rules = tables(s).ok()?.anchors.iter().find(|a| a.0 == name)?.1;
    let (mut got, mut why) = (BTreeSet::new(), Vec::new());
    for rule in rules {
        match resolve_rule(s, rule) { Ok(f) => { got.insert(f); } Err(m) => why.push(m.msg().to_string()) }
    }
    Some(match got.len() {
        0 => Err(Miss::Error(why.join("; "))),
        1 => Ok(got.into_iter().next().unwrap()),
        _ => Err(Miss::Error(format!("rules made on different builds disagree: {}", got.into_iter().map(hex).collect::<Vec<_>>().join(", ")))),
    })
}

fn resolve_rule(s: &Scan, rule: &Rule) -> R<u64> {
    let mut score: BTreeMap<u64, usize> = BTreeMap::new();
    for r in rule.refs {
        let funcs = funcs_by_ref(s, r)?;
        if funcs.len() > MAX_FUNCS { continue; }
        for &f in funcs.iter() { *score.entry(f).or_default() += 1; }
    }
    let Some(&top) = score.values().max() else { miss!("no function has any of its references") };
    if top < rule.need { miss!("best scores {top}, needs {}", rule.need); }
    let best: Vec<u64> = score.iter().filter(|x| *x.1 == top).map(|x| *x.0).collect();
    if best.len() > 1 { miss!("{} functions score {top}", best.len()); }
    Ok(best[0])
}

/// `funcs_by_ref(img, key)`: the functions with this reference (`refers_to`).
fn funcs_by_ref(s: &Scan, key: &str) -> R<Arc<BTreeSet<u64>>> {
    s.memo(&format!("by_ref/{key}"), || {
        let Some(text) = key.strip_prefix("S:") else {
            let path = key.strip_prefix("L:").unwrap_or(key);
            return Ok(s.location_funcs_any(path));
        };
        let mut out = BTreeSet::new();
        for at in s.strings(text).into_iter().take(MAX_STRINGS) {
            for site in s.refs(at) { if let Some((b, _)) = s.lx_fn(site) { out.insert(b); } }
        }
        // the text can also start a longer string: keep the functions that really have this key
        if out.len() <= MAX_FUNCS {
            let mut kept = BTreeSet::new();
            for f in out { if refers_to(s, f)?.contains(key) { kept.insert(f); } }
            out = kept;
        }
        Ok(out)
    })
}

// ---------------------------------------------------------------- x64

/// x86-64: rel32 calls and jumps, RIP-relative operands.
pub struct X64;

thread_local! {
    /// Capstone with operand details, one per thread.
    static DETAIL: Capstone = Capstone::new().x86().mode(arch::x86::ArchMode::Mode64).detail(true).build().expect("capstone x86-64");
}

/// The address an instruction's RIP-relative memory operand means, and where its distance lies in
/// the instruction's bytes.
fn rip_operand(cs: &Capstone, x: &capstone::Insn) -> Option<(i64, std::ops::Range<usize>)> {
    let d = cs.insn_detail(x).ok()?;
    let d = d.arch_detail();
    let d = d.x86()?;
    let rip = arch::x86::X86Reg::X86_REG_RIP as u16;
    let m = d.operands().find_map(|op| match op.op_type {
        arch::x86::X86OperandType::Mem(m) if m.base().0 as u16 == rip => Some(m),
        _ => None,
    })?;
    let at = d.encoding().disp?;
    let at = at.offset as usize..at.offset as usize + at.size as usize;
    Some((m.disp() + x.address() as i64 + x.bytes().len() as i64, at))
}

/// An instruction with its first memory operand's offset and its first immediate.
pub struct Detailed<'a> { pub mnemonic: &'a str, pub op_str: &'a str, pub disp: Option<i64>, pub imm: Option<i64> }

/// Calls `f` with each x64 instruction of `code`, which lies at `at`, until it returns false or the
/// code cannot be decoded.
pub fn detailed(code: &[u8], at: u64, mut f: impl FnMut(Detailed) -> bool) -> R<()> {
    DETAIL.with(|cs| {
        let ins = cs.disasm_all(code, at).map_err(|e| Miss::Error(format!("capstone: {e}")))?;
        for x in ins.iter() {
            let d = cs.insn_detail(x).map_err(|e| Miss::Error(format!("capstone: {e}")))?;
            let (mut disp, mut imm) = (None, None);
            for op in d.arch_detail().x86().into_iter().flat_map(|d| d.operands().collect::<Vec<_>>()) {
                match op.op_type {
                    arch::x86::X86OperandType::Mem(m) => { disp.get_or_insert(m.disp()); }
                    arch::x86::X86OperandType::Imm(i) => { imm.get_or_insert(i); }
                    _ => {}
                }
            }
            if !f(Detailed { mnemonic: x.mnemonic().unwrap_or(""), op_str: x.op_str().unwrap_or(""), disp, imm }) { break; }
        }
        Ok(())
    })
}

impl Arch for X64 {
    fn branch_target(&self, s: &Scan, at: u64) -> Option<u64> {
        let b = s.img.bytes(at, 5)?;
        if !matches!(b[0], 0xE8 | 0xE9) { return None; }
        at.checked_add(5)?.checked_add_signed(i32::from_le_bytes(b[1..5].try_into().unwrap()) as i64)
    }

    fn data_target(&self, s: &Scan, at: u64) -> Option<u64> {
        let code = s.img.read(at, 16);
        DETAIL.with(|cs| {
            let ins = cs.disasm_count(&code, at, 1).ok()?;
            u64::try_from(rip_operand(cs, ins.iter().next()?)?.0).ok()
        })
    }

    fn data_targets(&self, s: &Scan, beg: u64, end: u64) -> R<Vec<u64>> {
        Ok(s.disasm(beg, end)?.iter().filter_map(rip_target).collect())
    }

    /// `_norm_code`: rel32 distances and RIP-relative ones become zeros.
    fn normal_form(&self, s: &Scan, f: u64) -> R<Normal> {
        let text = s.img.text();
        DETAIL.with(|cs| {
            let fail = |e: capstone::Error| Miss::Error(format!("capstone: {e}"));
            let (b, e) = match s.func_of(f) {
                Ok(r) => r,
                Err(miss) => {   // a leaf function without an entry: it runs to its first ret
                    let code = s.img.read(f, 256);
                    let ins = cs.disasm_all(&code, f).map_err(fail)?;
                    let ret = ins.iter().find(|x| x.mnemonic() == Some("ret")).map(|x| x.address() + x.bytes().len() as u64);
                    (f, ret.ok_or(miss)?)
                }
            };
            let Some(code) = s.img.bytes(b, e - b) else { miss!("{b:#x}..{e:#x} not in the file") };
            let ins = cs.disasm_all(code, b).map_err(fail)?;
            let mut out = Vec::with_capacity(ins.len());
            for x in ins.iter() {
                let (mut raw, next) = (x.bytes().to_vec(), x.address() as i64 + x.bytes().len() as i64);
                let mut to = Target::None;
                let n = raw.len();
                if (n >= 5 && matches!(raw[0], 0xE8 | 0xE9)) || (raw[0] == 0x0F && n >= 6 && (0x80..=0x8F).contains(&raw[1])) {
                    to = Target::At(i32::from_le_bytes(raw[n - 4..].try_into().unwrap()) as i64 + next);
                    raw[n - 4..].fill(0);
                }
                if let Some((t, at)) = rip_operand(cs, x) {
                    raw[at].fill(0);
                    to = Target::At(t);
                    // data the file holds: compare what is there
                    let data = |a: &u64| !(text.0..text.0 + text.1).contains(a) && s.img.bytes(*a, 1).is_some();
                    if let Some(a) = u64::try_from(t).ok().filter(data) {
                        let mut d = [0; 16];
                        let got = s.img.read(a + 8, 16);
                        d[..got.len()].copy_from_slice(&got);
                        to = Target::Data(d);
                    }
                }
                if let Target::At(t) = to {
                    if (b as i64..e as i64).contains(&t) { to = Target::Local(t as u64 - b); }
                }
                out.push((raw, to));
            }
            Ok(Normal { size: e - b, code: out })
        })
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::finders::windows::TABLES;

    /// A pattern waits for the ones its calls and `near` name: a circle would wait forever.
    #[test]
    fn the_tables_have_no_circle_and_name_only_patterns() {
        let needs = |p: &Pattern| p.calls.iter().map(|c| c.1).chain(p.near.map(|n| n.0)).collect::<Vec<_>>();
        let mut done: BTreeSet<&str> = BTreeSet::new();
        while done.len() < TABLES.patterns.len() {
            let next: Vec<&str> = TABLES.patterns.iter().filter(|p| !done.contains(p.name) && needs(p).iter().all(|n| done.contains(n))).map(|p| p.name).collect();
            assert!(!next.is_empty(), "in a circle, or naming no pattern: {:?}", TABLES.patterns.iter().map(|p| p.name).filter(|n| !done.contains(n)).collect::<Vec<_>>());
            done.extend(next);
        }
    }

    #[test]
    fn every_table_pattern_can_be_searched() {
        for p in TABLES.patterns {
            let b = Bytes::parse(p.bytes).unwrap();
            assert!(b.longest_run().1 >= MIN_RUN && b.len() >= 8, "{}", p.name);
            for (off, want) in p.data { assert!((*off as usize) < b.len() && want.len() == 32, "{}", p.name); }
            for (off, _) in p.calls { assert!((*off as usize) + 5 <= b.len(), "{}", p.name); }
        }
    }

    #[test]
    fn open_bytes_and_open_bits() {
        let b = Bytes::parse("55 ?? 40&f0 48 8b").unwrap();
        assert!(b.fits(&[0x55, 0, 0x4f, 0x48, 0x8b, 9]) && b.fits(&[0x55, 0xff, 0x40, 0x48, 0x8b]));
        assert!(!b.fits(&[0x55, 0, 0x5f, 0x48, 0x8b]) && !b.fits(&[0x55, 0, 0x40, 0x48]), "other bits, and too short");
        assert_eq!((b.longest_run(), b.head()), ((3, 2), None));
        let b = Bytes::parse("01 02 ?? 03 04 05 06 ?? 07 08 09 0a").unwrap();
        assert_eq!(b.longest_run(), (3, 4), "the first of the longest runs, as phxpatch takes");
        assert_eq!(Bytes::parse("01 02 03 04 ??").unwrap().head(), Some([1, 2, 3, 4]));
        assert!(Bytes::parse("5x").is_err() && Bytes::parse("55&").is_err() && Bytes::parse("").is_err());
    }
}
