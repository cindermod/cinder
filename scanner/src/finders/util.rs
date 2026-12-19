//! The scan context and the helpers phxpatch.py's Linux finders share, ported one to one. Each
//! function names the Python it ports; keep them in step, since the Python scan is the oracle.
use crate::dis::{Dis, Ins};
use crate::image::Elf;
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
}

impl Miss {
    pub fn msg(&self) -> &str {
        match self { Miss::Error(m) | Miss::Absent(m) => m }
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
pub use miss;

/// Ordered (name, value) pairs: a Python dict of fields, in insertion order.
pub type Fields = Vec<(String, i64)>;

type MemoCell = Arc<OnceLock<Arc<dyn Any + Send + Sync>>>;

/// What every finder gets: the image and a memo for values phxpatch caches on the image
/// (`img.__dict__`), so one group search serves every symbol it names. Shared by the scan's
/// threads: each memo key is computed once, and a thread that needs a key another one is
/// computing waits for it.
pub struct Scan<'a> {
    pub img: &'a Elf,
    memo: Mutex<HashMap<String, MemoCell>>,
}

thread_local! {
    /// A capstone handle per thread (one is not safe to share).
    static DIS: Dis = Dis::new();
}

impl<'a> Scan<'a> {
    pub fn new(img: &'a Elf) -> Scan<'a> {
        Scan { img, memo: Mutex::new(HashMap::new()) }
    }

    /// The value (or the miss) `f` computes, once per scan and key. Like phxpatch's group finders
    /// (`_linux_modal` and the others), a miss is remembered too: the inputs do not change. A
    /// panic in `f` leaves the key unset (the finder that panicked reports it; the next asks again).
    pub fn memo<T: Send + Sync + 'static>(&self, key: &str, f: impl FnOnce() -> R<T>) -> R<Arc<T>> {
        let cell = self.memo.lock().unwrap_or_else(|e| e.into_inner()).entry(key.to_string()).or_default().clone();
        let v = cell.get_or_init(|| Arc::new(f().map(Arc::new)) as Arc<dyn Any + Send + Sync>);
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
            let mut v = self.rel32_sweep(opcode);
            v.sort_by_key(|p| p.0);
            Ok(v.into_iter().unzip())
        }).unwrap()
    }

    /// `_rel32_sites(img, opcode, target)`: sites of `opcode rel32` to target, plus (ELF) the GOT
    /// calls (0xE8 -> ff 15) or jumps (0xE9 -> ff 25) to it; sorted.
    pub fn rel32_sites(&self, opcode: u8, target: u64) -> Vec<u64> {
        let idx = self.rel32_index(opcode);
        let (t, s) = (&idx.0, &idx.1);
        let lo = t.partition_point(|&x| x < target as i64);
        let hi = t.partition_point(|&x| x <= target as i64);
        let mut out: Vec<u64> = s[lo..hi].iter().map(|&x| x as u64).collect();
        let g = self.img.got_calls();
        let want = if opcode == 0xE8 { 0x15 } else { 0x25 };
        for i in 0..g.sites.len() {
            if g.targets[i] as u64 == target && g.ops[i] == want { out.push(g.sites[i] as u64); }
        }
        out.sort();
        out
    }

    /// Every `opcode rel32` in .text as (target, site), in site order.
    fn rel32_sweep(&self, opcode: u8) -> Vec<(i64, u32)> {
        let b = self.img.text_bytes();
        let t0 = self.img.text.0 as i64;
        crate::image::sweep(b.len().saturating_sub(5), |r| {
            let mut v = Vec::new();
            for i in r {
                if b[i] == opcode {
                    let site = t0 + i as i64;
                    let rel = i32::from_le_bytes(b[i + 1..i + 5].try_into().unwrap()) as i64;
                    v.push((site + 5 + rel, site as u32));
                }
            }
            v
        })
    }

    /// `_call_sites(img, target)`.
    pub fn call_sites(&self, target: u64) -> Vec<u64> { self.rel32_sites(0xE8, target) }

    /// `_lx_call_index`: every `call rel32` and `call [rip + GOT]` as (targets, sites), sorted by
    /// target (stable; rel32 calls first, then GOT calls, in site order).
    pub fn lx_call_index(&self) -> Arc<(Vec<i64>, Vec<u32>)> {
        self.memo("_lx_calls", || {
            let mut v = self.rel32_sweep(0xE8);
            let g = self.img.got_calls();
            for i in 0..g.sites.len() {
                if g.ops[i] == 0x15 { v.push((g.targets[i] as i64, g.sites[i])); }
            }
            v.sort_by_key(|p| p.0);
            Ok(v.into_iter().unzip())
        }).unwrap()
    }

    /// `_lx_callers(img, target)`: call sites (rel32 and GOT) of target, in index order.
    pub fn lx_callers(&self, target: u64) -> Vec<u64> {
        let idx = self.lx_call_index();
        let lo = idx.0.partition_point(|&x| x < target as i64);
        let hi = idx.0.partition_point(|&x| x <= target as i64);
        idx.1[lo..hi].iter().map(|&x| x as u64).collect()
    }

    /// `_lx_ncallers(img, target)`.
    pub fn lx_ncallers(&self, target: u64) -> usize {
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
        let t0 = self.img.text.0;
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

    /// The sections phxpatch's `_qwords(img)` reads as qwords, in its order: ".rdata" (.rodata up
    /// to the end of .data.rel.ro and .got) and ".data", each as (rva, size rounded down to 8).
    pub fn qword_sections(&self) -> Vec<(u64, u64)> {
        [self.img.rdata, self.img.sections.get(".data").copied().unwrap_or((0, 0))]
            .into_iter().filter(|s| s.1 >= 8).map(|(a, n)| (a, n / 8 * 8)).collect()
    }

    /// RVAs of the qwords equal to `value` in `_qwords(img)`, in its order: what Python gets from
    /// `for sec_rva, q in _qwords(img): for i in np.nonzero(q == value)[0]: sec_rva + i * 8`.
    /// Searched in the mapped file, with no copy of the sections.
    pub fn qword_hits(&self, value: u64) -> Vec<u64> {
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
                for at in self.qword_hits(srva) {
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

/// Python's `hex(n)` for a non-negative number ("0x1f").
pub fn hex(n: u64) -> String { format!("{n:#x}") }

fn cache<T: Clone>(m: &'static OnceLock<Mutex<HashMap<String, T>>>, key: &str, make: impl FnOnce() -> T) -> T {
    let mut g = m.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap();
    g.entry(key.to_string()).or_insert_with(make).clone()
}

/// A compiled byte regex, Rust syntax, in `(?s-u)` mode (phxpatch: `re.finditer(rb"...", d, re.S)`):
/// `.` matches any byte, `\xHH` is that byte. Translate Python's `rb"\x48\x8b(..)"` as
/// `r"\x48\x8b(..)"`; `re.escape(b)` as `esc(b)`.
/// Every lx_scan of this process: (pattern, regex seconds, total seconds, matches), for --profile.
pub static SCAN_STATS: Mutex<Vec<(String, f64, f64, usize)>> = Mutex::new(Vec::new());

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
