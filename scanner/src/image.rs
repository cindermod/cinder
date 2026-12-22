//! A Linux Phoenix ELF, as patcher/phxpatch.py's ElfImage sees it: addressed by RVA (load base 0),
//! with R_X86_64_RELATIVE relocations applied, functions from .eh_frame_hdr, and the indexes the
//! finders query (rip-relative references, GOT calls). An Intel Mac Phoenix, an x86-64 Mach-O, is
//! read into the same `Elf` (macho.rs); a Windows Phoenix, an x64 PE, is a `Pe` (pe.rs). The scan and
//! its finders see any of them as an `Image`.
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
#[path = "pe.rs"]
mod pe;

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

/// `sweep`, with at least `min` items per thread (fewer items, fewer threads). The calling thread
/// takes the first range; the others go to the pool's spare threads, if any.
pub fn sweep_by<T: Send>(pool: &Pool, n: usize, min: usize, f: impl Fn(std::ops::Range<usize>) -> Vec<T> + Sync) -> Vec<T> {
    let lease = pool.lease(piece_count(n, min, pool.threads()) - 1);
    let ps = pieces(n, min, 1 + lease.len());
    if ps.len() == 1 { return f(0..n); }
    let f = &f;
    let parts: Vec<Vec<T>> = run_all(ps.into_iter().map(|r| move || f(r)).collect());
    drop(lease);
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

/// What the finders ask of a Phoenix build, whatever kind of file it is. Everything is addressed by
/// RVA (an offset from where the image starts in memory), and every RVA in the image fits in a u32.
/// Whoever implements it checks the file when opening it: after that, a lookup of anything outside
/// the image is None, empty or an error, never a panic.
pub trait Image: Sync {
    /// What the map's "version" calls the build's system ("linux", "osx-x64", "win-x64").
    fn system(&self) -> &'static str;
    /// What a pointer in the image's data counts from: it holds base + the RVA it points at. 0
    /// where the pointers were relocated to an image at 0 (`Elf`); a file read as it is on disk
    /// gives the address it was linked for.
    fn base(&self) -> u64 { 0 }
    /// The RVA the image ends at.
    fn size_of_image(&self) -> u64;
    /// The section called `name`, in the file's own names.
    fn section(&self, name: &str) -> Option<Span>;
    /// The code. All of it is file data (`text_bytes`).
    fn text(&self) -> Span;
    /// The read-only data `strings` searches. All of it is file data (`rodata_bytes`).
    fn rodata(&self) -> Span;
    /// The read-only data that can hold pointers (Locations, vtables, `&str`s): `rodata` or more.
    fn rdata(&self) -> Span;
    /// The table `got_calls` go through; (0, 0) in a build whose functions call each other directly.
    fn got(&self) -> Span;
    /// The threads this image's indexes and scan use.
    fn pool(&self) -> &Pool;

    /// `len` bytes at `rva`, if one piece of file data holds them all.
    fn bytes(&self, rva: u64, len: u64) -> Option<&[u8]>;
    /// `len` bytes at `rva`: zeros where no file data backs the image, cut short at its end.
    fn read(&self, rva: u64, len: u64) -> std::borrow::Cow<'_, [u8]>;
    /// The parts of rva..rva+len that file data backs, as (rva, bytes), in address order.
    fn file_pieces(&self, rva: u64, len: u64) -> Vec<(u64, &[u8])>;
    /// The byte at `rva`: zero where no file data backs the image, None outside it.
    fn byte(&self, rva: u64) -> Option<u8> {
        if rva >= self.size_of_image() { return None; }
        Some(self.bytes(rva, 1).map_or(0, |b| b[0]))
    }
    // The spans are file data (see `text` and `rodata`): checked when the image was opened.
    fn text_bytes(&self) -> &[u8] { let t = self.text(); self.bytes(t.0, t.1).expect(".text in the file") }
    fn rodata_bytes(&self) -> &[u8] { let r = self.rodata(); self.bytes(r.0, r.1).expect(".rodata in the file") }

    /// RVAs of every occurrence (overlapping too) of a literal in `rodata`, in order. A source path
    /// is given the Windows way ("<crate>/src\\dir\\file.rs") and searched as this build writes it.
    fn strings(&self, text: &str) -> Vec<u64>;
    /// The functions, from the file's own function table: (starts, ends), sorted by start.
    fn funcs(&self) -> Result<&(Vec<u32>, Vec<u32>)>;
    /// (start, end) of the function covering `rva`.
    fn func_of(&self, rva: u64) -> Result<(u64, u64)> {
        let (b, e) = self.funcs()?;
        let i = b.partition_point(|&s| s as u64 <= rva);
        if i == 0 || !(rva < e[i - 1] as u64) { bail!("no function covers {rva:#x}"); }
        Ok((b[i - 1] as u64, e[i - 1] as u64))
    }
    /// Every `lea/mov r64, [rip + disp32]` in the code, as (targets, sites) sorted by target
    /// (`rip_refs`).
    fn rip_index(&self) -> &(Vec<i64>, Vec<u32>);
    /// Sites of rip-relative lea/mov referring to `rva`.
    fn refs(&self, rva: u64) -> Vec<u64> {
        let (t, s) = self.rip_index();
        let lo = t.partition_point(|&x| x < rva as i64);
        let hi = t.partition_point(|&x| x <= rva as i64);
        s[lo..hi].iter().map(|&x| x as u64).collect()
    }
    /// The calls and jumps to functions of this image that go through `got`.
    fn got_calls(&self) -> &GotCalls;
    /// Target of the `got` call or jump at `site`.
    fn got_target(&self, site: u64) -> Option<u64>;
}

/// The Phoenix build at `path`; its indexes, and the scan of it, use `threads` threads. A file that
/// is not a well-formed build of a kind the scan reads is an error here, never a panic later.
pub fn open(path: &str, threads: usize) -> Result<Box<dyn Image>> {
    let whole = |e: std::io::Error| Error(format!("{path}: {e}"));
    let f = File::open(path).map_err(whole)?;
    // SAFETY: a mapping of a file that is not rewritten while it is scanned (see Elf::open).
    // Read-only: a PE is read as it is on disk, and Windows would set aside memory for the whole of
    // a copy-on-write mapping.
    let map = unsafe { MmapOptions::new().map(&f) }.map_err(whole)?;
    if pe::is_pe(&map) { return Ok(Box::new(pe::open(map, threads).map_err(|e| Error(format!("{path}: {}", e.0)))?)); }
    drop(map);
    Ok(Box::new(Elf::open(path, threads)?))
}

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
    pool: Pool,
}

/// Every `call/jmp qword ptr [rip + slot]` (ff 15 / ff 25) whose .got slot holds a function of
/// this image, in site order.
pub struct GotCalls { pub sites: Vec<u32>, pub targets: Vec<u32>, pub ops: Vec<u8> }

fn u16le(b: &[u8], at: usize) -> u16 { u16::from_le_bytes(b[at..at + 2].try_into().unwrap()) }
fn u32le(b: &[u8], at: usize) -> u32 { u32::from_le_bytes(b[at..at + 4].try_into().unwrap()) }
fn u64le(b: &[u8], at: usize) -> u64 { u64::from_le_bytes(b[at..at + 8].try_into().unwrap()) }
fn i32le(b: &[u8], at: usize) -> i32 { i32::from_le_bytes(b[at..at + 4].try_into().unwrap()) }

/// How far an image may reach: RVAs below it fit in a u32.
const MAX_IMAGE: u64 = 1 << 32;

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
        Ok(Elf {
            system: "linux",
            map, loads, size_of_image: top, sections, text, rodata, rdata: (rodata.0, ro_end - rodata.0), got,
            funcs: OnceLock::new(), rip: OnceLock::new(), got_calls: OnceLock::new(), pool: Pool::new(threads),
        })
    }

    /// The threads this image's indexes and scan use.
    pub fn pool(&self) -> &Pool { &self.pool }

    /// `len` bytes at `rva` if they lie in one segment's file data (phxpatch reads zeros past it).
    pub fn bytes(&self, rva: u64, len: u64) -> Option<&[u8]> {
        va_to_off(&self.loads, rva, len).map(|o| &self.map[o..o + len as usize])
    }

    /// The parts of rva..rva+len that file data backs, as (rva, bytes), in address order.
    pub fn file_pieces(&self, rva: u64, len: u64) -> Vec<(u64, &[u8])> {
        pieces_of(&self.map, &self.loads, rva, len)
    }

    pub fn u64_at(&self, rva: u64) -> Option<u64> { self.bytes(rva, 8).map(|b| u64le(b, 0)) }

    /// `len` bytes at `rva` as phxpatch's `bytes(img.data[rva:rva + len])`: zeros where no file
    /// data backs the image (bss, gaps between segments), cut short at the end of the image.
    pub fn read(&self, rva: u64, len: u64) -> std::borrow::Cow<'_, [u8]> {
        read_loads(&self.map, &self.loads, self.size_of_image, rva, len)
    }

    /// RVAs of every occurrence (overlapping too) of a literal in .rodata. Source paths given the
    /// Windows way ("<crate>/src\\dir\\file.rs") are searched with "/".
    pub fn strings(&self, text: &str) -> Vec<u64> {
        let t = if text.ends_with(".rs") { text.replace('\\', "/") } else { text.to_string() };
        find_all(self.rodata_bytes(), self.rodata.0, t.as_bytes())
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

    /// Every rip-relative lea/mov (`rip_refs`).
    pub fn rip_index(&self) -> &(Vec<i64>, Vec<u32>) {
        self.pool.once(&self.rip, || rip_refs(&self.pool, self.text_bytes(), self.text))
    }

    pub fn got_calls(&self) -> &GotCalls {
        self.pool.once(&self.got_calls, || {
            let b = self.text_bytes();
            let (t0, tn) = (self.text.0 as i64, self.text.1 as i64);
            let (g0, gn) = (self.got.0 as i64, self.got.1 as i64);
            let hits: Vec<(u32, u32, u8)> = sweep(&self.pool, b.len().saturating_sub(6), |r| {
                let mut v = Vec::new();
                if r.is_empty() { return v; }   // a .text of 6 bytes or fewer
                // `ff 15` and `ff 25` found by memmem (vectorised), merged back into site order
                let w = &b[r.start..r.end + 1];
                let mut calls = memchr::memmem::find_iter(w, b"\xff\x15").peekable();
                let mut jumps = memchr::memmem::find_iter(w, b"\xff\x25").peekable();
                while let Some(j) = match (calls.peek(), jumps.peek()) {
                    (Some(&c), Some(&g)) => if c < g { calls.next() } else { jumps.next() },
                    (Some(_), None) => calls.next(),
                    (None, _) => jumps.next(),
                } {
                    let i = r.start + j;
                    let site = t0 + i as i64;
                    let slot = site + 6 + i32le(b, i + 2) as i64;
                    if slot < g0 || slot + 8 > g0 + gn { continue; }
                    let tgt = self.u64_at(slot as u64).unwrap_or(0) as i64;
                    // both in .text, so in the image: they fit in u32 (open)
                    if tgt >= t0 && tgt < t0 + tn { v.push((site as u32, tgt as u32, b[i + 1])); }
                }
                v
            });
            GotCalls { sites: hits.iter().map(|h| h.0).collect(), targets: hits.iter().map(|h| h.1).collect(),
                       ops: hits.iter().map(|h| h.2).collect() }
        })
    }

    /// Target of the GOT call/jmp at `site`.
    pub fn got_target(&self, site: u64) -> Option<u64> {
        let g = self.got_calls();
        let site = u32::try_from(site).ok()?;   // past 4 GiB: not in the image
        g.sites.binary_search(&site).ok().map(|i| g.targets[i] as u64)
    }
}

impl Image for Elf {
    fn system(&self) -> &'static str { self.system }
    fn size_of_image(&self) -> u64 { self.size_of_image }
    fn section(&self, name: &str) -> Option<Span> { self.sections.get(name).copied() }
    fn text(&self) -> Span { self.text }
    fn rodata(&self) -> Span { self.rodata }
    fn rdata(&self) -> Span { self.rdata }
    fn got(&self) -> Span { self.got }
    fn pool(&self) -> &Pool { &self.pool }
    fn bytes(&self, rva: u64, len: u64) -> Option<&[u8]> { Elf::bytes(self, rva, len) }
    fn read(&self, rva: u64, len: u64) -> std::borrow::Cow<'_, [u8]> { Elf::read(self, rva, len) }
    fn file_pieces(&self, rva: u64, len: u64) -> Vec<(u64, &[u8])> { Elf::file_pieces(self, rva, len) }
    fn strings(&self, text: &str) -> Vec<u64> { Elf::strings(self, text) }
    fn funcs(&self) -> Result<&(Vec<u32>, Vec<u32>)> { Elf::funcs(self) }
    fn rip_index(&self) -> &(Vec<i64>, Vec<u32>) { Elf::rip_index(self) }
    fn got_calls(&self) -> &GotCalls { Elf::got_calls(self) }
    fn got_target(&self, site: u64) -> Option<u64> { Elf::got_target(self, site) }
}

/// Every occurrence (overlapping too) of `needle` in `blob`, whose first byte is at `rva`.
pub fn find_all(blob: &[u8], rva: u64, needle: &[u8]) -> Vec<u64> {
    let finder = memchr::memmem::Finder::new(needle);
    let (mut out, mut i) = (Vec::new(), 0);
    while let Some(p) = blob.get(i..).and_then(|rest| finder.find(rest)) {
        out.push(rva + (i + p) as u64);
        i += p + 1;
    }
    out
}

/// `lea/mov r64, [rip + disp32]` (REX.W 8d/8b, modrm rip) in `b`, the code at `text`: (targets,
/// sites), sorted by target. Targets stay i64: bytes that only look like such an instruction can
/// point below 0 or past 4 GiB, and they must sort where phxpatch sorts them.
fn rip_refs(pool: &Pool, b: &[u8], text: Span) -> (Vec<i64>, Vec<u32>) {
    let t0 = text.0 as i64;
    let v: Vec<(i64, u32)> = sweep(pool, b.len().saturating_sub(7), |r| {
        let mut v = Vec::new();
        if r.is_empty() { return v; }   // a .text of 7 bytes or fewer
        // memchr finds the opcode bytes in r + 1 (the byte after the REX) a vector at a time
        for j in memchr::memchr2_iter(0x8D, 0x8B, &b[r.start + 1..r.end + 1]) {
            let i = r.start + j;
            let (rex, modrm) = (b[i], b[i + 2]);
            if rex & 0xF8 == 0x48 && modrm & 0xC7 == 0x05 {
                let site = t0 + i as i64;   // fits in u32: .text is in the image (open)
                v.push((site + 7 + i32le(b, i + 3) as i64, site as u32));
            }
        }
        v
    });
    let n = v.len();
    sort_by_target(pool, v, text, n)
}

/// The parts of rva..rva+len that file data in `raw` backs, as (rva, bytes), in address order.
fn pieces_of<'b>(raw: &'b [u8], loads: &[Load], rva: u64, len: u64) -> Vec<(u64, &'b [u8])> {
    let end = rva.saturating_add(len);
    let mut v: Vec<(u64, &[u8])> = loads.iter().filter_map(|l| {
        let (lo, hi) = (rva.max(l.vaddr), end.min(l.vaddr + l.filesz));
        (lo < hi).then(|| { let o = (lo - l.vaddr + l.off) as usize; (lo, &raw[o..o + (hi - lo) as usize]) })
    }).collect();
    v.sort_by_key(|p| p.0);
    v
}

/// `len` bytes at `rva`: zeros where no file data backs the image, cut short at its end (`top`).
fn read_loads<'b>(raw: &'b [u8], loads: &[Load], top: u64, rva: u64, len: u64) -> std::borrow::Cow<'b, [u8]> {
    if let Some(o) = va_to_off(loads, rva, len) { return std::borrow::Cow::Borrowed(&raw[o..o + len as usize]); }
    let end = (rva.saturating_add(len)).min(top);
    let mut out = vec![0u8; end.saturating_sub(rva) as usize];
    for (at, b) in pieces_of(raw, loads, rva, end.saturating_sub(rva)) {
        let o = (at - rva) as usize;
        out[o..o + b.len()].copy_from_slice(b);
    }
    std::borrow::Cow::Owned(out)
}

/// The file offset of `len` bytes at `va`, if one segment's file data holds them all. (No overflow
/// in `vaddr + filesz` or `off + filesz`: `headers` checked both.)
fn va_to_off(loads: &[Load], va: u64, len: u64) -> Option<usize> {
    let end = va.checked_add(len)?;
    loads.iter().find(|l| va >= l.vaddr && end <= l.vaddr + l.filesz).map(|l| (va - l.vaddr + l.off) as usize)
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
