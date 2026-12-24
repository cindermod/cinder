//! A Linux Phoenix ELF, as patcher/phxpatch.py's ElfImage sees it: addressed by RVA (load base 0),
//! with R_X86_64_RELATIVE relocations applied, functions from .eh_frame_hdr, and the indexes the
//! finders query (rip-relative references, GOT calls). An Intel Mac Phoenix, an x86-64 Mach-O, is
//! read into the same `Elf` (macho.rs).
//!
//! Memory: the file is mapped copy-on-write instead of read into a buffer. Only the pages the
//! relocations write become private memory; everything else stays file-backed, shared with the page
//! cache and dropped by the kernel under pressure. Indexes hold u32 RVAs (Phoenix is < 4 GiB):
//! open() refuses an image that reaches past 4 GiB, so every RVA in it fits.
use memmap2::{MmapMut, MmapOptions};
use std::collections::HashMap;
use std::fs::File;
use std::sync::atomic::{AtomicIsize, AtomicUsize, Ordering};
use std::sync::OnceLock;

#[path = "macho.rs"]
mod macho;

/// The threads one scan may use, as one budget: every sweep, parallel sort and par_map takes its
/// threads from the Pool it is given (an image's is `Elf::pool`), never from a global. A thread
/// that works counts as one of `threads`; one that splits its work borrows the spare ones it
/// finds, so work started inside other parallel work (a par_map in a finder chain, an index
/// sweep in a par_map) never multiplies threads.
///
/// A thread that waits (for its workers, or for an index another thread is building: `once`)
/// lends its place meanwhile, so the thread building the index can split it. When the wait ends
/// it takes the place back at once, even if a lease holds it: `spare` is then below 0 until that
/// lease ends, and no lease is granted meanwhile. Since spare = threads - 1 + lent - leased, and
/// at most `threads` places are lent at a time, at most 2 * threads - 1 threads run on leases:
/// with the one that started the work, at most 2 * threads are alive (the waiting ones among
/// them), and at most `threads` work outside those short overlaps.
pub struct Pool { threads: usize, spare: AtomicIsize, lent: AtomicUsize }

/// Spare threads borrowed from a Pool, given back when it drops.
pub struct Lease<'p> { pool: &'p Pool, n: usize }

impl Drop for Lease<'_> {
    fn drop(&mut self) { if self.n > 0 { self.pool.spare.fetch_add(self.n as isize, Ordering::AcqRel); } }
}

/// A waiting thread's place, lent to the pool until this drops or `take_back` (if it was lent:
/// `threads` places are lent at most).
pub struct Lent<'p> { pool: &'p Pool, on: bool }

impl Lent<'_> {
    /// The place back: the thread has work after all.
    pub fn take_back(&mut self) {
        if std::mem::take(&mut self.on) {
            self.pool.spare.fetch_sub(1, Ordering::AcqRel);
            self.pool.lent.fetch_sub(1, Ordering::AcqRel);
        }
    }
}

impl Drop for Lent<'_> { fn drop(&mut self) { self.take_back(); } }

impl Pool {
    /// A budget of `threads` threads (at least 1), the calling thread counted as one.
    pub fn new(threads: usize) -> Pool {
        let t = threads.max(1);
        Pool { threads: t, spare: AtomicIsize::new(t as isize - 1), lent: AtomicUsize::new(0) }
    }
    pub fn threads(&self) -> usize { self.threads }

    /// Up to `want` threads besides the caller's own, of those no one holds now (perhaps none).
    pub fn lease(&self, want: usize) -> Lease<'_> {
        let mut cur = self.spare.load(Ordering::Acquire);
        loop {
            let n = (cur.max(0) as usize).min(want);
            if n == 0 { return Lease { pool: self, n: 0 }; }
            match self.spare.compare_exchange_weak(cur, cur - n as isize, Ordering::AcqRel, Ordering::Acquire) {
                Ok(_) => return Lease { pool: self, n },
                Err(c) => cur = c,
            }
        }
    }

    /// The calling thread is about to wait (for threads it started, or for another thread): its
    /// place is spare until the Lent drops.
    pub fn lend(&self) -> Lent<'_> {
        if self.lent.fetch_add(1, Ordering::AcqRel) < self.threads {
            self.spare.fetch_add(1, Ordering::AcqRel);
            Lent { pool: self, on: true }
        } else {
            self.lent.fetch_sub(1, Ordering::AcqRel);
            Lent { pool: self, on: false }
        }
    }

    /// `cell`'s value, `init` computing it if no thread has: a thread that waits for another to
    /// compute it lends its place meanwhile, so that thread can split the work.
    pub fn once<'c, T>(&self, cell: &'c OnceLock<T>, init: impl FnOnce() -> T) -> &'c T {
        if let Some(v) = cell.get() { return v; }
        let mut lent = self.lend();
        cell.get_or_init(|| { lent.take_back(); init() })
    }
}

impl Lease<'_> {
    /// How many threads this lease holds.
    pub fn len(&self) -> usize { self.n }
    pub fn is_empty(&self) -> bool { self.n == 0 }
}

/// Each job's result, in order: the first on the calling thread, the others on threads of their own.
fn run_all<U: Send, J: FnOnce() -> U + Send>(jobs: Vec<J>) -> Vec<U> {
    let mut jobs = jobs.into_iter();
    let Some(first) = jobs.next() else { return Vec::new() };
    std::thread::scope(|sc| {
        let hs: Vec<_> = jobs.map(|j| sc.spawn(j)).collect();
        let mut out = vec![first()];
        out.extend(hs.into_iter().map(|h| h.join().unwrap_or_else(|p| std::panic::resume_unwind(p))));
        out
    })
}

/// Runs `f` over 0..n split into one contiguous range per thread and joins the results in range
/// order, so the output is exactly what `f(0..n)` gives on one thread.
pub fn sweep<T: Send>(pool: &Pool, n: usize, f: impl Fn(std::ops::Range<usize>) -> Vec<T> + Sync) -> Vec<T> {
    sweep_by(pool, n, 1 << 20, f)
}

/// `sweep`, with at least `min` items per piece (fewer items, fewer pieces). The range is cut into
/// up to 4 pieces per thread, taken one at a time: the calling thread works through them, and
/// before each it asks the pool for a spare thread, which then takes pieces too. So a thread that
/// comes free mid-sweep (its chain ended, or it waits for this sweep's index: `Pool::once`) joins
/// in, where a sweep that only asked when it started would run on alone.
pub fn sweep_by<T: Send>(pool: &Pool, n: usize, min: usize, f: impl Fn(std::ops::Range<usize>) -> Vec<T> + Sync) -> Vec<T> {
    let ps = pieces(n, min, 4 * pool.threads());
    if ps.len() == 1 || pool.threads() == 1 { return f(0..n); }
    let slots: Vec<std::sync::Mutex<Option<Vec<T>>>> = ps.iter().map(|_| std::sync::Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    let take = || {
        let i = next.fetch_add(1, Ordering::Relaxed);
        if i >= ps.len() { return false; }
        let v = f(ps[i].clone());
        *slots[i].lock().unwrap_or_else(|e| e.into_inner()) = Some(v);
        true
    };
    std::thread::scope(|sc| {
        let mut helpers = Vec::new();
        loop {
            // a helper only while two pieces or more are left (one is the caller's next)
            if ps.len().saturating_sub(next.load(Ordering::Relaxed)) >= 2 {
                let lease = pool.lease(1);
                if !lease.is_empty() {
                    let take = &take;
                    helpers.push(sc.spawn(move || { let _lease = lease; while take() {} }));
                }
            }
            if !take() { break; }
        }
        for h in helpers { h.join().unwrap_or_else(|p| std::panic::resume_unwind(p)); }
    });
    let parts: Vec<Vec<T>> = slots.into_iter().map(|s| s.into_inner().unwrap_or_else(|e| e.into_inner()).expect("every piece ran")).collect();
    let mut out = Vec::with_capacity(parts.iter().map(Vec::len).sum());
    for p in parts { out.extend(p); }
    out
}

/// How 0..n is split over `threads`: contiguous ranges in order, together exactly 0..n, at most
/// `threads` (and 64) of them, each at least `min` long when there are two or more. Every split
/// of work over threads (sweep_by, par_map, the parallel sorts) takes its ranges from here.
/// (Ranges of a fixed `ceil(n / k)` step went past n for the last ones when k(k-1) > n:
/// n = 305 over 19 threads gave 306..305.)
pub fn pieces(n: usize, min: usize, threads: usize) -> Vec<std::ops::Range<usize>> {
    let k = piece_count(n, min, threads);
    (0..k).map(|j| j * n / k..(j + 1) * n / k).collect()
}

fn piece_count(n: usize, min: usize, threads: usize) -> usize { threads.clamp(1, 64).min((n / min.max(1)).max(1)) }

/// `v` cut at the ends of `ps` (pieces of 0..v.len()), one slice per piece.
fn split_at_pieces<'v, T>(mut v: &'v mut [T], ps: &[std::ops::Range<usize>]) -> Vec<&'v mut [T]> {
    let mut out = Vec::with_capacity(ps.len());
    for r in ps {
        let (a, b) = std::mem::take(&mut v).split_at_mut(r.len());
        out.push(a);
        v = b;
    }
    out
}

#[derive(Debug)]
pub struct Error(pub String);
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;
macro_rules! bail { ($($t:tt)*) => { return Err(Error(format!($($t)*))) } }
#[allow(unused_imports)]
pub(crate) use bail;

#[derive(Clone, Copy, Debug)]
struct Load { vaddr: u64, off: u64, filesz: u64, mem: u64 }

/// A section's (RVA, size).
pub type Span = (u64, u64);

pub struct Elf {
    /// What the map's "version" calls the build's system: "linux", or "osx-x64" for a Mach-O.
    pub system: &'static str,
    map: MmapMut,
    loads: Vec<Load>,
    pub size_of_image: u64,
    pub sections: HashMap<String, Span>,
    pub text: Span,
    /// .rodata: where strings() searches (phxpatch: str_sec).
    pub rodata: Span,
    /// .rodata up to the end of .data.rel.ro / .got (phxpatch: secs[".rdata"]).
    pub rdata: Span,
    pub got: Span,
    funcs: OnceLock<(Vec<u32>, Vec<u32>)>,
    rip: OnceLock<(Vec<i64>, Vec<u32>)>,
    got_calls: OnceLock<GotCalls>,
    got_index: OnceLock<GotIndex>,
    /// `strings` results by text: several finders look up the same string.
    strings: std::sync::Mutex<HashMap<String, Vec<u64>>>,
    pool: Pool,
}

/// Every `call/jmp qword ptr [rip + slot]` (ff 15 / ff 25) whose .got slot holds a function of
/// this image, in site order. `slots` holds each one's slot as its offset in .got, times 2, plus
/// 1 for a jmp; `Elf::got_call` gives its target and op.
pub struct GotCalls { pub sites: Vec<u32>, slots: Vec<u32> }

impl GotCalls {
    /// For an image that calls nothing through a GOT (macho.rs).
    pub(crate) fn none() -> Self { GotCalls { sites: Vec::new(), slots: Vec::new() } }
}

impl GotCalls {
    pub fn len(&self) -> usize { self.sites.len() }
    pub fn is_empty(&self) -> bool { self.sites.is_empty() }
}

/// GotCalls' sites by (op, target), each in site order: `sites` holds them grouped, the group of
/// `keys[k]` (op << 32 | target, rising) at `starts[k]..starts[k + 1]`.
pub struct GotIndex { keys: Vec<u64>, starts: Vec<u32>, sites: Vec<u32> }

impl GotIndex {
    /// The sites of `ff <op>` (0x15 call, 0x25 jmp) whose slot holds `target`, in site order.
    pub fn sites(&self, op: u8, target: u64) -> &[u32] {
        let key = (op as u64) << 32 | target;
        if target >> 32 != 0 { return &[]; }
        match self.keys.binary_search(&key) {
            Ok(k) => &self.sites[self.starts[k] as usize..self.starts[k + 1] as usize],
            Err(_) => &[],
        }
    }
}

fn u16le(b: &[u8], at: usize) -> u16 { u16::from_le_bytes(b[at..at + 2].try_into().unwrap()) }
fn u32le(b: &[u8], at: usize) -> u32 { u32::from_le_bytes(b[at..at + 4].try_into().unwrap()) }
fn u64le(b: &[u8], at: usize) -> u64 { u64::from_le_bytes(b[at..at + 8].try_into().unwrap()) }
fn i32le(b: &[u8], at: usize) -> i32 { i32::from_le_bytes(b[at..at + 4].try_into().unwrap()) }

/// How far an image may reach: RVAs below it fit in a u32.
const MAX_IMAGE: u64 = 1 << 32;

/// The largest .got the image may have, plus one: a slot's offset in it and the op fit in a u32
/// (`GotCalls::slots`).
const MAX_GOT: u64 = 1 << 31;

/// The largest .got whose slots got_index counts in a table with a place for each (two per byte:
/// 8 bytes of table per .got byte); a larger one is counted by the slots used. Phoenix's .got is
/// about 3.3 MB.
const DENSE_GOT: u64 = 1 << 23;

/// `len` bytes at file offset `off`, or an error naming `what` when they run past the end of the
/// file (or `off + len` overflows).
fn file_range<'b>(raw: &'b [u8], off: u64, len: u64, what: &dyn Fn() -> String) -> Result<&'b [u8]> {
    match off.checked_add(len) {
        Some(end) if end <= raw.len() as u64 => Ok(&raw[off as usize..end as usize]),
        _ => bail!("{} at offset {off:#x} (+{len:#x} bytes) runs past the end of the file ({:#x} bytes)", what(), raw.len()),
    }
}

/// The ELF header, program headers and section headers, each checked against the file: the
/// PT_LOAD segments (file data inside the file, no more file data than memory, no two at the same
/// addresses), the image's end (the highest PT_LOAD end), and each section by name as (address,
/// file offset, size).
fn headers(raw: &[u8]) -> Result<(Vec<Load>, u64, HashMap<String, (u64, u64, u64)>)> {
    if raw.len() < 64 || &raw[..4] != b"\x7fELF" || raw[4] != 2 || u16le(raw, 18) != 0x3E {
        bail!("not an x86-64 ELF64");
    }
    let (phoff, shoff) = (u64le(raw, 0x20), u64le(raw, 0x28));
    let (phentsize, phnum) = (u16le(raw, 0x36) as usize, u16le(raw, 0x38) as usize);
    let (shentsize, shnum, shstrndx) = (u16le(raw, 0x3A) as usize, u16le(raw, 0x3C) as usize, u16le(raw, 0x3E) as usize);
    if phnum > 0 && phentsize < 56 { bail!("program header size {phentsize}, expected at least 56"); }
    if shnum > 0 && shentsize < 64 { bail!("section header size {shentsize}, expected at least 64"); }
    let ph = file_range(raw, phoff, (phnum * phentsize) as u64, &|| format!("{phnum} program headers"))?;
    let (mut loads, mut top) = (Vec::new(), 0u64);
    for i in 0..phnum {
        let p = &ph[i * phentsize..];
        if u32le(p, 0) != 1 { continue; }
        let (off, vaddr, filesz, memsz) = (u64le(p, 8), u64le(p, 16), u64le(p, 32), u64le(p, 40));
        file_range(raw, off, filesz, &|| format!("PT_LOAD #{i}"))?;
        if filesz > memsz { bail!("PT_LOAD #{i}: file size {filesz:#x} above its memory size {memsz:#x}"); }
        let Some(end) = vaddr.checked_add(memsz) else {
            bail!("PT_LOAD #{i} at {vaddr:#x} + {memsz:#x} bytes runs past the end of the address space");
        };
        loads.push(Load { vaddr, off, filesz, mem: memsz });
        top = top.max(end);
        // one segment per address: reads find the first that holds an address
        for (j, l) in loads[..loads.len() - 1].iter().enumerate() {
            let l_end = l.vaddr + l.mem;
            if vaddr < l_end && l.vaddr < end {
                bail!("PT_LOAD segments overlap: {:#x}..{l_end:#x} and {vaddr:#x}..{end:#x} (headers #{j} and #{i})", l.vaddr);
            }
        }
    }
    // Every address in the image then fits in the indexes' u32 (.text and .rodata lie in a
    // PT_LOAD, so their sites and targets do too).
    if top > MAX_IMAGE { bail!("the image ends at {top:#x}, past 4 GiB: cinder-scan keeps addresses in 32 bits"); }
    let sh = file_range(raw, shoff, (shnum * shentsize) as u64, &|| format!("{shnum} section headers"))?;
    if shstrndx >= shnum { bail!("section name table index {shstrndx}, but {shnum} sections"); }
    // (name, addr, offset, size)
    let hdr = |i: usize| -> (u32, u64, u64, u64) {
        let h = &sh[i * shentsize..];
        (u32le(h, 0), u64le(h, 16), u64le(h, 24), u64le(h, 32))
    };
    let names_off = hdr(shstrndx).2;
    let mut by_name: HashMap<String, (u64, u64, u64)> = HashMap::new(); // name -> (addr, offset, size)
    for i in 0..shnum {
        let (name, addr, off, size) = hdr(i);
        // read up to the NUL (phxpatch reads past the name table's own size too)
        let tail = file_range(raw, names_off.saturating_add(name as u64), 0, &|| format!("section #{i}'s name"))
            .map(|_| &raw[(names_off + name as u64) as usize..])?;
        let e = memchr::memchr(0, tail).unwrap_or(0);
        by_name.insert(String::from_utf8_lossy(&tail[..e]).into_owned(), (addr, off, size));
    }
    Ok((loads, top, by_name))
}

impl Elf {
    /// The image at `path`; its indexes, and the scan of it, use `threads` threads. A file that is
    /// not a well-formed x86-64 ELF64 (or Mach-O: macho.rs) is an error here, never a panic later:
    /// every header, table and section the scan reads is checked against the file, and every PT_LOAD
    /// against the others.
    pub fn open(path: &str, threads: usize) -> Result<Elf> {
        let f = File::open(path).map_err(|e| Error(format!("{path}: {e}")))?;
        // SAFETY: a private (copy-on-write) mapping; Phoenix is not rewritten while it is scanned
        // (the launcher scans before it starts Discord, and updates replace the file).
        let mut map = unsafe { MmapOptions::new().map_copy(&f) }.map_err(|e| Error(format!("{path}: {e}")))?;
        if macho::is_macho(&map) { return macho::open(map, threads).map_err(|e| Error(format!("{path}: {}", e.0))); }
        let (loads, top, by_name) = headers(&map).map_err(|e| Error(format!("{path}: {}", e.0)))?;
        let sections: HashMap<String, Span> = by_name.iter().filter(|(_, v)| v.0 != 0).map(|(k, v)| (k.clone(), (v.0, v.2))).collect();
        for (n, &(a, size)) in &sections {
            if a.checked_add(size).is_none() { bail!("{path}: section {n} at {a:#x} + {size:#x} bytes runs past the end of the address space"); }
        }
        // R_X86_64_RELATIVE: write addend at r_offset (base 0). Same order as phxpatch (later wins).
        if let Some(&(_, off, size)) = by_name.get(".rela.dyn") {
            let rela = file_range(&map, off, size / 24 * 24, &|| ".rela.dyn".into()).map_err(|e| Error(format!("{path}: {}", e.0)))?;
            let rel: Vec<(u64, u64)> = rela.chunks_exact(24)
                .filter(|r| u64le(r, 8) & 0xFFFF_FFFF == 8)
                .map(|r| (u64le(r, 0), u64le(r, 16)))
                .collect();
            for (va, val) in rel {
                if let Some(o) = va_to_off(&loads, va, 8) {
                    map[o..o + 8].copy_from_slice(&val.to_le_bytes());
                }
            }
        }
        let get = |n: &str| sections.get(n).copied().ok_or_else(|| Error(format!("no {n} section")));
        let text = get(".text")?;
        let rodata = get(".rodata")?;
        // text_bytes() and rodata_bytes() rely on this.
        for (n, (a, size)) in [(".text", text), (".rodata", rodata)] {
            if va_to_off(&loads, a, size).is_none() {
                bail!("{path}: {n} ({a:#x}, {size:#x} bytes) is not in one PT_LOAD segment's file data");
            }
        }
        // no overflow: every section's end was checked above
        let ro_end = [".rodata", ".data.rel.ro", ".got"].iter().filter_map(|n| sections.get(*n)).map(|(a, n)| a + n).max().unwrap();
        let got = sections.get(".got").copied().unwrap_or((0, 0));
        // got_calls keeps a slot as its offset in .got and the op, in 32 bits: the .got lies in the
        // image (so its addresses fit too), and is under 2 GiB.
        if got.0 + got.1 > top {
            bail!("{path}: .got ({:#x}, {:#x} bytes) runs past the end of the image ({top:#x})", got.0, got.1);
        }
        if got.1 >= MAX_GOT { bail!("{path}: .got of {:#x} bytes, 2 GiB or more: cinder-scan keeps GOT slot offsets in 31 bits", got.1); }
        Ok(Elf {
            system: "linux",
            map, loads, size_of_image: top, sections, text, rodata, rdata: (rodata.0, ro_end - rodata.0), got,
            funcs: OnceLock::new(), rip: OnceLock::new(), got_calls: OnceLock::new(), got_index: OnceLock::new(), strings: Default::default(), pool: Pool::new(threads),
        })
    }

    /// The threads this image's indexes and scan use.
    pub fn pool(&self) -> &Pool { &self.pool }

    /// `len` bytes at `rva` if they lie in one segment's file data (phxpatch reads zeros past it).
    pub fn bytes(&self, rva: u64, len: u64) -> Option<&[u8]> {
        va_to_off(&self.loads, rva, len).map(|o| &self.map[o..o + len as usize])
    }

    /// A byte as phxpatch's `data[rva]`: zero in the image's bss, None outside it.
    pub fn byte(&self, rva: u64) -> Option<u8> {
        if rva >= self.size_of_image { return None; }
        Some(self.bytes(rva, 1).map_or(0, |b| b[0]))
    }

    /// The parts of rva..rva+len that file data backs, as (rva, bytes), in address order.
    pub fn file_pieces(&self, rva: u64, len: u64) -> Vec<(u64, &[u8])> {
        let end = rva.saturating_add(len);
        let mut v: Vec<(u64, &[u8])> = self.loads.iter().filter_map(|l| {
            let (lo, hi) = (rva.max(l.vaddr), end.min(l.vaddr + l.filesz));
            (lo < hi).then(|| { let o = (lo - l.vaddr + l.off) as usize; (lo, &self.map[o..o + (hi - lo) as usize]) })
        }).collect();
        v.sort_by_key(|p| p.0);
        v
    }

    pub fn u64_at(&self, rva: u64) -> Option<u64> { self.bytes(rva, 8).map(|b| u64le(b, 0)) }

    /// `len` bytes at `rva` as phxpatch's `bytes(img.data[rva:rva + len])`: zeros where no file
    /// data backs the image (bss, gaps between segments), cut short at the end of the image.
    pub fn read(&self, rva: u64, len: u64) -> std::borrow::Cow<'_, [u8]> {
        if let Some(b) = self.bytes(rva, len) { return std::borrow::Cow::Borrowed(b); }
        let end = (rva.saturating_add(len)).min(self.size_of_image);
        let mut out = vec![0u8; end.saturating_sub(rva) as usize];
        for l in &self.loads {
            let (lo, hi) = (rva.max(l.vaddr), end.min(l.vaddr + l.filesz));
            if lo < hi {
                let o = (lo - l.vaddr + l.off) as usize;
                out[(lo - rva) as usize..(hi - rva) as usize].copy_from_slice(&self.map[o..o + (hi - lo) as usize]);
            }
        }
        std::borrow::Cow::Owned(out)
    }

    // open() checked that both lie in file data.
    pub fn text_bytes(&self) -> &[u8] { self.bytes(self.text.0, self.text.1).expect(".text in the file") }
    pub fn rodata_bytes(&self) -> &[u8] { self.bytes(self.rodata.0, self.rodata.1).expect(".rodata in the file") }

    /// RVAs of every occurrence (overlapping too) of a literal in .rodata. Source paths given the
    /// Windows way ("<crate>/src\\dir\\file.rs") are searched with "/".
    pub fn strings(&self, text: &str) -> Vec<u64> {
        // a poisoned lock is used anyway: the map only holds finished answers
        if let Some(v) = self.strings.lock().unwrap_or_else(|e| e.into_inner()).get(text) { return v.clone(); }
        let out = self.strings_uncached(text);
        self.strings.lock().unwrap_or_else(|e| e.into_inner()).insert(text.to_string(), out.clone());
        out
    }

    fn strings_uncached(&self, text: &str) -> Vec<u64> {
        let t = if text.ends_with(".rs") { text.replace('\\', "/") } else { text.to_string() };
        let (blob, needle) = (self.rodata_bytes(), t.as_bytes());
        let finder = memchr::memmem::Finder::new(needle);
        let (mut out, mut i) = (Vec::new(), 0);
        while let Some(p) = finder.find(&blob[i..]) {
            out.push(self.rodata.0 + (i + p) as u64);
            i += p + 1;
        }
        out
    }

    /// Functions from .eh_frame_hdr: (starts, ends), sorted by start.
    pub fn funcs(&self) -> Result<&(Vec<u32>, Vec<u32>)> {
        if let Some(f) = self.funcs.get() { return Ok(f); }
        let (hdr, _) = *self.sections.get(".eh_frame_hdr").ok_or_else(|| Error("no .eh_frame_hdr".into()))?;
        let h = self.bytes(hdr, 12).ok_or_else(|| Error(".eh_frame_hdr not in the file".into()))?;
        if h[..4] != [1, 0x1B, 0x03, 0x3B] {
            bail!(".eh_frame_hdr encoding {:02x?} not supported", &h[..4]);
        }
        let count = u32le(h, 8) as u64;
        // hdr + 12 does not overflow: the 12 bytes at hdr are in the file
        let tab = self.bytes(hdr + 12, count * 8).ok_or_else(|| Error("eh_frame_hdr table".into()))?;
        let mut pairs = Vec::with_capacity(count as usize);
        let mut bad = 0;
        for i in 0..count as usize {
            let at = |d: i32| hdr.checked_add_signed(d as i64);
            let (Some(start), Some(fde)) = (at(i32le(tab, i * 8)), at(i32le(tab, i * 8 + 4))) else {
                bail!("FDE #{i} of .eh_frame_hdr points below address 0");
            };
            // the FDE's pc_begin (pcrel sdata4) and pc_range, 8 bytes in
            let pc = fde.checked_add(8).ok_or_else(|| Error(format!("FDE #{i} at {fde:#x} outside the file")))?;
            let b = self.bytes(pc, 8).ok_or_else(|| Error(format!("FDE #{i} at {fde:#x} outside the file")))?;
            if pc.checked_add_signed(i32le(b, 0) as i64) != Some(start) { bad += 1; }
            let end = start + u32le(b, 4) as u64;   // no overflow: start is below 2^32 + 2^31
            // the image is under 4 GiB, a function in it too; these are not in it
            let (Ok(s32), Ok(e32)) = (u32::try_from(start), u32::try_from(end)) else {
                bail!("FDE #{i}: function {start:#x}..{end:#x} reaches past 4 GiB");
            };
            pairs.push((s32, e32));
        }
        if bad > 0 { bail!("{bad} FDEs do not use the pcrel sdata4 encoding"); }
        pairs.sort_by_key(|p| p.0); // stable, like numpy's kind="stable"
        let _ = self.funcs.set(pairs.into_iter().unzip());
        Ok(self.funcs.get().unwrap())
    }

    /// (start, end) of the function covering `rva`.
    pub fn func_of(&self, rva: u64) -> Result<(u64, u64)> {
        let (b, e) = self.funcs()?;
        let i = b.partition_point(|&s| s as u64 <= rva);
        if i == 0 || !(rva < e[i - 1] as u64) { bail!("no function covers {rva:#x}"); }
        Ok((b[i - 1] as u64, e[i - 1] as u64))
    }

    /// `lea/mov r64, [rip + disp32]` (REX.W 8d/8b, modrm rip): (targets, sites), sorted by target.
    /// Targets stay i64: bytes that only look like such an instruction can point below 0 or past
    /// 4 GiB, and they must sort where phxpatch sorts them.
    pub fn rip_index(&self) -> &(Vec<i64>, Vec<u32>) {
        self.pool.once(&self.rip, || {
            let b = self.text_bytes();
            let t0 = self.text.0 as i64;
            let v: Vec<(i64, u32)> = sweep(&self.pool, b.len().saturating_sub(7), |r| {
                let mut v = Vec::new();
                scan3(b, r, Pat3::Rip, |i| {
                    let site = t0 + i as i64;   // fits in u32: .text is in the image (open)
                    v.push((site + 7 + i32le(b, i + 3) as i64, site as u32));
                });
                v
            });
            let n = v.len();
            sort_by_target(&self.pool, v, self.text, n)
        })
    }

    /// Sites of rip-relative lea/mov referring to `rva`.
    pub fn refs(&self, rva: u64) -> Vec<u64> {
        let (t, s) = self.rip_index();
        let lo = t.partition_point(|&x| x < rva as i64);
        let hi = t.partition_point(|&x| x <= rva as i64);
        s[lo..hi].iter().map(|&x| x as u64).collect()
    }

    pub fn got_calls(&self) -> &GotCalls {
        self.pool.once(&self.got_calls, || {
            let b = self.text_bytes();
            let (t0, tn) = (self.text.0 as i64, self.text.1 as i64);
            let (g0, gn) = (self.got.0 as i64, self.got.1 as i64);
            // .got's bytes, read in place (u64_at looks up the segment for every call)
            let got = self.bytes(self.got.0, self.got.1);
            let hits: Vec<(u32, u32)> = sweep(&self.pool, b.len().saturating_sub(6), |r| {
                let mut v = Vec::new();
                scan3(b, r, Pat3::Got, |i| {
                    let site = t0 + i as i64;
                    let slot = site + 6 + i32le(b, i + 2) as i64;
                    if slot < g0 || slot + 8 > g0 + gn { return; }
                    let tgt = match got {
                        Some(gb) => u64le(gb, (slot - g0) as usize),
                        None => self.u64_at(slot as u64).unwrap_or(0),
                    } as i64;
                    // the site is in .text and the slot under 2 GiB into .got (open): both fit
                    if tgt >= t0 && tgt < t0 + tn { v.push((site as u32, ((slot - g0) as u32) << 1 | (b[i + 1] == 0x25) as u32)); }
                });
                v
            });
            let (sites, slots) = hits.into_iter().unzip();
            GotCalls { sites, slots }
        })
    }

    /// got_calls grouped by (op, target), each group in site order. A counting sort by slot (a
    /// slot holds one target), the slots then ordered by (op, target); the few targets that two
    /// slots hold have their sites put back in site order. The count has a place for each slot
    /// code of a .got up to DENSE_GOT, else one for each code used: a .got header that claims
    /// gigabytes then costs no table of that size.
    pub fn got_index(&self) -> &GotIndex {
        self.pool.once(&self.got_index, || {
            let g = self.got_calls();
            let codes: Option<Vec<u32>> = (self.got.1 > DENSE_GOT).then(|| {
                let mut c = g.slots.clone();
                c.sort_unstable();
                c.dedup();
                c
            });
            // a slot code's place in the tables, and the code at a place
            let place = |k: u32| match &codes { None => k as usize, Some(c) => c.partition_point(|&x| x < k) };
            let code = |p: usize| match &codes { None => p as u32, Some(c) => c[p] };
            let nb = codes.as_ref().map_or((self.got.1 as usize + 1) * 2, Vec::len);
            let mut count = vec![0u32; nb];
            for &k in &g.slots { count[place(k)] += 1; }
            // the slots used, by (op, target), then slot: their sites' places in `sites`
            let mut used: Vec<(u64, u32)> = Vec::new();
            for (p, &n) in count.iter().enumerate() {
                if n > 0 { used.push((self.got_key(code(p)), code(p))); }
            }
            used.sort_unstable();
            let (mut keys, mut starts) = (Vec::new(), Vec::new());
            let mut at = vec![0u32; nb];
            let mut pos = 0u32;
            for &(key, k) in &used {
                if keys.last() != Some(&key) { keys.push(key); starts.push(pos); }
                at[place(k)] = pos;
                pos += count[place(k)];
            }
            starts.push(pos);
            drop(count);
            let mut sites = vec![0u32; g.sites.len()];
            for (&site, &k) in g.sites.iter().zip(&g.slots) {
                let p = &mut at[place(k)];
                sites[*p as usize] = site;
                *p += 1;
            }
            // a target in two slots or more: its groups' sites merged back into site order
            for w in starts.windows(2) {
                let r = &mut sites[w[0] as usize..w[1] as usize];
                if !r.windows(2).all(|x| x[0] < x[1]) { r.sort_unstable(); }
            }
            GotIndex { keys, starts, sites }
        })
    }

    /// (op << 32 | target) of a got_calls slot code (`GotCalls::slots`).
    fn got_key(&self, code: u32) -> u64 {
        let op = if code & 1 == 1 { 0x25u64 } else { 0x15 };
        let slot = self.got.0 + (code >> 1) as u64;
        let tgt = match self.bytes(self.got.0, self.got.1) {
            Some(gb) => u64le(gb, (code >> 1) as usize),
            None => self.u64_at(slot).unwrap_or(0),
        };
        op << 32 | tgt
    }

    /// The i-th of got_calls as (site, target, op).
    pub fn got_call(&self, i: usize) -> (u32, u32, u8) {
        let g = self.got_calls();
        let k = self.got_key(g.slots[i]);
        (g.sites[i], k as u32, (k >> 32) as u8)
    }

    /// The test got_calls makes at each position, made at `site` alone (disasm asks it of every
    /// instruction it decodes, so it reads the bytes, not the millions of got_calls). A site past
    /// 4 GiB is past .text, so it has none.
    pub fn got_target(&self, site: u64) -> Option<u64> {
        let b = self.text_bytes();
        let (t0, tn) = (self.text.0, self.text.1);
        let i = site.checked_sub(t0)? as usize;
        if i >= b.len().saturating_sub(6) || !Pat3::Got.at(b[i], b[i + 1], b[i + 2]) { return None; }
        let slot = site as i64 + 6 + i32le(b, i + 2) as i64;
        let (g0, gn) = (self.got.0 as i64, self.got.1 as i64);
        if slot < g0 || slot + 8 > g0 + gn { return None; }
        let tgt = match self.bytes(self.got.0, self.got.1) {
            Some(gb) => u64le(gb, (slot - g0) as usize),
            None => self.u64_at(slot as u64).unwrap_or(0),
        };
        (tgt >= t0 && tgt < t0 + tn).then_some(tgt)
    }
}

/// The file offset of `len` bytes at `va`, if one segment's file data holds them all. (No overflow
/// in `vaddr + filesz` or `off + filesz`: `headers` checked both.)
fn va_to_off(loads: &[Load], va: u64, len: u64) -> Option<usize> {
    let end = va.checked_add(len)?;
    loads.iter().find(|l| va >= l.vaddr && end <= l.vaddr + l.filesz).map(|l| (va - l.vaddr + l.off) as usize)
}

/// The 3-byte shapes the rip and GOT indexes look for at each position.
#[derive(Clone, Copy)]
pub enum Pat3 {
    /// `call/jmp qword ptr [rip + disp32]`: ff 15 / ff 25.
    Got,
    /// `lea/mov r64, [rip + disp32]`: REX.W (48-4f), 8d or 8b, a modrm of the rip form.
    Rip,
    /// The opcode of a rip-relative lea, movups or movaps (no REX): 8d, or 0f 10 / 0f 28, then a
    /// modrm of the rip form.
    RipLoad,
}

impl Pat3 {
    fn at(self, x: u8, y: u8, z: u8) -> bool {
        match self {
            Pat3::Got => x == 0xFF && (y == 0x15 || y == 0x25),
            Pat3::Rip => x & 0xF8 == 0x48 && (y == 0x8B || y == 0x8D) && z & 0xC7 == 0x05,
            Pat3::RipLoad => (x == 0x8D && y & 0xC7 == 0x05) || (x == 0x0F && (y == 0x10 || y == 0x28) && z & 0xC7 == 0x05),
        }
    }
}

/// Calls `f(i)` for each i in `r`, in order, where `p` holds at b[i], b[i + 1], b[i + 2] (all in
/// `b`). On x86-64, 16 positions at a time with SSE2: the bytes these look for are common (8b is
/// one byte in 25 of x86 code), so memchr on one of them stops at every few bytes.
pub fn scan3(b: &[u8], r: std::ops::Range<usize>, p: Pat3, mut f: impl FnMut(usize)) {
    let mut i = r.start;
    #[cfg(target_arch = "x86_64")]
    {
        use std::arch::x86_64::*;
        // SAFETY: SSE2 is part of x86-64; each load reads 16 bytes at i, i + 1 or i + 2, all
        // inside `b` while i + 18 <= b.len().
        unsafe {
            let c = |x: u8| _mm_set1_epi8(x as i8);
            while i + 16 <= r.end && i + 18 <= b.len() {
                let at = |k: usize| _mm_loadu_si128(b.as_ptr().add(i + k) as *const __m128i);
                let (v0, v1) = (at(0), at(1));
                let m = match p {
                    Pat3::Got => _mm_and_si128(_mm_cmpeq_epi8(v0, c(0xFF)),
                        _mm_or_si128(_mm_cmpeq_epi8(v1, c(0x15)), _mm_cmpeq_epi8(v1, c(0x25)))),
                    Pat3::Rip => _mm_and_si128(
                        _mm_and_si128(_mm_cmpeq_epi8(_mm_and_si128(v0, c(0xF8)), c(0x48)),
                                      _mm_or_si128(_mm_cmpeq_epi8(v1, c(0x8B)), _mm_cmpeq_epi8(v1, c(0x8D)))),
                        _mm_cmpeq_epi8(_mm_and_si128(at(2), c(0xC7)), c(0x05))),
                    Pat3::RipLoad => {
                        let rm1 = _mm_cmpeq_epi8(_mm_and_si128(v1, c(0xC7)), c(0x05));
                        let rm2 = _mm_cmpeq_epi8(_mm_and_si128(at(2), c(0xC7)), c(0x05));
                        let lea = _mm_and_si128(_mm_cmpeq_epi8(v0, c(0x8D)), rm1);
                        let mov = _mm_and_si128(_mm_and_si128(_mm_cmpeq_epi8(v0, c(0x0F)), rm2),
                            _mm_or_si128(_mm_cmpeq_epi8(v1, c(0x10)), _mm_cmpeq_epi8(v1, c(0x28))));
                        _mm_or_si128(lea, mov)
                    }
                };
                let mut bits = _mm_movemask_epi8(m) as u32;
                while bits != 0 {
                    f(i + bits.trailing_zeros() as usize);
                    bits &= bits - 1;
                }
                i += 16;
            }
        }
    }
    while i < r.end {
        if i + 2 < b.len() && p.at(b[i], b[i + 1], b[i + 2]) { f(i); }
        i += 1;
    }
}

/// A stable sort of `v` by `key` on the pool's threads: pieces sorted at once, then merged pairwise
/// with ties taken from the earlier piece, so the order is exactly `v.sort_by_key(key)`'s.
pub fn par_sort_by_key<T: Send + Copy, K: Ord>(pool: &Pool, v: &mut Vec<T>, key: impl Fn(&T) -> K + Sync) {
    par_sort_with(pool, v, &key, |c| c.sort_by_key(&key));
}

/// Sorts each piece of `v` with `sort` (by `key`), then merges them, on the pool's threads.
fn par_sort_with<T: Send + Copy, K: Ord>(pool: &Pool, v: &mut Vec<T>, key: &(impl Fn(&T) -> K + Sync), sort: impl Fn(&mut [T]) + Sync) {
    let lease = pool.lease(piece_count(v.len(), 1 << 16, pool.threads()) - 1);
    let ps = pieces(v.len(), 1 << 16, 1 + lease.len());
    if ps.len() == 1 { sort(v); return; }
    let sort = &sort;
    run_all(split_at_pieces(v, &ps).into_iter().map(|c| move || sort(c)).collect());
    let mut runs: Vec<Vec<T>> = ps.iter().map(|r| v[r.clone()].to_vec()).collect();
    let merge = |a: Vec<T>, b: Vec<T>| -> Vec<T> {
        let mut out = Vec::with_capacity(a.len() + b.len());
        let (mut i, mut j) = (0, 0);
        while i < a.len() && j < b.len() {
            if key(&b[j]) < key(&a[i]) { out.push(b[j]); j += 1; } else { out.push(a[i]); i += 1; }
        }
        out.extend_from_slice(&a[i..]);
        out.extend_from_slice(&b[j..]);
        out
    };
    while runs.len() > 1 {
        let mut it = runs.into_iter();
        let mut pairs = Vec::new();
        while let Some(a) = it.next() { pairs.push((a, it.next())); }
        // at most half as many merges as pieces: the lease covers them
        let merge = &merge;
        runs = run_all(pairs.into_iter().map(|(a, b)| move || match b { Some(b) => merge(a, b), None => a }).collect());
    }
    *v = runs.pop().unwrap_or_default();
    drop(lease);
}

/// (target, site) pairs sorted by target, exactly as a stable sort would: `v` holds runs of sites
/// in rising order (one run, or two: the calls `split` starts are the GOT calls appended to the
/// rel32 ones). Each pair packs into a u64 ordered as (target, run, site), all unique, so an
/// unstable sort gives the stable order, several times faster. A `v` that does not fit (sites not
/// rising, a target or site too far from .text) takes the stable sort.
pub fn sort_by_target(pool: &Pool, mut v: Vec<(i64, u32)>, text: Span, split: usize) -> (Vec<i64>, Vec<u32>) {
    let t0 = text.0 as i64;
    let sbits = 64 - text.1.max(1).leading_zeros();          // bits for site - t0
    let base = t0 - (1i64 << 31);                          // the lowest target a rel32 reaches
    let tbits = 64 - sbits - 1;                            // bits left for target - base
    let fits = sbits <= 30 && v.iter().enumerate().all(|(i, p)| {
        let s = p.1 as i64 - t0;
        let t = p.0 - base;
        let rising = i == 0 || i == split || v[i - 1].1 < p.1;
        rising && (0..text.1 as i64).contains(&s) && t >= 0 && (t as u64) >> tbits == 0
    });
    if !fits {
        par_sort_by_key(pool, &mut v, |p| p.0);
        return v.into_iter().unzip();
    }
    let mut k: Vec<u64> = v.iter().enumerate()
        .map(|(i, p)| ((p.0 - base) as u64) << (sbits + 1) | ((i >= split) as u64) << sbits | (p.1 as i64 - t0) as u64)
        .collect();
    drop(v);
    par_sort_unique(pool, &mut k);
    let mask = (1u64 << sbits) - 1;
    k.iter().map(|&x| (((x >> (sbits + 1)) as i64) + base, ((x & mask) as i64 + t0) as u32)).unzip()
}

/// Sorts `v`, whose items are all different (so any sort gives the one order), on the pool's threads.
pub fn par_sort_unique<T: Send + Copy + Ord>(pool: &Pool, v: &mut Vec<T>) {
    par_sort_with(pool, v, &|x: &T| *x, |c| c.sort_unstable());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every split par_map can make (min 16, up to 64 threads, up to 5000 items), mapped piece by
    /// piece, must give the sequential map. Lists each thread count that fails and its first n.
    #[test]
    fn every_split_maps_like_one_thread() {
        let f = |x: &u32| x.wrapping_mul(2654435761) ^ 0x5bd1;
        let items: Vec<u32> = (0..5000).collect();
        let want: Vec<u32> = items.iter().map(f).collect();
        let mut bad = Vec::new();
        for k in 1..=64 {
            let (mut fails, mut first) = (0, None);
            for n in 0..5000 {
                let ps = pieces(n, 16, k);
                let ok = ps.len() <= k && ps.iter().all(|r| r.start <= r.end) && ps.first().is_some_and(|r| r.start == 0)
                    && ps.windows(2).all(|w| w[0].end == w[1].start) && ps.last().is_some_and(|r| r.end == n)
                    && { let mut got = Vec::with_capacity(n); for r in &ps { got.extend(items[r.clone()].iter().map(f)); } got == want[..n] };
                if !ok { fails += 1; first.get_or_insert(n); }
            }
            if fails > 0 { bad.push(format!("{k} threads: {fails} of 5000 counts fail, first n={}", first.unwrap())); }
        }
        assert!(bad.is_empty(), "\n{}", bad.join("\n"));
    }

    #[test]
    fn pieces_hold_min_items() {
        for (n, min) in [(0, 16), (15, 16), (305, 16), (4999, 16), (5 << 20, 1 << 20), ((1 << 20) - 1, 1 << 20)] {
            for k in 1..=70 {
                let ps = pieces(n, min, k);
                assert!(ps.len() <= k.min(64), "n={n} k={k}: {} pieces", ps.len());
                assert!(ps.len() == 1 || ps.iter().all(|r| r.len() >= min), "n={n} k={k}: {ps:?}");
            }
        }
    }

    /// Sweeps inside sweeps (a par_map in a finder, an index sweep in a par_map) share one
    /// budget: never more than `threads` run at once, and every place comes back.
    #[test]
    fn nested_sweeps_stay_within_the_pool() {
        for k in [1, 2, 3, 4, 8] {
            let pool = Pool::new(k);
            let (now, most) = (AtomicUsize::new(0), AtomicUsize::new(0));
            let leaf = |r: std::ops::Range<usize>| {
                let n = now.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(n, Ordering::SeqCst);
                std::thread::sleep(std::time::Duration::from_millis(2));
                now.fetch_sub(1, Ordering::SeqCst);
                r.collect::<Vec<_>>()
            };
            let got = sweep_by(&pool, 64, 1, |r| r.flat_map(|i| sweep_by(&pool, 64, 1, |q| leaf(q).into_iter().map(|j| i * 64 + j).collect())).collect());
            assert_eq!(got, (0..64 * 64).collect::<Vec<_>>(), "{k} threads");
            assert!(most.load(Ordering::SeqCst) <= k, "{k} threads: {} at once", most.load(Ordering::SeqCst));
            assert_eq!(pool.spare.load(Ordering::SeqCst), k as isize - 1, "{k} threads: places not given back");
        }
    }

    /// A place that comes free mid-sweep joins it: the only spare place is held when the sweep
    /// starts and given back while its first piece runs, and a second thread then takes pieces.
    #[test]
    fn a_sweep_takes_a_thread_that_comes_free() {
        let pool = Pool::new(2);
        let held = std::sync::Mutex::new(Some(pool.lease(1)));
        assert_eq!(held.lock().unwrap().as_ref().unwrap().len(), 1);
        let caller = std::thread::current().id();
        let others = AtomicUsize::new(0);
        let got = sweep_by(&pool, 8, 1, |r| {
            // the first piece gives the place back; the caller's pieces are slow, so a helper
            // started before the next one has pieces left to take
            if r.start == 0 { held.lock().unwrap().take(); }
            if std::thread::current().id() == caller {
                std::thread::sleep(std::time::Duration::from_millis(20));
            } else {
                others.fetch_add(1, Ordering::SeqCst);
            }
            r.collect::<Vec<_>>()
        });
        assert_eq!(got, (0..8).collect::<Vec<_>>());
        assert!(others.load(Ordering::SeqCst) > 0, "no thread joined the sweep");
        assert_eq!(pool.spare.load(Ordering::SeqCst), 1);
    }

    /// A thread waiting for a cell lends its place (to `threads` at most) and takes it back.
    #[test]
    fn lent_places_come_back() {
        let pool = Pool::new(3);
        let held: Vec<_> = (0..5).map(|_| pool.lend()).collect();
        assert_eq!(pool.spare.load(Ordering::SeqCst), 2 + 3, "only `threads` places lent");
        assert_eq!(pool.lease(10).len(), 5);
        drop(held);
        assert_eq!(pool.spare.load(Ordering::SeqCst), 2);
        let cell = OnceLock::new();
        assert_eq!(*pool.once(&cell, || 7), 7);
        assert_eq!(*pool.once(&cell, || 8), 7);
        assert_eq!(pool.spare.load(Ordering::SeqCst), 2);
    }

    /// scan3 finds what the plain test finds at every position, for any range and alignment.
    #[test]
    fn scan3_is_the_byte_test() {
        let mut x = 0x2545F4914F6CDD1Du64;
        let alpha = [0x48u8, 0x4c, 0x4f, 0x8b, 0x8d, 0x05, 0x15, 0x25, 0x3d, 0xff, 0x00, 0x45, 0x0f, 0x10, 0x28];
        let b: Vec<u8> = (0..5000).map(|_| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; alpha[(x >> 40) as usize % alpha.len()] }).collect();
        for p in [Pat3::Got, Pat3::Rip, Pat3::RipLoad] {
            for (lo, hi) in [(0, 4998), (1, 4998), (7, 4000), (13, 29), (4980, 4998), (5, 5)] {
                let want: Vec<usize> = (lo..hi).filter(|&i| p.at(b[i], b[i + 1], b[i + 2])).collect();
                let mut got = Vec::new();
                scan3(&b, lo..hi, p, |i| got.push(i));
                assert_eq!(got, want, "{lo}..{hi}");
                assert!(!want.is_empty() || hi - lo < 100);
            }
        }
    }

    #[test]
    fn a_split_sweep_joins_in_order() {
        let f = |r: std::ops::Range<usize>| r.filter(|i| i % 7 == 3).collect::<Vec<_>>();
        let n = 5 << 20;
        let one = sweep(&Pool::new(1), n, f);
        for k in [2, 3, 4, 8, 19] {
            assert_eq!(sweep(&Pool::new(k), n, f), one, "{k} threads");
        }
    }

    #[test]
    fn the_parallel_sort_is_stable_like_sort_by_key() {
        // many equal keys, so stability shows: (key, original position)
        let v: Vec<(u32, u32)> = (0..1_000_003u32).map(|i| (i.wrapping_mul(2654435761) % 1000, i)).collect();
        let mut want = v.clone();
        want.sort_by_key(|p| p.0);
        for k in [2, 3, 4, 7] {
            let mut got = v.clone();
            par_sort_by_key(&Pool::new(k), &mut got, |p| p.0);
            assert!(got == want, "{k} threads");
        }
    }

    #[test]
    fn sort_by_target_gives_the_stable_order() {
        let text: Span = (0x40_0000, 0x0fe0_0000);
        let t0 = text.0 as i64;
        // rel32-like calls (sites rising, few targets so ties abound), then GOT-like ones
        let mut v: Vec<(i64, u32)> = (0..400_000i64)
            .map(|i| (t0 + (i * 7919 % 5000) * 64 - 0x1000, (t0 + i * 37) as u32)).collect();
        let split = v.len();
        v.extend((0..50_000i64).map(|i| (t0 + (i * 104_729 % 5000) * 64, (t0 + 5 + i * 300) as u32)));
        let mut cases = vec![(v.clone(), split), (v[..split].to_vec(), split)];
        let mut far = v.clone();
        far[10].0 = 0x7fff_ffff_ffff;            // out of rel32 reach: the stable fallback
        cases.push((far, split));
        let mut unsorted = v.clone();
        unsorted.swap(3, 4);                     // sites not rising: the stable fallback
        cases.push((unsorted, split));
        for (c, split) in cases {
            let mut want = c.clone();
            want.sort_by_key(|p| p.0);
            let want: (Vec<i64>, Vec<u32>) = want.into_iter().unzip();
            for k in [1, 4] {
                assert!(sort_by_target(&Pool::new(k), c.clone(), text, split) == want, "{k} threads");
            }
        }
    }
}
