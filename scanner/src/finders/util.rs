//! The scan context and the helpers phxpatch.py's Linux finders share, ported one to one. Each
//! function names the Python it ports; keep them in step, since the Python scan is the oracle.
use crate::dis::{Dis, Ins};
use crate::image::Image;
use regex::Regex;
use std::any::Any;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex, OnceLock};

/// Why a finder found nothing. `Error` is phxpatch's PatchError (the scan lists it), `Absent` its
/// Absent (an optional symbol this build does not have: not listed).
#[derive(Clone, Debug, PartialEq)]
pub enum Miss {
    Error(String),
    Absent(String),
    /// phxpatch's Refused: the function is there, but changed in a way the runtime cannot use. An
    /// error, and no fallback may stand in for the finder: it would find the same function.
    Refused(String),
}

impl Miss {
    pub fn msg(&self) -> &str {
        match self { Miss::Error(m) | Miss::Absent(m) | Miss::Refused(m) => m }
    }
}

impl From<crate::image::Error> for Miss {
    fn from(e: crate::image::Error) -> Miss { Miss::Error(e.0) }
}

pub type R<T> = Result<T, Miss>;

/// `raise PatchError(f"...")`.
#[macro_export]
macro_rules! miss {
    ($($t:tt)*) => { return Err($crate::finders::util::Miss::Error(format!($($t)*))) }
}

/// `raise Refused(f"...")`.
#[macro_export]
macro_rules! refuse {
    ($($t:tt)*) => { return Err($crate::finders::util::Miss::Refused(format!($($t)*))) }
}
pub use miss;

/// Ordered (name, value) pairs: a Python dict of fields, in insertion order.
pub type Fields = Vec<(String, i64)>;

type MemoCell = Arc<OnceLock<Arc<dyn Any + Send + Sync>>>;

/// What every finder gets: the image and a memo for values phxpatch caches on the image
/// (`img.__dict__`), so one group search serves every symbol it names. Shared by the scan's
/// threads: each memo key is computed once, and a thread that needs a key another one is
/// computing waits for it.
pub struct Scan<'a> {
    pub img: &'a dyn Image,
    memo: Mutex<HashMap<String, MemoCell>>,
    /// `note`s: errors for something a finder went on without.
    notes: Mutex<Vec<(String, String)>>,
}

/// A symbol found by a fallback, not by its own finder.
#[derive(Clone, Debug, PartialEq)]
pub struct Fallback { pub by: &'static str, pub why: String }

thread_local! {
    /// A capstone handle per thread (one is not safe to share).
    static DIS: Dis = Dis::new();
}

impl<'a> Scan<'a> {
    pub fn new(img: &'a dyn Image) -> Scan<'a> {
        Scan { img, memo: Mutex::new(HashMap::new()), notes: Mutex::new(Vec::new()) }
    }

    /// Lists an error (`--errors`: [name, why]) for something a finder left out and went on
    /// without, which its own result cannot say.
    pub fn note(&self, name: &str, why: &str) {
        self.notes.lock().unwrap_or_else(|e| e.into_inner()).push((name.to_string(), why.to_string()));
    }

    /// The notes, sorted: they come from the threads in any order, and the list must not depend on it.
    pub fn notes(&self) -> Vec<(String, String)> {
        let mut v = self.notes.lock().unwrap_or_else(|e| e.into_inner()).clone();
        v.sort();
        v
    }

    /// The value (or the miss) `f` computes, once per scan and key. Like phxpatch's group finders
    /// (`_linux_modal` and the others), a miss is remembered too: the inputs do not change. A
    /// panic in `f` leaves the key unset (the finder that panicked reports it; the next asks again).
    pub fn memo<T: Send + Sync + 'static>(&self, key: &str, f: impl FnOnce() -> R<T>) -> R<Arc<T>> {
        let cell = self.memo.lock().unwrap_or_else(|e| e.into_inner()).entry(key.to_string()).or_default().clone();
        let v = self.img.pool().once(&cell, || Arc::new(f().map(Arc::new)) as Arc<dyn Any + Send + Sync>);
        v.downcast_ref::<R<Arc<T>>>().expect("memo key used with two types").clone()
    }

    /// `img.disasm(beg, end)` (GOT calls shown as `call 0x<target>`).
    pub fn disasm(&self, beg: u64, end: u64) -> R<Vec<Ins>> { Ok(DIS.with(|d| d.disasm(self.img, beg, end))?) }

    /// `img.func_of(rva)`.
    pub fn func_of(&self, rva: u64) -> R<(u64, u64)> { Ok(self.img.func_of(rva)?) }

    /// `_lx_fn`: the function covering `rva`, or None.
    pub fn lx_fn(&self, rva: u64) -> Option<(u64, u64)> { self.img.func_of(rva).ok() }

    /// `_lx_body(img, f, limit)`: the function starting at/covering `f`, cut at `limit` bytes.
    pub fn lx_body(&self, f: u64, limit: Option<u64>) -> R<Vec<Ins>> {
        let (b, e) = self.func_of(f)?;
        self.disasm(b, limit.map_or(e, |l| e.min(b + l)))
    }

    /// `img.strings(text)`.
    pub fn strings(&self, text: &str) -> Vec<u64> { self.img.strings(text) }

    /// `img.refs(rva)`.
    pub fn refs(&self, rva: u64) -> Vec<u64> { self.img.refs(rva) }

    /// `funcs_referencing`: (start, end) of every function with a rip-relative reference to a
    /// string that starts with `text`. Raises (like Python) when a referring site has no function.
    pub fn funcs_referencing(&self, text: &str) -> R<BTreeSet<(u64, u64)>> {
        let mut out = BTreeSet::new();
        for s in self.strings(text) {
            for site in self.refs(s) {
                out.insert(self.func_of(site)?);
            }
        }
        Ok(out)
    }

    /// `_string_funcs`: starts of the functions referencing a string that starts with `text`
    /// (sites outside any function are skipped).
    pub fn string_funcs(&self, text: &str) -> BTreeSet<u64> {
        let mut out = BTreeSet::new();
        for s in self.strings(text) {
            for r in self.refs(s) {
                if let Some((b, _)) = self.lx_fn(r) { out.insert(b); }
            }
        }
        out
    }

    /// `_rel32_index(img, opcode)`: every `opcode rel32` in .text as (targets, sites), sorted by
    /// target (stable).
    pub fn rel32_index(&self, opcode: u8) -> Arc<(Vec<i64>, Vec<u32>)> {
        self.memo(&format!("_rel32_index/{opcode}"), || {
            if opcode == 0xE8 {
                // the call index without its GOT calls (their sites start with 0xFF), in its order
                let idx = self.lx_call_index();
                let (b, t0) = (self.img.text_bytes(), self.img.text().0);
                return Ok(idx.0.iter().zip(&idx.1).filter(|p| b[(*p.1 as u64 - t0) as usize] == 0xE8).map(|(&t, &s)| (t, s)).unzip());
            }
            let v = self.rel32_sweep(opcode, None);
            let n = v.len();
            Ok(crate::image::sort_by_target(self.img.pool(), v, self.img.text(), n))
        }).unwrap()
    }

    /// `_rel32_sites(img, opcode, target)`: sites of `opcode rel32` to target, plus (ELF) the GOT
    /// calls (0xE8 -> ff 15) or jumps (0xE9 -> ff 25) to it; sorted.
    pub fn rel32_sites(&self, opcode: u8, target: u64) -> Vec<u64> {
        let mut out: Vec<u64> = if self.in_text(target) {
            let idx = self.rel32_index(opcode);
            let (t, s) = (&idx.0, &idx.1);
            let lo = t.partition_point(|&x| x < target as i64);
            let hi = t.partition_point(|&x| x <= target as i64);
            s[lo..hi].iter().map(|&x| x as u64).collect()
        } else {
            self.rel32_sweep(opcode, Some(target)).into_iter().map(|p| p.1 as u64).collect()
        };
        let g = self.img.got_calls();
        let want = if opcode == 0xE8 { 0x15 } else { 0x25 };
        for i in 0..g.sites.len() {
            if g.targets[i] as u64 == target && g.ops[i] == want { out.push(g.sites[i] as u64); }
        }
        out.sort();
        out
    }

    /// Every `opcode rel32` in .text as (target, site), in site order: those to `target` when
    /// given, else those to .text (the index; `in_text` sends the other lookups here). A third of
    /// the 0xE8 bytes in .text are not calls and point outside it (2.7M bytes, 1.76M kept).
    fn rel32_sweep(&self, opcode: u8, target: Option<u64>) -> Vec<(i64, u32)> {
        let b = self.img.text_bytes();
        let t0 = self.img.text().0 as i64;
        let (lo, hi) = match target {
            Some(x) => (x as i64, x as i64 + 1),
            None => (t0, t0 + self.img.text().1 as i64),
        };
        crate::image::sweep(self.img.pool(), b.len().saturating_sub(5), |r| {
            let mut v = Vec::new();
            for i in memchr::memchr_iter(opcode, &b[r.clone()]) {
                let i = r.start + i;
                let site = t0 + i as i64;
                let to = site + 5 + i32::from_le_bytes(b[i + 1..i + 5].try_into().unwrap()) as i64;
                // site fits: .text lies in the image, which open() keeps under 4 GiB
                if (lo..hi).contains(&to) { v.push((to, site as u32)); }
            }
            v
        })
    }

    /// Whether the rel32 indexes hold the calls to `target` (see rel32_sweep).
    fn in_text(&self, target: u64) -> bool {
        (self.img.text().0..self.img.text().0 + self.img.text().1).contains(&target)
    }

    /// `_call_sites(img, target)`.
    pub fn call_sites(&self, target: u64) -> Vec<u64> { self.rel32_sites(0xE8, target) }

    /// `_lx_call_index`: every `call rel32` and `call [rip + GOT]` as (targets, sites), sorted by
    /// target (stable; rel32 calls first, then GOT calls, in site order).
    pub fn lx_call_index(&self) -> Arc<(Vec<i64>, Vec<u32>)> {
        self.memo("_lx_calls", || Ok(self.lx_calls(None))).unwrap()
    }

    /// lx_call_index's entries: those to .text, or (`Some(target)`) all those to `target`.
    fn lx_calls(&self, target: Option<u64>) -> (Vec<i64>, Vec<u32>) {
        let mut v = self.rel32_sweep(0xE8, target);
        let split = v.len();
        let g = self.img.got_calls();
        for i in 0..g.sites.len() {
            let keep = match target { Some(x) => g.targets[i] as u64 == x, None => self.in_text(g.targets[i] as u64) };
            if g.ops[i] == 0x15 && keep { v.push((g.targets[i] as i64, g.sites[i])); }
        }
        crate::image::sort_by_target(self.img.pool(), v, self.img.text(), split)
    }

    /// `_lx_callers(img, target)`: call sites (rel32 and GOT) of target, in index order.
    pub fn lx_callers(&self, target: u64) -> Vec<u64> {
        if !self.in_text(target) { return self.lx_calls(Some(target)).1.into_iter().map(|x| x as u64).collect(); }
        let idx = self.lx_call_index();
        let lo = idx.0.partition_point(|&x| x < target as i64);
        let hi = idx.0.partition_point(|&x| x <= target as i64);
        idx.1[lo..hi].iter().map(|&x| x as u64).collect()
    }

    /// `_lx_ncallers(img, target)`.
    pub fn lx_ncallers(&self, target: u64) -> usize {
        if !self.in_text(target) { return self.lx_calls(Some(target)).0.len(); }
        let idx = self.lx_call_index();
        idx.0.partition_point(|&x| x <= target as i64) - idx.0.partition_point(|&x| x < target as i64)
    }

    /// `_lx_direct(img, ins)`: call targets in order, `call 0x..` and `call [rip + GOT]` (the
    /// latter already shown as `call 0x..` by disasm, so both are the hex form here).
    pub fn lx_direct(&self, ins: &[Ins]) -> Vec<u64> {
        ins.iter().filter(|x| x.mnemonic == "call").filter_map(|x| {
            if x.op_str.starts_with("0x") { return parse_int(&x.op_str).map(|v| v as u64); }
            if x.op_str.starts_with("qword ptr [rip") { return self.img.got_target(x.address); }
            None
        }).collect()
    }

    /// `_lx_scan(img, pattern, max_size, max_into)`: functions containing a match of the byte regex
    /// `pattern` in .text, {function start: [match rvas]}; matches outside functions, in functions
    /// larger than max_size, or more than max_into bytes into them are left out. `pattern` uses
    /// Rust regex syntax (see `bre`).
    pub fn lx_scan(&self, pattern: &str, max_size: Option<u64>, max_into: Option<u64>) -> BTreeMap<u64, Vec<u64>> {
        let d = self.img.text_bytes();
        let t0 = self.img.text().0;
        let mut out: BTreeMap<u64, Vec<u64>> = BTreeMap::new();
        let t = std::time::Instant::now();
        let ms: Vec<usize> = bre(pattern).find_iter(d).map(|m| m.start()).collect();
        let t_re = t.elapsed().as_secs_f64();
        let n = ms.len();
        for start in ms {
            let rva0 = start;
            let rva = t0 + rva0 as u64;
            let Some((b, e)) = self.lx_fn(rva) else { continue };
            if max_size.is_some_and(|x| x != 0 && e - b > x) || max_into.is_some_and(|x| x != 0 && rva - b > x) {
                continue;
            }
            out.entry(b).or_default().push(rva);
        }
        SCAN_STATS.lock().unwrap_or_else(|e| e.into_inner()).push((pattern.to_string(), t_re, t.elapsed().as_secs_f64(), n));
        out
    }

    /// Whether qword_index holds every hit of `value`: pointers into .text or .rodata (functions
    /// and strings, what the finders look up).
    fn indexed(&self, value: u64) -> bool {
        let (t, r) = (self.img.text(), self.img.rodata());
        let to = value.wrapping_sub(self.img.base());
        (t.0..t.0 + t.1).contains(&to) || (r.0..r.0 + r.1).contains(&to)
    }

    /// RVAs of the pointers to `rva` in the image's data (`qword_hits` of `img.base + rva`).
    pub fn pointers_to(&self, rva: u64) -> Vec<u64> { self.qword_hits(self.img.base().wrapping_add(rva)) }

    /// Every qword of `_qwords(img)` that `indexed` covers, as (value, section index, rva), sorted:
    /// a value's hits are then in qword_hits' order (section by section, by address). A qword is
    /// one when memmem in qword_hits would find it: 8-aligned in its section, inside it, in one
    /// file piece.
    pub fn qword_index(&self) -> Arc<Vec<(u64, u8, u64)>> {
        self.memo("_qword_index", || {
            let mut v = Vec::new();
            for (k, (sec, size)) in self.qword_sections().into_iter().enumerate() {
                let end = sec + size;
                for (prva, piece) in self.img.file_pieces(sec, size) {
                    let first = prva + (8 - (prva - sec) % 8) % 8;   // the first 8-aligned rva in the piece
                    let mut at = first;
                    while at + 8 <= prva + piece.len() as u64 && at + 8 <= end {
                        let o = (at - prva) as usize;
                        let q = u64::from_le_bytes(piece[o..o + 8].try_into().unwrap());
                        if q != 0 && self.indexed(q) { v.push((q, k as u8, at)); }
                        at += 8;
                    }
                }
            }
            crate::image::par_sort_by_key(self.img.pool(), &mut v, |e| (e.0, e.1, e.2));
            Ok(v)
        }).unwrap()
    }

    /// The sections phxpatch's `_qwords(img)` reads as qwords, in its order: ".rdata" (.rodata up
    /// to the end of .data.rel.ro and .got) and ".data", each as (rva, size rounded down to 8).
    pub fn qword_sections(&self) -> Vec<(u64, u64)> {
        [self.img.rdata(), self.img.section(".data").unwrap_or((0, 0))]
            .into_iter().filter(|s| s.1 >= 8).map(|(a, n)| (a, n / 8 * 8)).collect()
    }

    /// RVAs of the qwords equal to `value` in `_qwords(img)`, in its order: what Python gets from
    /// `for sec_rva, q in _qwords(img): for i in np.nonzero(q == value)[0]: sec_rva + i * 8`.
    /// Searched in the mapped file, with no copy of the sections.
    /// Pointers into .text or .rodata come from qword_index; other values (and 0) are searched.
    pub fn qword_hits(&self, value: u64) -> Vec<u64> {
        if self.indexed(value) {
            let idx = self.qword_index();
            let lo = idx.partition_point(|e| e.0 < value);
            let hi = idx.partition_point(|e| e.0 <= value);
            return idx[lo..hi].iter().map(|e| e.2).collect();
        }
        let needle = value.to_le_bytes();
        let finder = memchr::memmem::Finder::new(&needle);
        let mut out = Vec::new();
        for (sec, size) in self.qword_sections() {
            let end = sec + size;
            if value == 0 {
                // zeros also fill what no file data backs: read it all
                let d = self.img.read(sec, size);
                for (i, c) in d.chunks_exact(8).enumerate() {
                    if c == needle { out.push(sec + i as u64 * 8); }
                }
                continue;
            }
            for (prva, piece) in self.img.file_pieces(sec, size) {
                let mut i = 0;
                while let Some(p) = finder.find(&piece[i..]) {
                    let at = prva + (i + p) as u64;
                    if (at - sec) % 8 == 0 && at + 8 <= end { out.push(at); }
                    i += p + 1;
                }
            }
        }
        out
    }

    /// The qword at `rva` as `_qwords` holds it (zero where no file data backs it).
    pub fn qword(&self, rva: u64) -> u64 {
        let b = self.img.read(rva, 8);
        if b.len() < 8 { return 0; }
        u64::from_le_bytes(b[..8].try_into().unwrap())
    }

    /// `_location_funcs_any(img, path)`: starts of the functions referencing a panic Location for
    /// `path` (any line): a qword pointing at the path string followed by its length.
    pub fn location_funcs_any(&self, path: &str) -> BTreeSet<u64> {
        let mut out = BTreeSet::new();
        let secs = self.qword_sections();
        for p in src_path_variants(path) {
            // strings() searches with "/" for a .rs path; the length is the same.
            let len = p.len() as u64;
            for srva in self.strings(&p) {
                for at in self.pointers_to(srva) {
                    // `i + 1 < len(q)`: the length must lie in the same section
                    let (sec, size) = *secs.iter().find(|(a, n)| at >= *a && at < a + n).unwrap();
                    if at + 16 > sec + size || self.qword(at + 8) != len { continue; }
                    for site in self.refs(at) {
                        if let Some((b, _)) = self.lx_fn(site) { out.insert(b); }
                    }
                }
            }
        }
        out
    }

    /// `_crate_location_funcs(img, crate, path)`: functions with a panic Location in
    /// <crate>/src/<path> (any line).
    pub fn crate_location_funcs(&self, krate: &str, path: &str) -> BTreeSet<u64> {
        self.location_funcs_any(&format!("{DESKTOP_SRC}{krate}/src\\{}", path.replace('/', "\\")))
    }

    /// `qword` k qwords after `at` (before it, k < 0), if both lie in the same one of qword_sections.
    pub fn qword_after(&self, at: u64, k: i64) -> Option<u64> {
        let (sec, size) = *self.qword_sections().iter().find(|(a, n)| at >= *a && at < a + n)?;
        let to = at.checked_add_signed(8 * k)?;
        (to >= sec && to + 8 <= sec + size).then(|| self.qword(to))
    }

    /// `n` qwords at `rva`, if file data holds them all.
    pub fn words(&self, rva: u64, n: usize) -> Option<Vec<u64>> {
        Some(self.img.bytes(rva, 8 * n as u64)?.chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect())
    }

    /// Every place (overlapping too) these bytes occur in the code.
    pub fn find_code(&self, bytes: &[u8]) -> Vec<u64> { crate::image::find_all(self.img.text_bytes(), self.img.text().0, bytes) }

    /// Every match of the byte regex `pattern` (`bre`'s syntax) in the code, as (start, end):
    /// `re.finditer(pattern, text, re.S)`.
    pub fn match_code(&self, pattern: &str) -> Vec<(u64, u64)> {
        let t0 = self.img.text().0;
        bre(pattern).find_iter(self.img.text_bytes()).map(|m| (t0 + m.start() as u64, t0 + m.end() as u64)).collect()
    }

    /// (start, end) of the functions calling `target` (sites outside any function are skipped).
    pub fn caller_ranges_in(&self, target: u64) -> BTreeSet<(u64, u64)> { self.call_sites(target).into_iter().filter_map(|c| self.lx_fn(c)).collect() }

    /// The functions whose size is in `size`, in order.
    pub fn functions_sized(&self, size: std::ops::RangeInclusive<u64>) -> R<Vec<(u64, u64)>> {
        let (b, e) = self.img.funcs()?;
        let mut v: Vec<(u64, u64)> = b.iter().zip(e).map(|(&b, &e)| (b as u64, e as u64)).filter(|r| size.contains(&(r.1 - r.0))).collect();
        v.dedup();
        Ok(v)
    }

    /// The 16 bytes at `rva` in hex: the map's "head" (`bytes(img.data[rva:rva + 16]).hex()`).
    pub fn head(&self, rva: u64) -> String {
        self.img.read(rva, 16).iter().map(|b| format!("{b:02x}")).collect()
    }
}

pub const DESKTOP_SRC: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/";
/// phxpatch's `_DESKTOP` (same text as DESKTOP_SRC).
pub const DESKTOP: &str = DESKTOP_SRC;
/// phxpatch's `_LX_GPUI`.
pub const LX_GPUI: &str = "external/+desktop_crates+ld_desktop_src/misc/incubator/libdiscord/desktop/vendor/gpui/src/";
/// phxpatch's SRC_RENAMES.
pub const SRC_RENAMES: &[(&str, &str)] = &[("/vendor/gpui-pre/src", "/vendor/gpui/src")];

/// `src_path_variants(path)`: the path and the same file under each renamed folder.
pub fn src_path_variants(path: &str) -> Vec<String> {
    let mut out = vec![path.to_string()];
    for (old, new) in SRC_RENAMES {
        for (a, b) in [(old, new), (new, old)] {
            if path.contains(a) {
                let v = path.replace(a, b);
                if !out.contains(&v) { out.push(v); }
            }
        }
    }
    out
}

/// `_one(hits, what)`: the single distinct hit.
pub fn one<T: Ord + Clone>(hits: impl IntoIterator<Item = T>, what: &str) -> R<T> {
    let set: BTreeSet<T> = hits.into_iter().collect();
    if set.len() != 1 { miss!("{what}: expected 1, found {}", set.len()); }
    Ok(set.into_iter().next().unwrap())
}

/// `rip_target(insn)`: the address a `[rip +/- disp]` operand refers to.
pub fn rip_target(x: &Ins) -> Option<u64> {
    let (sign, sep) = if x.op_str.contains("rip + ") { (1i64, "rip + ") } else if x.op_str.contains("rip - ") { (-1, "rip - ") } else { return None };
    let tail = x.op_str.split(sep).nth(1)?;
    let disp = parse_int(tail.split(']').next()?)?;
    Some((x.address as i64 + x.size as i64 + sign * disp) as u64)
}

/// Python's `int(s, 16)` for capstone's numbers ("0x1f", "-0x10", "1f").
pub fn parse_int(s: &str) -> Option<i64> {
    let s = s.trim();
    let (neg, s) = s.strip_prefix('-').map_or((false, s), |r| (true, r));
    let s = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
    let v = i64::from_str_radix(s, 16).ok().or_else(|| u64::from_str_radix(s, 16).ok().map(|u| u as i64))?;
    Some(if neg { -v } else { v })
}

/// `n.to_bytes(4, "little")`, for a size or offset put into a byte pattern. Python raises
/// OverflowError for one outside 0..2^32; a miss here, never a wrapped value.
pub fn le32(n: i64, what: &str) -> R<[u8; 4]> {
    match u32::try_from(n) {
        Ok(v) => Ok(v.to_le_bytes()),
        Err(_) => miss!("{what}: {} does not fit in 4 bytes", if n < 0 { format!("-{:#x}", n.unsigned_abs()) } else { format!("{n:#x}") }),
    }
}

/// Python's `hex(n)` for a non-negative number ("0x1f").
pub fn hex(n: u64) -> String { format!("{n:#x}") }

/// `key`'s value in `m`, `make` computing it the first time. `make` runs without the lock: a
/// pattern that does not compile panics there, and a panic under the lock would poison it for
/// every later finder. (Two threads may then compile one pattern at once; the first stored wins.)
/// A lock poisoned anyway is used as is: the map only ever holds finished values.
fn cache<T: Clone>(m: &'static OnceLock<Mutex<HashMap<String, T>>>, key: &str, make: impl FnOnce() -> T) -> T {
    let m = m.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = m.lock().unwrap_or_else(|e| e.into_inner()).get(key) { return v.clone(); }
    let v = make();
    m.lock().unwrap_or_else(|e| e.into_inner()).entry(key.to_string()).or_insert(v).clone()
}

/// Every lx_scan of this process: (pattern, regex seconds, total seconds, matches), for --profile.
pub static SCAN_STATS: Mutex<Vec<(String, f64, f64, usize)>> = Mutex::new(Vec::new());

/// `f` over `items` on `pool`'s threads (a scan's: `s.img.pool()`), the results in item order:
/// exactly `items.iter().map(f)`, for loops whose items each cost a disassembly. `f` must not
/// depend on the order items run in (a loop's tally or `?` stays in the caller, over the results
/// in order).
pub fn par_map<T: Sync, U: Send>(pool: &crate::image::Pool, items: &[T], f: impl Fn(&T) -> U + Sync) -> Vec<U> {
    par_map_by(pool, items, 16, f)
}

/// `par_map` with at least `min` items per thread, for fewer items that each cost more.
pub fn par_map_by<T: Sync, U: Send>(pool: &crate::image::Pool, items: &[T], min: usize, f: impl Fn(&T) -> U + Sync) -> Vec<U> {
    crate::image::sweep_by(pool, items.len(), min, |r| items[r].iter().map(&f).collect())
}

/// A compiled byte regex, Rust syntax, in `(?s-u)` mode (phxpatch: `re.finditer(rb"...", d, re.S)`):
/// `.` matches any byte, `\xHH` is that byte. Translate Python's `rb"\x48\x8b(..)"` as
/// `r"\x48\x8b(..)"`; `re.escape(b)` as `esc(b)`.
pub fn bre(pattern: &str) -> regex::bytes::Regex {
    static M: OnceLock<Mutex<HashMap<String, regex::bytes::Regex>>> = OnceLock::new();
    cache(&M, pattern, || regex::bytes::Regex::new(&format!("(?s-u){pattern}")).unwrap_or_else(|e| panic!("bad byte regex {pattern:?}: {e}")))
}

/// `re.escape(raw)` for a byte regex: every byte as `\xHH`.
pub fn esc(raw: &[u8]) -> String { raw.iter().map(|b| format!("\\x{b:02x}")).collect() }

/// A compiled text regex (for `x.op_str`), cached.
pub fn tre(pattern: &str) -> Regex {
    static M: OnceLock<Mutex<HashMap<String, Regex>>> = OnceLock::new();
    cache(&M, pattern, || Regex::new(pattern).unwrap_or_else(|e| panic!("bad regex {pattern:?}: {e}")))
}

/// Python `re.match(pattern, s)`: anchored at the start only (add `$` for the end, as Python does).
pub fn rmatch<'t>(pattern: &str, s: &'t str) -> Option<regex::Captures<'t>> {
    tre(&format!("^(?:{pattern})")).captures(s)
}

/// Python `re.search(pattern, s)`.
pub fn rsearch<'t>(pattern: &str, s: &'t str) -> Option<regex::Captures<'t>> {
    tre(pattern).captures(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::Pool;

    /// par_map on real threads, at the item counts where a split once ran past the end (305 over
    /// 19 threads, 1025 over 64) and around them; image::tests checks every split.
    /// A pattern that does not compile panics (a bug in a finder, which its guard reports), and
    /// every later lookup in the same cache still works.
    #[test]
    fn a_bad_pattern_does_not_poison_the_regex_caches() {
        assert!(std::panic::catch_unwind(|| tre("(unclosed")).is_err());
        assert!(std::panic::catch_unwind(|| bre("(unclosed")).is_err());
        assert!(tre("^a+$").is_match("aaa"));
        assert!(bre(r"\x01\x02").is_match(b"\x00\x01\x02"));
    }

    /// The cache after a panic in `make`, and after one while its lock was held: its values stay.
    #[test]
    fn the_cache_survives_a_panic() {
        static M: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
        assert!(std::panic::catch_unwind(|| cache(&M, "a", || panic!("compile failed"))).is_err());
        assert_eq!(cache(&M, "a", || 1), 1);
        assert!(std::panic::catch_unwind(|| { let _held = M.get().unwrap().lock(); panic!("held") }).is_err());
        assert!(M.get().unwrap().is_poisoned());
        assert_eq!(cache(&M, "a", || 2), 1, "the cached value stays");
        assert_eq!(cache(&M, "b", || 3), 3);
    }

    /// Sizes and offsets put into byte patterns: 4 bytes, little-endian, or a miss.
    #[test]
    fn le32_refuses_what_does_not_fit() {
        assert_eq!(le32(0x1234, "x"), Ok([0x34, 0x12, 0, 0]));
        assert_eq!(le32(u32::MAX as i64, "x"), Ok([0xff; 4]));
        assert_eq!(le32(1 << 32, "size"), Err(Miss::Error("size: 0x100000000 does not fit in 4 bytes".into())));
        assert_eq!(le32(-8, "size - 8"), Err(Miss::Error("size - 8: -0x8 does not fit in 4 bytes".into())));
    }

    #[test]
    fn par_map_is_the_sequential_map() {
        let f = |x: &u64| x * x + 1;
        for n in [0, 1, 15, 16, 17, 304, 305, 306, 385, 513, 1025, 4999] {
            let items: Vec<u64> = (0..n).collect();
            let want: Vec<u64> = items.iter().map(f).collect();
            for k in [1, 2, 3, 19, 24, 32, 64] {
                assert_eq!(par_map(&Pool::new(k), &items, f), want, "n={n} k={k}");
            }
        }
    }
}
