//! An x86-64 Mach-O build of Phoenix (Intel Mac: Discord.app/Contents/MacOS/Discord) as an `Elf`,
//! so the finders run on it unchanged: it is the Linux build's Rust and SysV ABI. The rules are
//! patcher/macho_x64.py's (MachOX64Image). A child module of image.rs, so it can fill in `Elf`'s
//! private fields.
//!
//! An RVA is an offset from __TEXT's vmaddr, and a pointer reads as the RVA it points at: every
//! chained rebase is applied, a bind (another library's symbol) is 0. The names the finders use:
//!   - .text: __TEXT,__text;
//!   - .rodata and .rdata, one span here: from __TEXT,__const / __cstring to the end of
//!     __DATA_CONST,__const (Rust's strs, panic Locations and vtables);
//!   - .data: __DATA,__data.
//! Functions come from LC_FUNCTION_STARTS (one ends where the next starts). Phoenix's own functions
//! are called with call rel32 here (no -fno-plt), so there are no GOT calls.
//!
//! Every offset, size and count is checked against the file: a malformed one is an error.
use super::{bail, file_range, u16le, u32le, u64le, va_to_off, Elf, Error, GotCalls, Load, Pool, Result, Span, MAX_IMAGE};
use memmap2::MmapMut;
use std::collections::HashMap;
use std::sync::OnceLock;

const MH_MAGIC_64: u32 = 0xFEED_FACF;
const MH_MAGIC: u32 = 0xFEED_FACE;
const FAT_MAGIC: u32 = 0xCAFE_BABE; // stored big-endian, like the whole fat header
const FAT_MAGIC_64: u32 = 0xCAFE_BABF;
const CPU_TYPE_X86_64: u32 = 0x0100_0007;
const LC_SEGMENT_64: u32 = 0x19;
const LC_FUNCTION_STARTS: u32 = 0x26;
const LC_DYLD_CHAINED_FIXUPS: u32 = 0x8000_0034;
const LC_DYLD_INFO: u32 = 0x22;
const LC_DYLD_INFO_ONLY: u32 = 0x8000_0022;
/// The 64-bit chained pointer formats: a rebase's target is a vmaddr, or an offset from the image.
const PTR_64: u16 = 2;
const PTR_64_OFFSET: u16 = 6;
/// How much longer than its file an image may be (zero-fill).
const ZEROFILL: u64 = 64 << 20;

fn u32be(b: &[u8], at: usize) -> u32 { u32le(b, at).swap_bytes() }
fn u64be(b: &[u8], at: usize) -> u64 { u64le(b, at).swap_bytes() }

/// Whether the file starts like a Mach-O, thin or fat (of any CPU: `open` says what is wrong with it).
pub(super) fn is_macho(raw: &[u8]) -> bool {
    raw.len() >= 4 && (matches!(u32le(raw, 0), MH_MAGIC | MH_MAGIC_64) || matches!(u32be(raw, 0), FAT_MAGIC | FAT_MAGIC_64))
}

/// (offset, size) of the x86-64 Mach-O in the file: all of it, or a fat file's x86_64 slice.
fn x86_64_slice(raw: &[u8]) -> Result<(u64, u64)> {
    let magic = u32be(raw, 0);
    if !matches!(magic, FAT_MAGIC | FAT_MAGIC_64) { return Ok((0, raw.len() as u64)); }
    let n = u32be(file_range(raw, 4, 4, &|| "fat header".into())?, 0) as u64;
    if n > 64 { bail!("fat header: {n} architectures"); }
    let wide = magic == FAT_MAGIC_64;
    let each = if wide { 32 } else { 20 };
    for a in file_range(raw, 8, n * each, &|| format!("{n} fat architectures"))?.chunks_exact(each as usize) {
        if u32be(a, 0) != CPU_TYPE_X86_64 { continue; }
        let (off, size) = if wide { (u64be(a, 8), u64be(a, 16)) } else { (u32be(a, 8) as u64, u32be(a, 12) as u64) };
        file_range(raw, off, size, &|| "fat x86_64 slice".into())?;
        return Ok((off, size));
    }
    bail!("fat file without an x86_64 slice")
}

/// A segment with memory: its RVA, and the file data it maps (offset in the slice, length).
struct Seg { rva: u64, off: u64, len: u64 }

/// What the load commands say. Section and segment addresses are RVAs.
struct Headers {
    /// __TEXT's vmaddr.
    base: u64,
    /// The image's end.
    top: u64,
    segs: Vec<Seg>,
    /// "segment,section" -> span, each inside the image.
    secs: HashMap<String, Span>,
    /// (file offset, size) of the function starts and the chained fixups.
    fstarts: Option<Span>,
    fixups: Option<Span>,
}

fn headers(m: &[u8]) -> Result<Headers> {
    let h = file_range(m, 0, 32, &|| "Mach-O header".into())?;
    let (magic, cpu, ncmds, sizeofcmds) = (u32le(h, 0), u32le(h, 4), u32le(h, 16), u32le(h, 20));
    if magic != MH_MAGIC_64 || cpu != CPU_TYPE_X86_64 { bail!("not an x86-64 Mach-O (magic {magic:#x}, cpu {cpu:#x})"); }
    if ncmds > 4096 { bail!("{ncmds} load commands"); }
    let cmds = file_range(m, 32, sizeofcmds as u64, &|| format!("{ncmds} load commands"))?;
    let name = |b: &[u8]| String::from_utf8_lossy(b).trim_end_matches('\0').to_string();
    let (mut segs, mut secs, mut fstarts, mut fixups) = (Vec::new(), HashMap::new(), None, None);
    let mut at = 0u64;
    for i in 0..ncmds {
        let what = || format!("load command #{i}");
        let c = file_range(cmds, at, 8, &what)?;
        let (cmd, size) = (u32le(c, 0), u32le(c, 4) as u64);
        if size < 8 { bail!("load command #{i} ({cmd:#x}): size {size}"); }
        let c = file_range(cmds, at, size, &what)?;
        at += size;
        match cmd {
            LC_SEGMENT_64 => {
                file_range(c, 0, 72, &what)?;
                let n = name(&c[8..24]);
                let (va, vs, off, fs, nsects) = (u64le(c, 24), u64le(c, 32), u64le(c, 40), u64le(c, 48), u32le(c, 64) as u64);
                file_range(m, off, fs, &|| format!("segment {n}"))?;
                for s in file_range(c, 72, 80 * nsects, &|| format!("segment {n}: {nsects} sections"))?.chunks_exact(80) {
                    secs.insert(format!("{n},{}", name(&s[..16])), (u64le(s, 32), u64le(s, 40)));
                }
                segs.push((n, va, vs, off, fs));
            }
            LC_FUNCTION_STARTS | LC_DYLD_CHAINED_FIXUPS => {
                file_range(c, 0, 16, &what)?;
                let span = Some((u32le(c, 8) as u64, u32le(c, 12) as u64));
                if cmd == LC_FUNCTION_STARTS { fstarts = span } else { fixups = span }
            }
            LC_DYLD_INFO | LC_DYLD_INFO_ONLY => {
                file_range(c, 0, 16, &what)?;
                if u32le(c, 12) != 0 { bail!("LC_DYLD_INFO rebase opcodes: only chained fixups are decoded"); }
            }
            _ => {}
        }
    }
    let Some(base) = segs.iter().find(|s| s.0 == "__TEXT").map(|s| s.1) else { bail!("no __TEXT segment") };
    let mut top = 0u64;
    for (n, va, vs, _, _) in segs.iter().filter(|s| s.2 > 0) {
        let Some(end) = va.checked_add(*vs) else { bail!("segment {n} at {va:#x} + {vs:#x} bytes runs past the end of the address space") };
        if *va < base && n != "__PAGEZERO" { bail!("segment {n} at {va:#x} lies below __TEXT ({base:#x})"); }
        top = top.max(end.saturating_sub(base));
    }
    if top == 0 || top > m.len() as u64 + ZEROFILL { bail!("the segments span {top:#x} bytes from __TEXT, in a file of {:#x}", m.len()); }
    // every address in the image fits in the indexes' u32
    if top > MAX_IMAGE { bail!("the image is {top:#x} bytes long, past 4 GiB: cinder-scan keeps addresses in 32 bits"); }
    let segs = segs.into_iter().filter(|s| s.2 > 0 && s.0 != "__PAGEZERO")
        .map(|(_, va, vs, off, fs)| Seg { rva: va - base, off, len: fs.min(vs) }).collect();
    secs.retain(|_, s: &mut Span| s.0 >= base);
    for (n, s) in &mut secs {
        s.0 -= base;
        if s.0.checked_add(s.1).is_none_or(|end| end > top) { bail!("section {n} ({:#x}, {:#x} bytes) runs past the image ({top:#x})", s.0, s.1); }
    }
    Ok(Headers { base, top, segs, secs, fstarts, fixups })
}

/// The segments' file data as Loads, those that follow each other in the file as in memory joined
/// into one: .rodata runs from __TEXT into __DATA_CONST, and rodata_bytes() is one slice. `start`:
/// the slice's offset in the file. None when two overlap, in the file or in memory: one byte of the
/// file is then not one byte of the image.
fn runs(segs: &[Seg], start: u64) -> Option<Vec<Load>> {
    let mut by_off: Vec<&Seg> = segs.iter().filter(|s| s.len > 0).collect();
    by_off.sort_by_key(|s| s.off);
    if by_off.windows(2).any(|w| w[0].off + w[0].len > w[1].off) { return None; }
    let mut by_rva = by_off;
    by_rva.sort_by_key(|s| s.rva);
    let mut out: Vec<Load> = Vec::new();
    for s in by_rva {
        let off = start + s.off;
        match out.last_mut() {
            Some(l) if l.vaddr + l.filesz > s.rva => return None,
            Some(l) if l.vaddr + l.filesz == s.rva && l.off + l.filesz == off => { l.filesz += s.len; l.mem += s.len; }
            _ => out.push(Load { vaddr: s.rva, off, filesz: s.len, mem: s.len }),
        }
    }
    Some(out)
}

/// The image laid out as the loader maps it (each segment at its RVA, zeros elsewhere), and its one
/// Load: for a file whose layout is not its image's.
fn laid_out(m: &[u8], h: &Headers) -> Result<(MmapMut, Vec<Load>)> {
    let mut d = MmapMut::map_anon(h.top as usize).map_err(|e| Error(format!("{:#x} bytes for the image: {e}", h.top)))?;
    for s in &h.segs {
        d[s.rva as usize..(s.rva + s.len) as usize].copy_from_slice(&m[s.off as usize..(s.off + s.len) as usize]);
    }
    Ok((d, vec![Load { vaddr: 0, off: 0, filesz: h.top, mem: h.top }]))
}

/// The functions of .text: (starts, ends). LC_FUNCTION_STARTS holds ULEB128 distances, the first
/// from __TEXT, up to a 0.
fn functions(m: &[u8], fstarts: Option<Span>, text: Span) -> Result<(Vec<u32>, Vec<u32>)> {
    let Some((off, size)) = fstarts else { bail!("no LC_FUNCTION_STARTS") };
    let (mut starts, mut addr, mut cur, mut shift) = (Vec::new(), 0u128, 0u128, 0);
    for &b in file_range(m, off, size, &|| "function starts".into())? {
        cur |= ((b & 0x7F) as u128) << shift;
        if b & 0x80 != 0 {
            shift += 7;
            if shift > 63 { bail!("function starts: ULEB128 too long"); }
            continue;
        }
        if cur == 0 { break; }
        addr += cur;   // no overflow: at most 70 bits each, one per byte of the file
        // fits in u32: .text is in the image
        if (text.0 as u128..(text.0 + text.1) as u128).contains(&addr) { starts.push(addr as u32); }
        (cur, shift) = (0, 0);
    }
    if starts.is_empty() { bail!("no function starts in __text"); }
    let mut ends = starts[1..].to_vec();
    ends.push((text.0 + text.1) as u32);
    Ok((starts, ends))
}

/// Walks every chain of LC_DYLD_CHAINED_FIXUPS and writes each rebase's target RVA into `map` (0
/// for a bind, and for a target outside the image). `fx`: a copy of the fixups, which a bad chain
/// could otherwise write over.
fn apply_chained(map: &mut [u8], loads: &[Load], h: &Headers, fx: &[u8]) -> Result<()> {
    let get = |at: u64, len: u64, what: &str| file_range(fx, at, len, &|| format!("chained fixups: {what}"));
    let starts = u32le(get(0, 28, "header")?, 4) as u64;
    let count = u32le(get(starts, 4, "starts")?, 0) as u64;
    if count > 64 { bail!("chained fixups: {count} segments"); }
    let offs = get(starts + 4, 4 * count, "starts")?;
    // More links than the image has room for: chains that run over each other, time after time.
    let mut budget = h.top / 4 + 16;
    for k in 0..count {
        let so = u32le(offs, 4 * k as usize) as u64;
        if so == 0 { continue; }
        // size u32, page_size u16, pointer_format u16, segment_offset u64, max_valid_pointer u32, page_count u16
        let s = get(starts + so, 22, "a segment's starts")?;
        let (page, fmt, seg, pages) = (u16le(s, 4) as u64, u16le(s, 6), u64le(s, 8), u16le(s, 20) as u64);
        if !matches!(fmt, PTR_64 | PTR_64_OFFSET) { bail!("chained fixups: segment {k} has pointer format {fmt}, only 2 and 6 are decoded"); }
        if !matches!(page, 0x1000 | 0x4000) { bail!("chained fixups: segment {k} has page size {page:#x}"); }
        // segment_offset is the segment's place in memory, not in the file
        if !h.segs.iter().any(|s| s.rva == seg) { bail!("chained fixups: segment {k} is at {seg:#x}, where no segment starts"); }
        for (p, first) in get(starts + so + 22, 2 * pages, "a segment's pages")?.chunks_exact(2).enumerate() {
            let first = u16le(first, 0);
            if first == 0xFFFF { continue; }
            if first & 0x8000 != 0 { bail!("chained fixups: segment {k} has pages with several chains (32-bit formats)"); }
            let mut pos = seg + p as u64 * page + first as u64;
            loop {
                if budget == 0 { bail!("chained fixups: more links than the image has room for"); }
                budget -= 1;
                let Some(o) = va_to_off(loads, pos, 8) else { bail!("chained fixups: a link at {pos:#x} is not in the image's file data") };
                let v = u64le(map, o);
                let target = if fmt == PTR_64 { (v & 0xF_FFFF_FFFF).checked_sub(h.base) } else { Some(v & 0xF_FFFF_FFFF) };
                let rva = target.filter(|&t| v >> 63 == 0 && t < h.top).unwrap_or(0);
                map[o..o + 8].copy_from_slice(&rva.to_le_bytes());
                let next = (v >> 51) & 0xFFF;
                if next == 0 { break; }
                pos += 4 * next;
            }
        }
    }
    Ok(())
}

/// The image in `map`, a Mach-O file (is_macho). It is read in place, in the file's own mapping; a
/// file whose sections are not each one run of it is copied into an image of its own.
pub(super) fn open(mut map: MmapMut, threads: usize) -> Result<Elf> {
    let (start, size) = x86_64_slice(&map)?;
    let slice = start as usize..(start + size) as usize;
    let h = headers(&map[slice.clone()])?;
    let Some(&text) = h.secs.get("__TEXT,__text") else { bail!("no __TEXT,__text section") };
    let ro: Vec<Span> = ["__TEXT,__const", "__TEXT,__cstring", "__DATA_CONST,__const"].iter().filter_map(|n| h.secs.get(*n).copied()).collect();
    let (Some(lo), Some(hi)) = (ro.iter().map(|s| s.0).min(), ro.iter().map(|s| s.0 + s.1).max()) else {
        bail!("no __TEXT,__const, __TEXT,__cstring or __DATA_CONST,__const section")
    };
    let rodata = (lo, hi - lo);
    let data = h.secs.get("__DATA,__data").copied().unwrap_or((h.top, 0));
    // Both read as the file has them, before the rebases are written.
    let funcs = functions(&map[slice.clone()], h.fstarts, text)?;
    let fixups = match h.fixups {
        Some((off, size)) => Some(file_range(&map[slice.clone()], off, size, &|| "chained fixups".into())?.to_vec()),
        None => None,
    };
    // text_bytes() and rodata_bytes() rely on this.
    let whole = |loads: &Vec<Load>| {
        let one = |s: Span| va_to_off(loads, s.0, s.1).is_some();
        one(text) && one(rodata) && (data.1 == 0 || one(data))
    };
    let loads = match runs(&h.segs, start).filter(whole) {
        Some(l) => l,
        None => {
            let (image, l) = laid_out(&map[slice], &h)?;
            map = image;
            l
        }
    };
    if let Some(fx) = fixups { apply_chained(&mut map, &loads, &h, &fx)?; }
    let sections = HashMap::from([(".text".to_string(), text), (".rodata".to_string(), rodata), (".data".to_string(), data)]);
    Ok(Elf {
        system: "osx-x64", map, loads, size_of_image: h.top, sections, text, rodata, rdata: rodata, got: (0, 0),
        funcs: OnceLock::from(funcs), rip: OnceLock::new(),
        got_calls: OnceLock::from(GotCalls::none()), got_index: OnceLock::new(), strings: Default::default(),
        pool: Pool::new(threads),
    })
}
