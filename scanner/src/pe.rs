//! A Windows x64 Phoenix (Discord.exe) as an `Image`: the file as it is on disk, addressed by RVA,
//! as patcher/phxpatch.py's Image sees it. No relocations are applied, so a pointer in the data is
//! ImageBase + the RVA it points at (`base`).
//!
//! The names the finders use: .text is the code, .rdata both `rodata` and `rdata` (strings,
//! Locations and vtables all lie there), .data is .data. A section counts with the file data it
//! has (SizeOfRawData), as in phxpatch.
//!
//! Functions are the entries of the exception directory (.pdata), one each, as phxpatch reads them:
//!   - a function the compiler split has several entries (chained unwind info), and each counts as
//!     a function of its own, so `func_of` gives the fragment, not the whole function;
//!   - a leaf function has no entry: `func_of` of an address in one is an error.
//!
//! Calls between Phoenix's own functions are call rel32: there is no GOT.
//!
//! The file is mapped read-only and never written: every page stays file-backed. Every offset, size
//! and count is checked against the file when it is opened: a malformed one is an error.
use super::{bail, file_range, find_all, pieces_of, read_loads, rip_refs, u16le, u32le, u64le, va_to_off, Error, GotCalls, Image, Load, Pool, Result, Span};
use memmap2::Mmap;
use std::collections::HashMap;
use std::sync::OnceLock;

const MACHINE_AMD64: u16 = 0x8664;
const MACHINE_ARM64: u16 = 0xAA64;
const PE32_PLUS: u16 = 0x20B;
/// Where the data directories start in a PE32+ optional header, and which one is .pdata.
const DIRECTORIES: usize = 112;
const DIR_EXCEPTION: usize = 3;
/// The most sections Windows loads.
const MAX_SECTIONS: usize = 96;
/// Section data starts at a multiple of this (Windows rounds other offsets down).
const SECTOR: u64 = 512;

pub struct Pe {
    map: Mmap,
    base: u64,
    size_of_image: u64,
    /// The sections' file data.
    loads: Vec<Load>,
    sections: HashMap<String, Span>,
    text: Span,
    rdata: Span,
    funcs: (Vec<u32>, Vec<u32>),
    rip: OnceLock<(Vec<i64>, Vec<u32>)>,
    got_calls: GotCalls,
    pool: Pool,
}

/// Whether the file starts like a Windows program (`open` says what is wrong with it).
pub(super) fn is_pe(raw: &[u8]) -> bool { raw.starts_with(b"MZ") }

/// What the headers say, each part checked against the file.
struct Headers {
    base: u64,
    size_of_image: u64,
    loads: Vec<Load>,
    /// name -> (RVA, SizeOfRawData), without the names two sections share.
    sections: HashMap<String, Span>,
    /// The exception directory (RVA, size).
    pdata: Span,
}

fn headers(raw: &[u8]) -> Result<Headers> {
    let dos = file_range(raw, 0, 64, &|| "DOS header".into())?;
    let pe = u32le(dos, 0x3C) as u64;
    let h = file_range(raw, pe, 24, &|| "PE header".into())?;
    if &h[..4] != b"PE\0\0" { bail!("not a PE file (no PE signature at {pe:#x})"); }
    match u16le(h, 4) {
        MACHINE_AMD64 => {}
        MACHINE_ARM64 => bail!("a Windows ARM64 build: only x64 is read"),
        m => bail!("not an x64 PE (machine {m:#x})"),
    }
    let (count, opt_size) = (u16le(h, 6) as usize, u16le(h, 20) as usize);
    if count == 0 || count > MAX_SECTIONS { bail!("{count} sections"); }
    if opt_size < DIRECTORIES { bail!("optional header of {opt_size} bytes, expected at least {DIRECTORIES}"); }
    // no overflow: `pe` is a u32
    let opt = file_range(raw, pe + 24, opt_size as u64, &|| "optional header".into())?;
    if u16le(opt, 0) != PE32_PLUS { bail!("not a PE32+ file (optional header magic {:#x})", u16le(opt, 0)); }
    // an RVA and SizeOfImage are u32, so every address in the image fits in the indexes
    let (base, size_of_image) = (u64le(opt, 24), u32le(opt, 56) as u64);
    if base.checked_add(size_of_image).is_none() { bail!("the image at {base:#x} + {size_of_image:#x} bytes runs past the end of the address space"); }
    let dirs = u32le(opt, 108) as usize;
    if dirs <= DIR_EXCEPTION || opt_size < DIRECTORIES + 8 * (DIR_EXCEPTION + 1) { bail!("no exception directory ({dirs} data directories)"); }
    let d = DIRECTORIES + 8 * DIR_EXCEPTION;
    let pdata = (u32le(opt, d) as u64, u32le(opt, d + 4) as u64);

    let table = file_range(raw, pe + 24 + opt_size as u64, 40 * count as u64, &|| format!("{count} section headers"))?;
    let (mut loads, mut sections, mut twice): (Vec<Load>, HashMap<String, Span>, Vec<String>) = Default::default();
    for (i, s) in table.chunks_exact(40).enumerate() {
        let name = String::from_utf8_lossy(&s[..8]).trim_end_matches('\0').to_string();
        let (vsize, va, size, off) = (u32le(s, 8) as u64, u32le(s, 12) as u64, u32le(s, 16) as u64, u32le(s, 20) as u64);
        let (off, end) = (if size == 0 { 0 } else { off }, va + vsize.max(size));   // of u32: no overflow
        file_range(raw, off, size, &|| format!("section #{i} ({name})"))?;
        if off % SECTOR != 0 { bail!("section #{i} ({name}): file offset {off:#x} is not a multiple of {SECTOR}"); }
        if end > size_of_image { bail!("section #{i} ({name}): {va:#x}..{end:#x} runs past the image ({size_of_image:#x})"); }
        // one section per address: reads find the first that holds an address
        if let Some(j) = loads.iter().position(|l| va < l.vaddr + l.mem && l.vaddr < end) {
            bail!("sections #{j} and #{i} ({name}) overlap at {va:#x}");
        }
        loads.push(Load { vaddr: va, off, filesz: size, mem: end - va });
        if sections.insert(name.clone(), (va, size)).is_some() { twice.push(name); }
    }
    if let Some(n) = twice.iter().find(|n| matches!(n.as_str(), ".text" | ".rdata" | ".data")) { bail!("two {n} sections"); }
    for n in twice { sections.remove(&n); }
    Ok(Headers { base, size_of_image, loads, sections, pdata })
}

/// The exception directory's RUNTIME_FUNCTION entries {begin, end, unwind info} as (begins, ends),
/// sorted by begin. Two entries can have the same range (handlers the linker folded into one).
fn functions(raw: &[u8], h: &Headers) -> Result<(Vec<u32>, Vec<u32>)> {
    let (rva, size) = h.pdata;
    if size == 0 { bail!("no exception directory: the functions are read from it"); }
    if size % 12 != 0 { bail!("exception directory of {size:#x} bytes, not a multiple of 12"); }
    let Some(at) = va_to_off(&h.loads, rva, size) else { bail!("exception directory ({rva:#x}, {size:#x} bytes) is not in one section's file data") };
    let mut v = Vec::with_capacity(size as usize / 12);
    for (i, e) in raw[at..at + size as usize].chunks_exact(12).enumerate() {
        let (begin, end) = (u32le(e, 0), u32le(e, 4));
        if begin >= end || end as u64 > h.size_of_image { bail!("function #{i} of the exception directory: {begin:#x}..{end:#x} is no range in the image"); }
        v.push((begin, end));
    }
    v.sort_by_key(|p| p.0);   // the linker sorts them: stable, and quick on sorted input
    Ok(v.into_iter().unzip())
}

/// The build in `map` (is_pe).
pub(super) fn open(map: Mmap, threads: usize) -> Result<Pe> {
    let h = headers(&map)?;
    // text_bytes() and rodata_bytes() rely on a section's span being file data: headers checked it
    let get = |n: &str| h.sections.get(n).copied().ok_or_else(|| Error(format!("no {n} section")));
    let (text, rdata) = (get(".text")?, get(".rdata")?);
    let funcs = functions(&map, &h)?;
    Ok(Pe {
        map, base: h.base, size_of_image: h.size_of_image, loads: h.loads, sections: h.sections, text, rdata, funcs,
        rip: OnceLock::new(), got_calls: GotCalls { sites: Vec::new(), targets: Vec::new(), ops: Vec::new() }, pool: Pool::new(threads),
    })
}

impl Image for Pe {
    fn system(&self) -> &'static str { "win-x64" }
    fn base(&self) -> u64 { self.base }
    fn size_of_image(&self) -> u64 { self.size_of_image }
    fn section(&self, name: &str) -> Option<Span> { self.sections.get(name).copied() }
    fn text(&self) -> Span { self.text }
    fn rodata(&self) -> Span { self.rdata }
    fn rdata(&self) -> Span { self.rdata }
    fn got(&self) -> Span { (0, 0) }
    fn pool(&self) -> &Pool { &self.pool }
    fn bytes(&self, rva: u64, len: u64) -> Option<&[u8]> { va_to_off(&self.loads, rva, len).map(|o| &self.map[o..o + len as usize]) }
    /// phxpatch slices the file here, so past a section's file data it gives the next section's
    /// bytes; memory has zeros there, and so does this.
    fn read(&self, rva: u64, len: u64) -> std::borrow::Cow<'_, [u8]> { read_loads(&self.map, &self.loads, self.size_of_image, rva, len) }
    fn file_pieces(&self, rva: u64, len: u64) -> Vec<(u64, &[u8])> { pieces_of(&self.map, &self.loads, rva, len) }
    /// Windows builds write source paths as the finders give them.
    fn strings(&self, text: &str) -> Vec<u64> { find_all(self.rodata_bytes(), self.rdata.0, text.as_bytes()) }
    fn funcs(&self) -> Result<&(Vec<u32>, Vec<u32>)> { Ok(&self.funcs) }
    fn rip_index(&self) -> &(Vec<i64>, Vec<u32>) { self.pool.once(&self.rip, || rip_refs(&self.pool, self.text_bytes(), self.text)) }
    fn got_calls(&self) -> &GotCalls { &self.got_calls }
    fn got_target(&self, _site: u64) -> Option<u64> { None }
}
