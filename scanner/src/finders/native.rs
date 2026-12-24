//! Ports `_linux_native` (phxpatch.py): the native settings page builders (LINUX_NATIVE_NAMES).
//! What runtime/ui/native_page.cpp builds Cinder's settings pages from, on Linux: GPUI's Div
//! builders and Discord's Switch, Button and Select, plus the text field parts
//! (`_linux_native_text`). See the Python docstrings for the why of each search.
use super::util::{find_bytes, par_map, par_map_by, bre, esc, le32, one, parse_int, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::hash::Hash;
use std::sync::Arc;

pub struct Native {
    syms: Vec<(&'static str, u64)>,
    fields: Fields,
    /// `cache["_text_error"]`: why the optional text field parts were not found.
    text_error: Option<String>,
    /// `cache["_option_error"]`: why ui_select_option_new_str alone was not found.
    option_error: Option<String>,
}

pub fn symbol(s: &Scan, name: &str) -> R<u64> { lookup(&*find(s)?, name) }

fn lookup(n: &Native, name: &str) -> R<u64> {
    if let Some(&(_, v)) = n.syms.iter().find(|p| p.0 == name) { return Ok(v); }
    if let (OPTION_NEW, Some(e)) = (name, &n.option_error) { return Err(Miss::Error(e.clone())); }
    // Python raises KeyError here (the text part failed); report its error instead.
    match &n.text_error {
        Some(e) => Err(Miss::Error(e.clone())),
        None => Err(Miss::Error(format!("_linux_native has no {name}"))),
    }
}

/// `_linux_native(img)["fields"]`.
pub fn fields(s: &Scan) -> R<Fields> { Ok(find(s)?.fields.clone()) }

/// `_linux_native(img)`: found once per scan, its error remembered too.
pub fn find(s: &Scan) -> R<Arc<Native>> {
    s.memo("_linux_native", || search(s))
}

/// An insertion-ordered `collections.Counter`.
struct Counter<K> { order: Vec<K>, n: HashMap<K, usize> }

impl<K: Hash + Eq + Clone> Counter<K> {
    fn new() -> Self { Counter { order: Vec::new(), n: HashMap::new() } }
    fn add(&mut self, k: K) {
        let c = self.n.entry(k.clone()).or_insert(0);
        if *c == 0 { self.order.push(k); }
        *c += 1;
    }
    fn get(&self, k: &K) -> usize { self.n.get(k).copied().unwrap_or(0) }
    fn is_empty(&self) -> bool { self.order.is_empty() }
    fn len(&self) -> usize { self.order.len() }
    /// `most_common()`: by count, ties in insertion order (stable).
    fn most_common(&self) -> Vec<(K, usize)> {
        let mut v: Vec<(K, usize)> = self.order.iter().map(|k| (k.clone(), self.n[k])).collect();
        v.sort_by(|a, b| b.1.cmp(&a.1));
        v
    }
}

/// Python's `max(items, key=key)`: the first maximal item.
fn pymax<T: Copy, K: Ord>(items: impl IntoIterator<Item = T>, key: impl Fn(T) -> K) -> Option<T> {
    let mut best: Option<(T, K)> = None;
    for x in items {
        let k = key(x);
        if best.as_ref().map_or(true, |b| k > b.1) { best = Some((x, k)); }
    }
    best.map(|b| b.0)
}

/// `max(items, key=key)` over a Python set, whose order among equal keys is the set's hash order,
/// not one this port can repeat: the one item with the greatest key (None for no items), or a
/// miss naming two that tie for it, rather than a silent pick that may not be Python's.
fn max_unique<T: Copy + std::fmt::LowerHex, K: Ord + std::fmt::Display>(
    items: impl IntoIterator<Item = T>, key: impl Fn(T) -> K, what: &str,
) -> R<Option<T>> {
    let (mut best, mut tie): (Option<(T, K)>, Option<T>) = (None, None);
    for x in items {
        let k = key(x);
        match best.as_ref().map(|b| k.cmp(&b.1)) {
            None | Some(std::cmp::Ordering::Greater) => { best = Some((x, k)); tie = None; }
            Some(std::cmp::Ordering::Equal) => { tie.get_or_insert(x); }
            Some(std::cmp::Ordering::Less) => {}
        }
    }
    if let (Some((b, k)), Some(t)) = (&best, tie) { miss!("{what}: {b:#x} and {t:#x} tie with {k} each"); }
    Ok(best.map(|b| b.0))
}

/// Python's `d[a:b]` (negative indices count from the end; out-of-range ones are clamped).
fn pyslice(d: &[u8], a: i64, b: i64) -> &[u8] {
    let n = d.len() as i64;
    let norm = |i: i64| if i < 0 { (i + n).max(0) } else { i.min(n) };
    let (a, b) = (norm(a), norm(b));
    if a >= b { &d[0..0] } else { &d[a as usize..b as usize] }
}

/// `int.from_bytes(raw, "little", signed=True)` for up to 8 bytes.
fn from_le_signed(raw: &[u8]) -> i64 {
    if raw.is_empty() { return 0; }
    let mut v: u64 = 0;
    for (i, &b) in raw.iter().enumerate() { v |= (b as u64) << (8 * i); }
    let bits = 8 * raw.len() as u32;
    if bits < 64 && v & (1 << (bits - 1)) != 0 { (v as i64) - (1i64 << bits) } else { v as i64 }
}

fn contains(hay: &[u8], needle: &[u8]) -> bool { memchr::memmem::find(hay, needle).is_some() }

/// Python's `hex(n)` / `f"{n:#x}"` for any sign.
fn pyhex(n: i64) -> String { if n < 0 { format!("-{:#x}", -n) } else { format!("{n:#x}") } }

/// `int(s, 0)` for capstone's immediates ("0x1f" or "12").
fn int0(s: &str) -> Option<i64> {
    if s.starts_with("0x") { parse_int(s) } else { s.parse().ok() }
}

/// `call_target(img, rva)`: target of the rel32 call/jmp (or GOT call) at rva, or None.
fn call_target(s: &Scan, rva: u64) -> Option<u64> {
    let op = s.img.byte(rva)?;
    if op == 0xFF { return s.img.got_target(rva); }
    if op != 0xE8 && op != 0xE9 { return None; }
    let raw = s.img.read(rva + 1, 4);
    Some((rva as i64 + 5 + from_le_signed(&raw)) as u64)
}

/// `_lx_moves(ins, size)`: a move of `size` bytes, `mov edx, size` before memcpy.
fn lx_moves(ins: &[Ins], size: i64) -> bool {
    let want = format!("edx, {}", pyhex(size));
    ins.iter().any(|x| x.mnemonic == "mov" && x.op_str == want)
}

/// Whether the code at [b, e) may hold `mov edx, size`, to skip disassembling what `lx_moves`
/// would reject: every encoding of it (BA or C7 C2, with any prefix) ends in the 32-bit
/// immediate. True when the bytes are not in the file, so that the disassembly raises as before.
fn may_move(s: &Scan, b: u64, e: u64, size: i64) -> bool {
    let Ok(imm) = i32::try_from(size).map(|v| v as u32).or_else(|_| u32::try_from(size)) else { return true };
    match s.img.bytes(b, e.wrapping_sub(b)) {
        Some(code) => memchr::memmem::find(code, &imm.to_le_bytes()).is_some(),
        None => true,
    }
}

/// `lx_moves(&s.lx_body(f, limit)?, size)`, without disassembling bodies `may_move` rules out.
fn body_moves(s: &Scan, f: u64, limit: Option<u64>, size: i64) -> R<bool> {
    let (b, e) = s.func_of(f)?;
    let e = limit.map_or(e, |l| e.min(b + l));
    Ok(may_move(s, b, e, size) && lx_moves(&s.disasm(b, e)?, size))
}

/// `_lx_most_called(img, cands, what)`: the candidate with the most callers (lowest on ties).
fn lx_most_called(s: &Scan, cands: impl IntoIterator<Item = u64>, what: &str) -> R<u64> {
    let set: BTreeSet<u64> = cands.into_iter().collect();
    if set.is_empty() { miss!("{what}: not found"); }
    Ok(pymax(set.iter().copied(), |f| s.lx_ncallers(f)).unwrap())
}

const OPTION_NEW: &str = "ui_select_option_new_str";

/// `_lx_takes_two_strs(ins)`: whether a SelectOption constructor has the arguments Cinder passes
/// (SelOptNewStr in native_page.cpp: out rdi, value rsi and rdx, label rcx and r8). It keeps the
/// label's length from r8 and hands it on as a &str's length, in rdx. Its twin for a label that is a
/// SharedString already takes a pointer to that in rcx, and would read Cinder's text as one.
fn takes_two_strs(body: &[Ins]) -> bool {
    body.iter().take(20).filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_suffix(", r8"))
        .any(|len| body.iter().any(|x| x.mnemonic == "mov" && x.op_str == format!("rdx, {len}")))
}

/// `_lx_code(ins)`: a function's code without what differs between two copies of it: its own
/// address in jumps, and distances to data. Calls keep their targets.
fn code_of(body: &[Ins]) -> Vec<String> {
    let start = body.first().map_or(0, |x| x.address);
    body.iter().map(|x| match parse_int(&x.op_str) {
        Some(to) if x.mnemonic != "call" && x.op_str.starts_with("0x") => format!("{} +{:#x}", x.mnemonic, (to as u64).wrapping_sub(start)),
        _ if x.op_str.contains("[rip") => format!("{} [rip]", x.mnemonic),
        _ => format!("{} {}", x.mnemonic, x.op_str),
    }).collect()
}

/// `_lx_one_function(cands, what)`: of candidates (address, code, callers) the most called one, when
/// all of them are copies of one function (generic code is compiled more than once). Otherwise a
/// miss: how often a function is called says nothing about which one it is.
fn one_function(cands: Vec<(u64, Vec<String>, usize)>, what: &str) -> R<u64> {
    if cands.is_empty() { miss!("{what}: not found"); }
    let kinds: BTreeSet<&Vec<String>> = cands.iter().map(|c| &c.1).collect();
    if kinds.len() > 1 { miss!("{what}: {} different functions fit", kinds.len()); }
    Ok(pymax(cands.into_iter().map(|c| (c.0, c.2)), |c| c.1).unwrap().0)
}

/// The function around a call site if it is under 0x100 bytes and moves a 0x88-byte value (a
/// Div::child::<T> for some T): the test of the `Div::child` loops.
fn small_mover(s: &Scan, site: u64) -> R<Option<u64>> {
    let Some(fe) = s.lx_fn(site) else { return Ok(None) };
    Ok((fe.1 - fe.0 < 0x100 && may_move(s, fe.0, fe.1, 0x88) && lx_moves(&s.disasm(fe.0, fe.1)?, 0x88)).then_some(fe.0))
}

/// `_lx_rc_slot(img, size, what)`: offset of the Rc<dyn Fn> slot Phoenix's setters fill most often
/// on a value of `size` bytes.
fn lx_rc_slot(s: &Scan, size: i64, what: &str) -> R<i64> {
    let d = s.img.text_bytes();
    let mut c: Counter<i64> = Counter::new();
    let mut tail = vec![0xBAu8];
    tail.extend_from_slice(&le32(size, what)?);
    for &(a, end) in rc_setters(s).iter() {
        if a < size && contains(&d[end..(end + 8).min(d.len())], &tail) {
            c.add(a);
        }
    }
    if c.is_empty() { miss!("{what}: no Rc setter on a {}-byte value", pyhex(size)); }
    let mc = c.most_common();
    let (slot, n) = mc[0];
    if mc.len() > 1 && mc[1].1 * 4 > n {
        miss!("{what}: slots {} ({n}) and {} ({}) are close", pyhex(slot), pyhex(mc[1].0), mc[1].1);
    }
    Ok(slot)
}

/// The stores lx_rc_slot counts, the same for every size: (slot offset, match end) of each match
/// of its pattern whose two offsets are 8 apart, in .text order. Found once (the Button and the
/// Select each ask).
fn rc_setters(s: &Scan) -> Arc<Vec<(i64, usize)>> {
    s.memo("_native/rc_setters", || {
        let d = s.img.text_bytes();
        let pat = r"[\x48\x4c]\x89[\x83\x8b\x93\x9b\xa3\xab\xb3\xbb](....)\x48\x8d\x05....\x48\x89\x83(....)";
        // Fixed length (21 bytes): the captures are bytes 3..7 and the last 4, sliced from the
        // matches (the same as the captures, and much faster).
        Ok(find_bytes(s.img.pool(), pat, d).into_iter().filter_map(|(start, end)| {
            let a = u32::from_le_bytes(d[start + 3..start + 7].try_into().unwrap()) as i64;
            let b = u32::from_le_bytes(d[end - 4..end].try_into().unwrap()) as i64;
            (b == a + 8).then_some((a, end))
        }).collect())
    }).unwrap()
}

/// `_lx_type_into_any(img, type_name, what)`: (into_any, size), the short AnyElement::new::<T>
/// that names T and moves the T in.
fn lx_type_into_any(s: &Scan, type_name: &str, what: &str) -> R<(u64, i64)> {
    let mut found = Vec::new();
    for (f, e) in s.funcs_referencing(type_name)? {
        if e - f > 0xa0 { continue; }
        let ins = s.disasm(f, e)?;
        let size = ins.iter().find(|x| x.mnemonic == "mov" && rmatch(r"^edx, 0x[0-9a-f]+$", &x.op_str).is_some())
            .map(|x| parse_int(x.op_str.split(", ").nth(1).unwrap()).unwrap());
        if let Some(sz) = size { found.push((f, sz)); }
    }
    if found.len() != 1 { miss!("{what}: expected 1 short into_any naming {type_name}, found {}", found.len()); }
    Ok(found[0])
}

/// Python's `S` (name -> rva, in insertion order) and `F` (fields, dict order).
#[derive(Clone)]
struct Out { s: Vec<(&'static str, u64)>, f: Fields }

impl Out {
    fn new() -> Out { Out { s: Vec::new(), f: Vec::new() } }
    fn sym(&mut self, k: &'static str, v: u64) {
        match self.s.iter_mut().find(|p| p.0 == k) { Some(p) => p.1 = v, None => self.s.push((k, v)) }
    }
    fn field(&mut self, k: &str, v: i64) {
        match self.f.iter_mut().find(|p| p.0 == k) { Some(p) => p.1 = v, None => self.f.push((k.to_string(), v)) }
    }
    /// `other`'s symbols and fields after these, in its order.
    fn extend(&mut self, other: &Out) {
        for &(k, v) in &other.s { self.sym(k, v); }
        for (k, v) in &other.f { self.field(k, *v); }
    }
}

/// The search in parts, in Python's order: each part one stretch of `_linux_native_find`, a memo
/// cell computed once by whichever thread asks first. `search` asks for them in order, so its
/// result, and the error it stops at, are the sequential search's; the scan also starts the
/// parts (`PARTS`) on threads of their own, so they are ready, or under way, when it asks. A part
/// started early that misses (or panics) is only reported if `search` gets to it, as in Python.
/// A part that uses another's results asks for that part first.
/// (name, what runs), longest first: the order the scan starts them in, right after the native
/// chain and before every other group, so the longest ones are not left for last.
pub const PARTS: &[(&str, fn(&Scan))] = &[
    ("text", |s| { let _ = part_text(s); }),
    ("switch", |s| { let _ = part_switch_setters(s); let _ = part_row(s); }),
    ("select", |s| { let _ = part_select(s); }),
    ("button", |s| { let _ = part_button(s); }),
    ("kids", |s| { let _ = part_kids(s); }),
    ("gap", |s| { let _ = part_gap(s); }),
];

/// `_linux_native_find(img, cache)`.
fn search(s: &Scan) -> R<Native> {
    let mut o = Out::new();
    for part in [part_flex, part_div, part_gap, part_spacing, part_kids, part_switch, part_switch_setters, part_row] {
        o.extend(&*part(s)?);
    }
    // A tie in the Button's style fields is noted here, once the search gets to the Button: the
    // part may have run early, while a part before it misses.
    let (button, tie) = &*part_button(s)?;
    o.extend(button);
    if let Some(t) = tie { s.note("fields", t); }
    let (select, option_error) = &*part_select(s)?;
    o.extend(select);
    // Text fields are optional: without them the pages just have no search box or text options.
    let (t, text_error) = &*part_text(s)?;
    o.extend(t);
    if text_error.is_some() { o.field("ui_text_error", 1); }
    Ok(Native { syms: o.s, fields: o.f, text_error: text_error.clone(), option_error: option_error.clone() })
}

/// Div::flex / flex_col: `mov rax, [div + 8]; mov rax, [rax + box]; mov byte [rax + 0x277|0x278], 1`.
fn part_flex(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/flex", || {
        let mut o = Out::new();
        let style_setter = |field: &str, what: &str| -> R<(u64, i64)> {
            let hits = s.lx_scan(&format!(r"\x48\x8b\x80(..)\x00\x00\xc6\x80{field}\x00\x00\x01"), Some(0x100), None);
            let mut kept = BTreeMap::new();
            for (f, v) in hits {
                if body_moves(s, f, None, 0x88)? { kept.insert(f, v); }
            }
            let f = one(kept.keys().copied(), what)?;
            let raw = s.img.read(kept[&f][0] + 3, 2);
            Ok((f, u16::from_le_bytes([raw[0], raw[1]]) as i64))
        };
        let (flex, bx) = style_setter(r"\x77\x02", "ui_flex")?;
        let (flex_col, bx2) = style_setter(r"\x78\x02", "ui_flex_col")?;
        o.sym("ui_flex", flex);
        o.sym("ui_flex_col", flex_col);
        if bx != bx2 { miss!("ui_flex: style box {} vs {}", pyhex(bx), pyhex(bx2)); }
        o.field("ui_style_box", bx);
        Ok(o)
    })
}

/// A symbol a part found (a part asks for another's by name).
fn got(o: &Out, k: &str) -> u64 { o.s.iter().find(|p| p.0 == k).expect("the part found it").1 }
/// A field a part found.
fn field(o: &Out, k: &str) -> i64 { o.f.iter().find(|p| p.0 == k).expect("the part found it").1 }

/// div(out, &Location): the call right before most Div::flex calls.
fn part_div(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/div", || {
        let flex = got(&*part_flex(s)?, "ui_flex");
        let mut o = Out::new();
        let mut c: Counter<u64> = Counter::new();
        let sites: Vec<u64> = s.lx_callers(flex).into_iter().take(3000).collect();
        for prev in par_map(s.img.pool(), &sites, |&site| s.disasm(site - 0x40, site).map(|ins| s.lx_direct(&ins).last().copied())) {
            if let Some(p) = prev? { c.add(p); }
        }
        let mc = c.most_common();
        // Python: unpacking most_common(2) raises ValueError with fewer than two; a miss here.
        if mc.len() < 2 { miss!("ui_div: no clear call before Div::flex"); }
        let (div, n, n2) = (mc[0].0, mc[0].1, mc[1].1);
        if n < 3 * n2 { miss!("ui_div: no clear call before Div::flex"); }
        o.sym("ui_div", div);
        Ok(o)
    })
}

/// items_center / gap: style_mut(div) then a store, then the 0x88-byte move.
fn part_gap(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/gap", || {
        let mut o = Out::new();
        let mut ic = Vec::new();
        let fs: Vec<u64> = s.lx_scan(r"\xc6\x80\x79\x02\x00\x00\x04", Some(0x80), None).into_keys().collect();
        for (&f, ok) in fs.iter().zip(par_map(s.img.pool(), &fs, |&f| body_moves(s, f, None, 0x88))) {
            if ok? { ic.push(f); }
        }
        let items_center = lx_most_called(s, ic, "ui_items_center")?;
        o.sym("ui_items_center", items_center);
        let Some(&style_mut) = s.lx_direct(&s.lx_body(items_center, None)?).first() else {
            miss!("ui_items_center: no calls") // Python: IndexError
        };
        let mut gap = Vec::new();
        let fs: Vec<u64> = s.lx_scan(r"\x48\x89.\xb8\x01\x00\x00\x48\x89.\xc0\x01\x00\x00", Some(0x80), None).into_keys().collect();
        let oks = par_map(s.img.pool(), &fs, |&f| -> R<bool> {
            let (b, e) = s.func_of(f)?;
            if !may_move(s, b, e, 0x88) { return Ok(false); }
            let body = s.disasm(b, e)?;
            Ok(s.lx_direct(&body).contains(&style_mut) && lx_moves(&body, 0x88))
        });
        for (&f, ok) in fs.iter().zip(oks) {
            if ok? { gap.push(f); }
        }
        o.sym("ui_gap", lx_most_called(s, gap, "ui_gap")?);
        Ok(o)
    })
}

/// spacing(token) -> f32: `push rax; movzx eax, dil; cvtsi2ss xmm0, eax`, scaled by a thread local.
fn part_spacing(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/spacing", || {
        let mut o = Out::new();
        let (d, t0) = (s.img.text_bytes(), s.img.text.0);
        let sp: Vec<u64> = find_bytes(s.img.pool(), &esc(b"\x50\x40\x0f\xb6\xc7\xf3\x0f\x2a\xc0"), d).into_iter().map(|m| t0 + m.0 as u64).collect();
        o.sym("ui_spacing", one(sp, "ui_spacing")?);
        Ok(o)
    })
}

/// Div::child::<T>(out, parent, child): into_any::<T>, push onto [parent + 0x40], move 0x88.
fn part_kids(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/kids", || {
        let mut o = Out::new();
        let (d, t0) = (s.img.text_bytes(), s.img.text.0);
        let mut pc: Counter<u64> = Counter::new();
        for m in bre(r"\x48\x8d\x7b\x40\x48\x89\xe6(?:\xe8|\xff\x15)").find_iter(d) {
            if let Some(t) = call_target(s, t0 + m.start() as u64 + 7) {
                if t != 0 { pc.add(t); }
            }
        }
        if pc.is_empty() { miss!("ui_child_div: no Div child push"); }
        let push = pc.most_common()[0].0;
        let mut kids: Vec<(u64, Vec<u64>)> = Vec::new(); // dict: first position kept
        let kid = |&site: &u64| -> R<Option<(u64, Vec<u64>)>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0xa0 || !may_move(s, fe.0, fe.1, 0x88) { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let calls = s.lx_direct(&ins);
            Ok(calls.iter().position(|&t| t == push).filter(|&i| lx_moves(&ins, 0x88) && i >= 1).map(|i| (fe.0, calls[..i].to_vec())))
        };
        for r in par_map(s.img.pool(), &s.lx_callers(push), kid) {
            if let Some((f, v)) = r? {
                match kids.iter_mut().find(|k| k.0 == f) { Some(k) => k.1 = v, None => kids.push((f, v)) }
            }
        }
        let intos: BTreeSet<u64> = kids.iter().map(|k| *k.1.last().unwrap()).collect();
        let mut div_any = Vec::new();
        for &t in &intos {
            if body_moves(s, t, Some(0x80), 0x88)? { div_any.push(t); }
        }
        let div_into_any = one(div_any, "ui_div_into_any")?;
        o.sym("ui_div_into_any", div_into_any);
        o.sym("ui_child_div", lx_most_called(s, kids.iter().filter(|k| k.1 == [div_into_any]).map(|k| k.0), "ui_child_div")?);
        // child::<String> converts to a SharedString, then calls child::<SharedString>'s into_any.
        let str_any = one(kids.iter().filter(|k| k.1.len() == 2 && k.1[1] != div_into_any).map(|k| k.1[1]),
                          "ui_child_str (into_any of a SharedString)")?;
        o.sym("ui_child_str", lx_most_called(s, kids.iter().filter(|k| k.1 == [str_any]).map(|k| k.0), "ui_child_str")?);

        // child::<AnyElement>: copy the 0x20-byte element, push it onto the Div itself, move 0x88.
        let ident = b"\x48\x89\xf8\x0f\x10\x06\x0f\x10\x4e\x10\x0f\x11\x4f\x10\x0f\x11\x07\xc3";
        let idents: BTreeSet<u64> = find_bytes(s.img.pool(), &esc(ident), d).into_iter().map(|m| t0 + m.0 as u64).collect();
        let mut anys = Vec::new();
        let pairs: Vec<(u64, u64)> = idents.iter().flat_map(|&t| s.lx_callers(t).into_iter().map(move |site| (t, site))).collect();
        let any = |&(t, site): &(u64, u64)| -> R<Option<u64>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0xa0 || !may_move(s, fe.0, fe.1, 0x88) { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let calls = s.lx_direct(&ins);
            Ok((lx_moves(&ins, 0x88) && calls.len() >= 2 && calls[0] == t && calls[1] != push
                && ins.iter().any(|x| x.op_str == "rdi, rbx")).then_some(fe.0))
        };
        for r in par_map(s.img.pool(), &pairs, any) {
            if let Some(f) = r? { anys.push(f); }
        }
        o.sym("ui_child_any", lx_most_called(s, anys, "ui_child_any")?);
        Ok(o)
    })
}

/// The first 16 instructions of the function at `f` (`lx_body(f)`'s), most often from its first
/// 0x100 bytes alone: only the instructions before the last one decoded are sure to be the
/// whole body's, so a short head is read again whole.
fn head16(s: &Scan, f: u64) -> R<Vec<Ins>> {
    let (b, e) = s.func_of(f)?;
    if e - b > 0x100 && s.img.bytes(b, e - b).is_some() {
        let mut ins = s.disasm(b, b + 0x100)?;
        if ins.len() > 16 { ins.truncate(16); return Ok(ins); }
    }
    let mut ins = s.disasm(b, e)?;
    ins.truncate(16);
    Ok(ins)
}

/// Switch::new(out, id: &'static str, checked: cl): id as a static SharedString (tag 0x18) from
/// rsi/rdx; checked at +C, +C+3 = 2; the inner part (moved with `mov edx, inner`) at 0.
fn part_switch(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/switch", || {
        let mut o = Out::new();
        let mut sw: Vec<(u64, i64, i64)> = Vec::new();
        let cands: Vec<(u64, Vec<u64>)> = s.lx_scan(r"\xc6\x83(..)\x00\x00\x02", Some(0x300), None).into_iter().collect();
        let switch = |(f, sites): &(u64, Vec<u64>)| -> R<Option<(u64, i64, i64)>> {
            // most candidates fail on their first 16 instructions: those alone first
            let head = head16(s, *f)?;
            let ops: Vec<&str> = head.iter().map(|x| x.op_str.as_str()).collect();
            if !(ops.contains(&"ebp, ecx") && ops.iter().any(|o| o.ends_with(", 0x18") && o.starts_with("byte ptr [rsp"))
                && ops.iter().any(|o| o.ends_with("], rsi")) && ops.iter().any(|o| o.ends_with("], rdx")))
            {
                return Ok(None);
            }
            let ins = s.lx_body(*f, None)?;
            let raw = s.img.read(sites[0] + 2, 2);
            let two = u16::from_le_bytes([raw[0], raw[1]]) as i64;
            let want = format!("byte ptr [rbx + {}], bpl", pyhex(two - 3));
            let chk = ins.iter().any(|x| x.op_str == want);
            let inner = ins.iter().find(|x| x.mnemonic == "mov" && rmatch(r"^edx, 0x1[0-9a-f]{2}$", &x.op_str).is_some())
                .map(|x| parse_int(&x.op_str[5..]).unwrap());
            Ok(if let (true, Some(inner)) = (chk, inner) { Some((*f, two - 3, inner)) } else { None })
        };
        for r in par_map(s.img.pool(), &cands, switch) {
            if let Some(w) = r? { sw.push(w); }
        }
        if sw.is_empty() { miss!("ui_switch_new: not found"); }
        let switch_new = lx_most_called(s, sw.iter().map(|w| w.0), "ui_switch_new")?;
        let &(_, checked, inner) = sw.iter().find(|w| w.0 == switch_new).unwrap();
        o.sym("ui_switch_new", switch_new);
        let sw_size = (checked + 4 + 7) & !7;
        let slot = checked - 0x10;
        let (z, r) = (format!("qword ptr [rbx + {}], 0", pyhex(slot)), format!("qword ptr [rbx + {}], rax", pyhex(slot)));
        if !s.lx_body(switch_new, None)?.iter().any(|x| x.op_str == z || x.op_str == r) {
            miss!("ui_switch_new: on_change slot {} is not cleared", pyhex(slot));
        }
        o.field("ui_switch_size", sw_size);
        o.field("ui_switch_inner", inner);
        o.field("ui_switch_slot", slot);
        Ok(o)
    })
}

/// Switch::label/description are inlined; their setters on the inner part are called with the
/// whole Switch moved right after (`mov edx, sw_size`).
fn part_switch_setters(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/switch_setters", || {
        let sw_size = field(&*part_switch(s)?, "ui_switch_size");
        let mut o = Out::new();
        let (d, t0) = (s.img.text_bytes(), s.img.text.0);
        let size_le = le32(sw_size, "ui_switch size")?;
        let inner_setter = |pattern: &str, extra: &dyn Fn(u64) -> bool, what: &str| -> R<u64> {
            let cands: Vec<u64> = s.lx_scan(pattern, None, Some(0x40)).into_keys().filter(|&f| extra(f)).collect();
            let score = |f: u64| s.lx_callers(f).into_iter()
                .filter(|&c| { let a = c as i64 - t0 as i64; contains(pyslice(d, a, a + 0xa0), &size_le) }).count();
            // sorted(((score(f), f) ...), reverse=True)[0]: the top score, then the highest f
            let best = cands.iter().map(|&f| (score(f), f)).max();
            match best {
                Some((sc, f)) if sc != 0 => Ok(f),
                _ => miss!("{what}: not found"),
            }
        };
        o.sym("ui_switch_inner_label", inner_setter(&esc(b"\x0f\xb6\x86\x98\x00\x00\x00\x3c\xff"), &|_| true, "ui_switch_inner_label")?);
        o.sym("ui_switch_inner_description", inner_setter(
            r"[\x48\x4c]\x8d[\x86\x8e\x96\x9e\xa6\xae\xb6\xbe]\xb0\x00\x00\x00",
            &|f| { let a = f as i64 - t0 as i64; contains(pyslice(d, a, a + 0x80), b"\x48\xc7\x43\x30\xff\xff\xff\xff") },
            "ui_switch_inner_description")?);
        Ok(o)
    })
}

/// The forms.rs row around a Switch: div first, the spacing scale, the Switch moved in.
fn part_row(s: &Scan) -> R<Arc<Out>> {
    s.memo("_native/row", || {
        let div = got(&*part_div(s)?, "ui_div");
        let spacing = got(&*part_spacing(s)?, "ui_spacing");
        let sw_size = field(&*part_switch(s)?, "ui_switch_size");
        let mut o = Out::new();
        let mut rows = Vec::new();
        let row = |&site: &u64| -> R<Option<u64>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0x200 || !may_move(s, fe.0, fe.1, sw_size) { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let calls = s.lx_direct(&ins);
            Ok((!calls.is_empty() && calls[0] == div && calls.iter().take(6).any(|&t| t == spacing) && lx_moves(&ins, sw_size))
                .then_some(fe.0))
        };
        for r in par_map(s.img.pool(), &s.lx_callers(div), row) {
            if let Some(f) = r? { rows.push(f); }
        }
        o.sym("ui_switch_row", lx_most_called(s, rows, "ui_switch_row")?);
        Ok(o)
    })
}

/// Button: into_any names the type (and gives its size); Div::child::<Button> calls it. With the
/// tie that left the style fields out, if one did, for `search` to note.
fn part_button(s: &Scan) -> R<Arc<(Out, Option<String>)>> {
    s.memo("_native/button", || {
        let mut o = Out::new();
        let (btn_any, btn_size) = lx_type_into_any(s, "mana_gpui::components::button::Button", "ui_button")?;
        let mut cb = Vec::new();
        for r in par_map(s.img.pool(), &s.lx_callers(btn_any), |&site| small_mover(s, site)) {
            if let Some(f) = r? { cb.push(f); }
        }
        o.sym("ui_child_button", lx_most_called(s, cb, "ui_child_button")?);
        // Button::new(out, id, id_len, label: rcx): a leaf that starts with the label's move.
        let bn: Vec<u64> = s.lx_scan(r"\x48\x89\xf8\x48\x8b\x79\x10\x48\x89\xb8..\x00\x00\x0f\x10\x01\x0f\x11\x80", Some(0x300), None)
            .into_keys()
            .filter(|&f| s.lx_fn(f).map(|fe| fe.0) == Some(f))
            .filter(|&f| &s.img.read(f, 3)[..] == b"\x48\x89\xf8")
            .collect();
        let button_new = lx_most_called(s, bn, "ui_button_new")?;
        o.sym("ui_button_new", button_new);
        o.field("ui_button_size", btn_size);
        o.field("ui_button_slot", lx_rc_slot(s, btn_size, "ui_button on_click")?);
        let tie = std::cell::Cell::new(None);
        if let Ok(style) = lx_button_style(s, button_new, btn_size, &tie) {
            for (k, v) in style { o.field(k, v); }
        } // optional: plain buttons
        Ok((o, tie.take()))
    })
}

/// Select: into_any names the type; Select::new is the &str constructor that also writes fields
/// past 0x400 (only Select is that large); its setters follow it. With why ui_select_option_new_str
/// alone was not found, if it was not.
fn part_select(s: &Scan) -> R<Arc<(Out, Option<String>)>> {
    s.memo("_native/select", || {
        let switch_new = got(&*part_switch(s)?, "ui_switch_new");
        let mut o = Out::new();
        let (sel_any, sel_size) = lx_type_into_any(s, "leyline::hosted::select::Select", "ui_select")?;
        o.sym("ui_select_into_any", sel_any);
        // Select::new calls Switch::new's second callee, the builder of the inner part that takes the id
        // (the first builds the default style, a helper Select::new does not call on 2.0.102033).
        let sw_calls = s.lx_direct(&s.lx_body(switch_new, None)?);
        if sw_calls.len() < 2 {
            miss!("ui_select_new: Switch::new has fewer than 2 calls");
        }
        let inner_new = sw_calls[1];
        let mut news = Vec::new();
        let select_new = |&site: &u64| -> R<Option<u64>> {
            let Some(fe) = s.lx_fn(site) else { return Ok(None) };
            if fe.1 - fe.0 > 0x400 { return Ok(None); }
            let ins = s.disasm(fe.0, fe.1)?;
            let ops: Vec<&str> = ins.iter().take(12).map(|x| x.op_str.as_str()).collect();
            let hi = ins.iter().filter_map(|x| rmatch(r"^\w+ ptr \[rbx \+ (0x[0-9a-f]+)\]", &x.op_str).map(|m| parse_int(&m[1]).unwrap())).max();
            Ok((ops.iter().any(|o| o.ends_with(", 0x18")) && ops.iter().any(|o| o.ends_with("], rsi"))
                && ops.iter().any(|o| o.ends_with("], rdx")) && hi.is_some_and(|h| 0x400 <= h && h < sel_size))
                .then_some(fe.0))
        };
        for r in par_map(s.img.pool(), &s.lx_callers(inner_new), select_new) {
            if let Some(f) = r? { news.push(f); }
        }
        let new = lx_most_called(s, news, "ui_select_new")?;
        o.sym("ui_select_new", new);
        let (mut label, mut value, mut options): (Option<u64>, Option<u64>, Option<u64>) = (None, None, None);
        let mut opt_size: i64 = 0;
        let mut a = s.func_of(new)?.1;
        while a < new + 0x2000 {
            let Some(fe) = s.lx_fn(a) else { a += 1; continue };
            a = fe.1;
            if !may_move(s, fe.0, fe.1, sel_size) { continue; }
            let ins = s.disasm(fe.0, fe.1)?;
            if fe.1 - fe.0 > 0x200 || !lx_moves(&ins, sel_size) { continue; }
            let ops: Vec<(&str, &str)> = ins.iter().take(12).map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect();
            if value.is_none() && ops.contains(&("mov", "bpl, byte ptr [rdx]")) && ops.contains(&("cmp", "bpl, 0xff")) {
                value = Some(fe.0);
            } else if options.is_none()
                && ops.iter().any(|&(m, o)| m == "imul" && rmatch(r"^rcx, qword ptr \[rdx \+ 0x10\], 0x[0-9a-f]+$", o).is_some())
            {
                options = Some(fe.0);
                let first = ops.iter().find(|p| p.0 == "imul").unwrap().1; // the first imul, as Python's next()
                opt_size = parse_int(first.rsplit(", ").next().unwrap()).unwrap();
            } else if label.is_none()
                && ops.iter().take(10).any(|&(m, o)| m == "lea" && rmatch(r"^r\w+, \[rsi \+ 0x[0-9a-f]+\]$", o).is_some())
                && ops.contains(&("mov", "r15, rdx")) && !ops.iter().any(|p| p.1.contains("rcx"))
            {
                label = Some(fe.0);
            }
        }
        let (Some(label), Some(value), Some(options)) = (label, value, options) else {
            let p = |v: Option<u64>| v.map_or("None".to_string(), |x| x.to_string());
            miss!("ui_select setters: label {}, value {}, options {}", p(label), p(value), p(options));
        };
        o.sym("ui_select_label", label);
        o.sym("ui_select_value", value);
        o.sym("ui_select_options", options);
        // SelectOption::new(out, value: &str, label: &str): both converted to SharedStrings, value at
        // +0x28, label at +0x40, and the option's last field (a u16 0xffff) at size - 8. The twin that takes
        // the label as a SharedString looks the same but for its arguments, and is the most called one
        // since 2.0.101989.
        if opt_size < 8 { miss!("ui_select_option_new_str: option size {}", pyhex(opt_size)); } // Python: OverflowError
        let mut pat = b"\x66\xc7\x83".to_vec();
        pat.extend_from_slice(&le32(opt_size - 8, "ui_select_option_new_str: option size - 8")?);
        pat.extend_from_slice(b"\xff\xff");
        let mut so = Vec::new();
        let fs: Vec<u64> = s.lx_scan(&esc(&pat), Some(0x140), None).into_keys().collect();
        let codes = par_map(s.img.pool(), &fs, |&f| s.lx_body(f, None).map(|body| (body.iter().any(|x| x.op_str == "xmmword ptr [rbx + 0x28], xmm0")
            && body.iter().any(|x| x.op_str == "xmmword ptr [rbx + 0x40], xmm0") && takes_two_strs(&body)).then(|| code_of(&body))));
        for (&f, code) in fs.iter().zip(codes) {
            if let Some(code) = code? { so.push((f, code, s.lx_ncallers(f))); }
        }
        // Missed alone: the functions after it don't depend on it.
        let mut option_error = None;
        match one_function(so, OPTION_NEW) {
            Ok(f) => o.sym(OPTION_NEW, f),
            Err(e) => option_error = Some(e.msg().to_string()),
        }
        o.field("ui_select_size", sel_size);
        o.field("ui_select_option_size", opt_size);
        o.field("ui_select_slot", lx_rc_slot(s, sel_size, "ui_select on_change")?);
        Ok((o, option_error))
    })
}

/// The text field parts (optional): what `linux_native_text` found, and why it stopped if it did.
fn part_text(s: &Scan) -> R<Arc<(Out, Option<String>)>> {
    s.memo("_native/text", || {
        let mut o = Out::new();
        let e = linux_native_text(s, &mut o).err().map(|e| e.msg().to_string());
        Ok((o, e))
    })
}

/// `_lx_button_style(img, new, size)`: the Button style fields Phoenix's call sites write right
/// after Button::new (icon u16, scale u8, variant u8). A tie is also put in `tie`, for the
/// search to note.
fn lx_button_style(s: &Scan, new: u64, size: i64, tie: &std::cell::Cell<Option<String>>) -> R<Vec<(&'static str, i64)>> {
    let (mut ffff, mut twos) = (BTreeSet::new(), BTreeSet::new());
    let mut reg: HashMap<String, i64> = HashMap::new();
    let (b, e) = s.func_of(new)?;
    for x in s.disasm(b, e)? {
        if x.mnemonic != "mov" { continue; }
        if let Some(m) = rmatch(r"^(\w+), (0x[0-9a-f]+|\d+)$", &x.op_str) {
            if let Some(v) = int0(&m[2]) { reg.insert(m[1].to_string(), v); }
        }
        if let Some(m) = rmatch(r"^(byte|word) ptr \[rax \+ (0x[0-9a-f]+)\], (\w+)$", &x.op_str) {
            let g3 = &m[3];
            let v = if g3.starts_with("0x") || g3.bytes().all(|c| c.is_ascii_digit()) { int0(g3) } else { reg.get(g3).copied() };
            let off = parse_int(&m[2]).unwrap();
            if &m[1] == "word" && v == Some(0xffff) {
                ffff.insert(off);
            } else if &m[1] == "byte" && v == Some(2) {
                twos.insert(off);
            }
        }
    }
    let mut words: Counter<i64> = Counter::new();
    // defaultdict(Counter), in insertion order
    let mut bytes_: Vec<(i64, Counter<i64>)> = Vec::new();
    let mut callers = s.lx_callers(new);
    callers.sort();
    // Each site's stores into the Button, (word?, offset, value), then counted in site order.
    let sites: Vec<u64> = callers.into_iter().take(600).collect();
    let stores = |&site: &u64| -> R<Vec<(bool, i64, i64)>> {
        let mut out = Vec::new();
        let mut a: Option<i64> = None;
        let mut regs: HashMap<String, i64> = HashMap::new();
        for x in s.disasm(site - 0x40, site + 0x140)? {
            if x.address < site {
                if x.mnemonic == "lea" {
                    if let Some(m) = rmatch(r"^rdi, \[rsp(?: \+ (0x[0-9a-f]+))?\]$", &x.op_str) {
                        a = Some(m.get(1).map_or(0, |g| parse_int(g.as_str()).unwrap()));
                    }
                }
                continue;
            }
            let Some(base) = a else { continue };
            if x.address == site { continue; }
            if x.mnemonic == "lea" {
                if let Some(m) = rmatch(r"^(r\w+), \[rsp(?: \+ (0x[0-9a-f]+))?\]$", &x.op_str) {
                    regs.insert(m[1].to_string(), m.get(2).map_or(0, |g| parse_int(g.as_str()).unwrap()));
                }
            }
            if x.mnemonic == "mov" {
                if let Some(m) = rmatch(r"^(byte|word) ptr \[(r\w+)(?: \+ (0x[0-9a-f]+))?\], (0x[0-9a-f]+|\d+)$", &x.op_str) {
                    let r = &m[2];
                    let mut off = m.get(3).map_or(0, |g| parse_int(g.as_str()).unwrap());
                    if r == "rsp" {
                        off -= base;
                    } else if let Some(&rv) = regs.get(r) {
                        off += rv - base;
                    } else {
                        continue;
                    }
                    let v = int0(&m[4]).unwrap();
                    if 0 <= off && off < size { out.push((&m[1] == "word", off, v)); }
                }
            }
            if x.mnemonic == "call" && !x.op_str.contains("rip") { break; }
        }
        Ok(out)
    };
    for site in par_map(s.img.pool(), &sites, stores) {
        for (word, off, v) in site? {
            if word {
                words.add(off);
            } else {
                match bytes_.iter_mut().find(|p| p.0 == off) {
                    Some(p) => p.1.add(v),
                    None => { let mut c = Counter::new(); c.add(v); bytes_.push((off, c)); }
                }
            }
        }
    }
    // max over sets (Python: hash order on ties): a tie is a miss. The style fields are optional
    // and the caller goes on without them, so the tie is noted (--errors lists it under "fields").
    let tie = |e: &Miss| tie.set(Some(format!("{} (the button style fields are left out)", e.msg())));
    let icon = max_unique(ffff.iter().copied(), |o| words.get(&o), "ui_button_icon").inspect_err(tie)?;
    // `bytes_[o][1]` inserts an empty Counter for each o in twos (defaultdict)
    for &t in &twos {
        if !bytes_.iter().any(|p| p.0 == t) { bytes_.push((t, Counter::new())); }
    }
    let byte_count = |o: i64, v: i64| bytes_.iter().find(|p| p.0 == o).map_or(0, |p| p.1.get(&v));
    let scale = max_unique(twos.iter().copied(), |o| byte_count(o, 1), "ui_button_scale").inspect_err(tie)?;
    let variant = pymax(bytes_.iter().map(|p| p.0), |o| {
        bytes_.iter().find(|p| p.0 == o).unwrap().1.order.iter().filter(|&&v| v < 16).count()
    });
    let (Some(icon), Some(scale), Some(variant)) = (icon, scale, variant) else { miss!("ui_button style fields not found") };
    let nvar = bytes_.iter().find(|p| p.0 == variant).unwrap().1.len();
    if words.get(&icon) == 0 || byte_count(scale, 1) == 0 || nvar < 4
        || icon == scale || icon == variant || scale == variant
    {
        miss!("ui_button style fields not found");
    }
    Ok(vec![("ui_button_icon", icon), ("ui_button_scale", scale), ("ui_button_variant", variant)])
}

/// `_linux_native_text(img, S, F)`: a leyline TextInput element over an Entity<FieldState> that
/// owns the text. What it finds before a miss stays in `o`, as in Python.
fn linux_native_text(s: &Scan, o: &mut Out) -> R<()> {
    let d = s.img.text_bytes();
    let t0 = s.img.text.0;
    let (ti_any, ti_size) = lx_type_into_any(s, "leyline::hosted::text_input::TextInput", "ui_text_input")?;
    o.field("ui_text_input_size", ti_size);
    let mut cti = Vec::new();
    for r in par_map(s.img.pool(), &s.lx_callers(ti_any), |&site| small_mover(s, site)) {
        if let Some(f) = r? { cti.push(f); }
    }
    let child = lx_most_called(s, cti, "ui_child_text_input")?;
    o.sym("ui_child_text_input", child);

    // TextInput::new(out, &entity) and .placeholder(out, self, s): called right before the child.
    let mut near: Counter<u64> = Counter::new();
    let sites: Vec<u64> = s.lx_callers(child).into_iter().take(400).collect();
    for calls in par_map(s.img.pool(), &sites, |&site| s.disasm(site - 0x100, site).map(|ins| s.lx_direct(&ins))) {
        let calls = calls?;
        for &t in &calls[calls.len().saturating_sub(6)..] { near.add(t); }
    }
    let (mut new, mut ph) = (None, None);
    for (t, _) in near.most_common().into_iter().take(40) {
        let head = s.img.read(t, 16);
        if new.is_none() && head.starts_with(b"\x53\x48\x89\xfb\x48\x81\xc7\x98\x02\x00\x00") {
            new = Some(t);
        }
        if ph.is_none() {
            let ins = s.lx_body(t, Some(0x60))?;
            if ins.iter().take(10).any(|x| x.mnemonic == "lea" && rmatch(r"^r\w+, \[rsi \+ 0x1d8\]$", &x.op_str).is_some())
                && lx_moves(&s.lx_body(t, None)?, ti_size)
            {
                ph = Some(t);
            }
        }
    }
    let (Some(new), Some(ph)) = (new, ph) else {
        let p = |v: Option<u64>| v.map_or("None".to_string(), |x| x.to_string());
        miss!("ui_text_input: new {}, placeholder {}", p(new), p(ph));
    };
    o.sym("ui_text_input_new", new);
    o.sym("ui_text_input_placeholder", ph);

    // cx.new(|window, cx| FieldState::new(window, cx)) -> Entity<FieldState>: (out, app, window).
    let named: Vec<(u64, u64)> = s.funcs_referencing("mana_gpui::field_state::FieldState")?.into_iter()
        .filter(|&(b, e)| 0x40 <= e - b && e - b <= 0xc0).collect();
    if named.is_empty() { miss!("ui_field_state_new: no FieldState helper"); }
    // max over a Python set of tuples (hash order on ties): a tie is a miss
    let helper = max_unique(named.iter().map(|p| p.0), |b| s.lx_ncallers(b), "ui_field_state_new: FieldState helper")?.unwrap();
    let thunks: BTreeSet<u64> = find_bytes(s.img.pool(), &esc(b"\x53\x48\x89\xd1\x48\x89\xf2\x48\x89\xfb\x31\xf6\xe8"), d)
        .into_iter().map(|m| t0 + m.0 as u64).collect();
    let mut fsn = Vec::new();
    let calls_thunk = |&c: &u64| -> R<Option<u64>> {
        let Some(fe) = s.lx_fn(c) else { return Ok(None) };
        Ok((0x120 <= fe.1 - fe.0 && fe.1 - fe.0 <= 0x400 && s.lx_direct(&s.disasm(fe.0, fe.1)?).iter().any(|t| thunks.contains(t)))
            .then_some(fe.0))
    };
    for r in par_map(s.img.pool(), &s.lx_callers(helper), calls_thunk) {
        if let Some(f) = r? { fsn.push(f); }
    }
    let fsn = lx_most_called(s, fsn, "ui_field_state_new")?;
    o.sym("ui_field_state_new", fsn);

    // FieldState::text(out, field, app): EntityMap::get(app + 0x28, field+0xb0 ids) for the
    // RichTextState, then a copy of its text (ptr +0x38, len +0x40).
    let mut ft = Vec::new();
    for (b, e) in s.funcs_referencing("mana_gpui::components::rich_text::state::RichTextState")? {
        if e - b > 0x300 { continue; }
        let ins = s.disasm(b, e.min(b + 0x80))?;
        let has = |t: &str| ins.iter().any(|x| x.op_str == t);
        if has("rdi, [rdx + 0x28]") && has("eax, dword ptr [rsi + 0xb0]")
            && ins.iter().any(|x| rmatch(r"^r\w+, qword ptr \[r\w+ \+ 0x38\]$", &x.op_str).is_some())
            && ins.iter().any(|x| rmatch(r"^r\w+, qword ptr \[r\w+ \+ 0x40\]$", &x.op_str).is_some())
        {
            ft.push(b);
        }
    }
    let ftext = lx_most_called(s, ft, "ui_field_state_text")?;
    o.sym("ui_field_state_text", ftext);
    let Some(&emg) = s.lx_direct(&s.lx_body(ftext, None)?).first() else {
        miss!("ui_entity_map_get: FieldState::text has no calls") // Python: IndexError
    };
    o.sym("ui_entity_map_get", emg);

    // Discord's set_value closure (call_mut): takes its String (cap := -1), checks FieldState's
    // TypeId (the constant field_state_new stores in the handle), calls FieldState::set_value.
    let mut tid: Option<Vec<u8>> = None;
    for x in s.lx_body(fsn, None)? {
        if x.mnemonic.starts_with("mov") && x.op_str.contains("xmm") && x.op_str.contains("rip") {
            let Some(t) = rip_target(&x) else { miss!("ui_field_set_value_call: FieldState TypeId not found") };
            tid = Some(s.img.read(t, 16).to_vec());
            break;
        }
    }
    let Some(tid) = tid else { miss!("ui_field_set_value_call: FieldState TypeId not found") };
    let rts: BTreeSet<u64> = s.strings("mana_gpui::components::rich_text::state::RichTextState").into_iter().collect();
    let (begs, ends) = s.img.funcs()?;
    let setv = bre(r"[\x48\x49]\xc7[\x00-\x07]\xff\xff\xff\xff|\x48\x83[\x08-\x0f]\xff");
    let mut found: Vec<(u64, u64)> = Vec::new();
    for (&b, &e) in begs.iter().zip(ends.iter()) {
        let (b, e) = (b as u64, e as u64);
        if !(0x80 <= e - b && e - b <= 0x180) { continue; }
        let w = pyslice(d, b as i64 - t0 as i64, e as i64 - t0 as i64);
        let Some(j) = memchr::memmem::find(w, b"\x66\x0f\x74\x05") else { continue };
        let c = b as i64 + j as i64 + 8 + from_le_signed(&w[(j + 4).min(w.len())..(j + 8).min(w.len())]);
        if c < 0 || s.img.read(c as u64, 16)[..] != tid[..] { continue; }
        if !setv.is_match(&w[..w.len().min(0x60)]) { continue; }
        let ins = s.disasm(b, e)?;
        if !ins.iter().any(|x| x.op_str == "byte ptr [rax], 1") { continue; } // *done = 1
        for t in s.lx_direct(&ins) {
            // FieldState::set_value: large, names RichTextState, 2+ callers
            let Some(fe) = s.lx_fn(t) else { continue };
            if 0x180 <= fe.1 - fe.0 && fe.1 - fe.0 <= 0x600 && s.lx_ncallers(t) >= 2
                && s.disasm(fe.0, fe.1)?.iter().any(|x| x.mnemonic == "lea" && x.op_str.contains("rip")
                    && rip_target(x).is_some_and(|r| rts.contains(&r)))
            {
                found.push((e - b, b));
                break;
            }
        }
    }
    let Some(&(_, call)) = found.iter().min() else { miss!("ui_field_set_value_call: not found") };
    o.sym("ui_field_set_value_call", call);
    // Its FnMut vtable {drop, size 0x18, align 8, call_once, call_mut} and App::update_entity,
    // called with that vtable in r9 and the type name's length (0x22) in ecx.
    let mut vts = Vec::new();
    for at in s.qword_hits(call) {
        let vt = at.wrapping_sub(0x20);
        if s.qword(vt + 8) == 0x18 && s.qword(vt + 16) == 8 { vts.push(vt); }
    }
    let vt = one(vts, "ui_field_set_value vtable")?;
    o.field("ui_field_set_value_vtable", vt as i64);
    let mut ue = BTreeSet::new();
    for site in s.refs(vt) {
        let ins: Vec<Ins> = s.disasm(site, site + 0x30)?.into_iter().take(6).collect();
        if !ins.is_empty() && ins[0].op_str.starts_with("r9, ") && ins.iter().any(|x| x.op_str == "ecx, 0x22") {
            ue.extend(s.lx_direct(&ins));
        }
    }
    o.sym("ui_update_entity", one(ue, "ui_update_entity")?);
    // gpui App::notify(app: rdi, entity id: esi lo, edx hi), what a view's cx.notify() calls.
    let mut notify = BTreeSet::new();
    let outer: Vec<u64> = s.lx_direct(&s.lx_body(call, None)?).into_iter().collect::<BTreeSet<u64>>().into_iter().collect();
    // each callee's callees that look like notify, the callees in order, as their own work
    let notifies = |&t: &u64| -> R<Vec<u64>> {
        let Ok(body) = s.lx_body(t, None) else { return Ok(Vec::new()) };
        let inner: BTreeSet<u64> = s.lx_direct(&body).into_iter().collect();
        let mut out = Vec::new();
        for u in inner {
            if s.lx_ncallers(u) < 1000 { continue; }
            let head: Vec<Ins> = s.disasm(u, u + 0x40)?.into_iter().take(16).collect();
            if stores_id_pair(&head) { out.push(u); }
        }
        Ok(out)
    };
    for r in par_map_by(s.img.pool(), &outer, 2, notifies) { notify.extend(r?); }
    o.sym("ui_app_notify", one(notify, "ui_app_notify")?);
    Ok(())
}

/// `_lx_stores_id_pair`: App::notify's head stores the entity id pair it gets in esi, edx to the
/// stack: `mov dword ptr [rsp], esi; mov dword ptr [rsp + 4], r32`, r32 being edx or a copy of it
/// (2.0.102033 copies it to ecx first; 2.0.102086 stores edx itself and copies it to ebp).
fn stores_id_pair(head: &[Ins]) -> bool {
    let movs = || head.iter().filter(|x| x.mnemonic == "mov");
    let hi: BTreeSet<&str> = movs().filter_map(|x| x.op_str.strip_prefix("dword ptr [rsp + 4], "))
        .filter(|r| r.len() > 1 && r.starts_with('e') && r[1..].bytes().all(|c| c.is_ascii_lowercase())).collect();
    let copied = |r: &str| r == "edx" || movs().any(|x| x.op_str.strip_suffix(", edx") == Some(r));
    movs().any(|x| x.op_str == "dword ptr [rsp], esi") && !hi.is_empty()
        && (hi.iter().any(|r| copied(r)) || head.iter().any(|x| x.op_str == "ecx, edx"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dis::tests::code;

    // SelectOption::new(out, value: &str, label: &str) and its twin with a SharedString label, as on
    // stable 2.0.101686 and 2.0.101989 (shortened).
    const STRS: &str = "10 push rbx\n14 mov r14, r8\n18 mov r15, rcx\n1c mov rbx, rdi\n20 call 0x900\n24 mov rsi, r15\n\
                        28 mov rdx, r14\n2c call 0x900\n30 lea rax, [rip + 0x500]\n34 je 0x3c\n38 mov rax, rbx\n3c ret";
    const TWIN: &str = "50 push rbx\n54 mov r14, rcx\n58 mov rbx, rdi\n5c call 0x900\n60 mov rax, qword ptr [r14 + 0x10]\n64 ret";

    #[test]
    fn select_option_takes_the_label_as_text() {
        assert!(takes_two_strs(&code(STRS)));
        assert!(!takes_two_strs(&code(TWIN)));
        // r8 kept for something else than a &str's length
        assert!(!takes_two_strs(&code("10 mov r14, r8\n14 mov qword ptr [rbx], r14\n18 ret")));
        assert!(!takes_two_strs(&[]));
    }

    #[test]
    fn one_function_takes_copies_and_misses_on_two_kinds() {
        let a = code_of(&code(STRS));
        // the same function compiled a second time, at 0x110: its jump and its distance to the data differ
        let copy = code_of(&code(&STRS.replace("10 push", "110 push").replace("je 0x3c", "je 0x13c").replace("0x500", "0x400")));
        assert_eq!(a, copy);
        let other = code_of(&code(&STRS.replace("28 mov rdx, r14\n2c call 0x900", "28 mov rdx, r14\n2c call 0x908")));
        assert_ne!(a, other);
        assert_eq!(one_function(vec![(0x10, a.clone(), 18), (0x110, copy.clone(), 43)], "x"), Ok(0x110));
        assert_eq!(one_function(vec![(0x10, a.clone(), 1)], "x"), Ok(0x10));
        assert_eq!(one_function(vec![(0x10, a.clone(), 7), (0x110, copy.clone(), 7)], "x"), Ok(0x10));   // the first on a tie
        assert_eq!(one_function(vec![(0x10, a, 1), (0x110, copy, 2), (0x210, other, 500)], "x"),
                   Err(Miss::Error("x: 2 different functions fit".into())));
        assert_eq!(one_function(vec![], "x"), Err(Miss::Error("x: not found".into())));
    }

    /// The first 16 instructions of `hex`.
    fn head(hex: &str) -> Vec<Ins> {
        use capstone::prelude::*;
        let code: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        let cs = Capstone::new().x86().mode(arch::x86::ArchMode::Mode64).build().unwrap();
        let insns = cs.disasm_all(&code, 0x1000).unwrap();
        insns.iter().take(16)
            .map(|x| Ins { address: x.address(), size: x.len() as u8, mnemonic: x.mnemonic().unwrap().into(), op_str: x.op_str().unwrap().into() }).collect()
    }

    #[test]
    fn app_notify_stores_its_id_pair() {
        // 2.0.102086: six pushes, sub rsp, 0xc8; mov ebp, edx; ..; mov [rsp], esi; mov [rsp + 4], edx
        let yes = ["554157415641554154534881ecc800000089d54189f74989fd89342489542404",
                   "89d1893424894c2404"];   // 2.0.102033: mov ecx, edx; mov [rsp], esi; mov [rsp + 4], ecx
        for hex in yes { assert!(stores_id_pair(&head(hex)), "{hex}"); }
        let no = ["5541565348837f4800757589d589f34989fe48c74748ffffffff",   // the ids kept in ebx, ebp
                  "4156534883ec284c89cb4d89c14989c889d189f24889fe4c8d7424104c89",   // mov ecx, edx, no stores
                  "893424895c2404"];   // the high half from a register that is not edx
        for hex in no { assert!(!stores_id_pair(&head(hex)), "{hex}"); }
    }

    #[test]
    fn a_missing_optional_part_is_only_its_own_miss() {
        let mut n = Native { syms: vec![("ui_select_new", 0x10)], fields: Vec::new(), text_error: None, option_error: None };
        assert_eq!(lookup(&n, "ui_select_new"), Ok(0x10));
        assert_eq!(lookup(&n, OPTION_NEW), Err(Miss::Error(format!("_linux_native has no {OPTION_NEW}"))));
        n.text_error = Some("no text".into());
        n.option_error = Some("no option".into());
        assert_eq!(lookup(&n, "ui_select_new"), Ok(0x10));
        assert_eq!(lookup(&n, "ui_app_notify"), Err(Miss::Error("no text".into())));
        assert_eq!(lookup(&n, OPTION_NEW), Err(Miss::Error("no option".into())));
    }

    #[test]
    fn max_unique_misses_on_a_tie() {
        assert_eq!(max_unique([3u64, 5, 4], |x| x, "x"), Ok(Some(5)));
        assert_eq!(max_unique(Vec::<u64>::new(), |x| x, "x"), Ok(None));
        // a tie below the maximum is no matter
        assert_eq!(max_unique([0x10i64, 0x20, 0x30], |o| if o == 0x30 { 2 } else { 1 }, "x"), Ok(Some(0x30)));
        assert_eq!(max_unique([0x10i64, 0x20, 0x30], |o| if o == 0x10 { 1 } else { 2 }, "ui_button_icon"),
                   Err(Miss::Error("ui_button_icon: 0x20 and 0x30 tie with 2 each".into())));
    }
}
