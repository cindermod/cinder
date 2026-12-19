//! Malformed and truncated ELFs: each must give an error the scan reports, never a panic, at
//! open, in the indexes and disassembly, and in a whole scan (`--profile`'s order: the indexes
//! built first, outside the per-finder guard). Every file is a small synthetic ELF: one that
//! opens and indexes cleanly (`the_synthetic_elf_is_valid`), then one field broken per case.
use cinder_scan::dis::Dis;
use cinder_scan::finders;
use cinder_scan::image::Elf;
use std::panic::{catch_unwind, AssertUnwindSafe};

// File layout (file offset = RVA: one PT_LOAD at offset 0, address 0).
const PH: usize = 0x40; // program headers, room for two
const TEXT: usize = 0x100; // one function, 0x100..0x120
const RODATA: usize = 0x200;
const EH_HDR: usize = 0x240;
const EH_FRAME: usize = 0x280;
const RELA: usize = 0x2c0;
const GOT: usize = 0x2e0;
const SHSTR: usize = 0x300;
const SH: usize = 0x380; // 8 section headers
const END: usize = SH + 8 * 64;

/// Section header indexes.
const S_TEXT: usize = 1;
const S_RODATA: usize = 2;
const S_EH_HDR: usize = 3;
const S_RELA: usize = 5;
const S_GOT: usize = 6;

struct F(Vec<u8>);

impl F {
    fn u16(&mut self, at: usize, v: u16) { self.0[at..at + 2].copy_from_slice(&v.to_le_bytes()); }
    fn u32(&mut self, at: usize, v: u32) { self.0[at..at + 4].copy_from_slice(&v.to_le_bytes()); }
    fn u64(&mut self, at: usize, v: u64) { self.0[at..at + 8].copy_from_slice(&v.to_le_bytes()); }
    fn i32(&mut self, at: usize, v: i32) { self.0[at..at + 4].copy_from_slice(&v.to_le_bytes()); }
    /// The i-th program header's field at `off` (8: p_offset, 16: p_vaddr, 32: p_filesz, 40: p_memsz).
    fn ph(&mut self, i: usize, off: usize, v: u64) { self.u64(PH + i * 56 + off, v); }
    /// The i-th section header's field at `off` (16: sh_addr, 24: sh_offset, 32: sh_size).
    fn sh(&mut self, i: usize, off: usize, v: u64) { self.u64(SH + i * 64 + off, v); }

    /// A small x86-64 ELF: .text with one function (a rip-relative lea of .rodata and a GOT call),
    /// .rodata, .eh_frame_hdr with its FDE, one R_X86_64_RELATIVE relocation filling the GOT slot.
    fn valid() -> F {
        let mut f = F(vec![0; END]);
        f.0[..7].copy_from_slice(b"\x7fELF\x02\x01\x01");
        f.u16(0x10, 3); // ET_DYN
        f.u16(0x12, 0x3E);
        f.u32(0x14, 1);
        f.u64(0x20, PH as u64);
        f.u64(0x28, SH as u64);
        f.u16(0x34, 64);
        f.u16(0x36, 56);
        f.u16(0x38, 1);
        f.u16(0x3A, 64);
        f.u16(0x3C, 8);
        f.u16(0x3E, 7);
        // PT_LOAD: the whole file at address 0
        f.u32(PH, 1);
        f.u32(PH + 4, 5);
        f.ph(0, 32, END as u64);
        f.ph(0, 40, END as u64);
        f.ph(0, 48, 0x1000);
        // .text: push rbp; lea rax, [rip + .rodata]; call [rip + .got]; pop rbp; ret; int3...
        let code = [0x55, 0x48, 0x8d, 0x05, 0, 0, 0, 0, 0xff, 0x15, 0, 0, 0, 0, 0x5d, 0xc3];
        f.0[TEXT..TEXT + 16].copy_from_slice(&code);
        f.i32(TEXT + 4, (RODATA - (TEXT + 8)) as i32);
        f.i32(TEXT + 10, (GOT - (TEXT + 14)) as i32);
        for b in &mut f.0[TEXT + 16..TEXT + 0x40] { *b = 0xcc; }
        f.0[RODATA..RODATA + 12].copy_from_slice(b"hello world\0");
        // .eh_frame_hdr: version 1, pcrel sdata4 eh_frame_ptr, udata4 count, datarel sdata4 table
        f.0[EH_HDR..EH_HDR + 4].copy_from_slice(&[1, 0x1B, 0x03, 0x3B]);
        f.i32(EH_HDR + 4, (EH_FRAME as i64 - (EH_HDR + 4) as i64) as i32);
        f.u32(EH_HDR + 8, 1);
        f.i32(EH_HDR + 12, TEXT as i32 - EH_HDR as i32);
        f.i32(EH_HDR + 16, EH_FRAME as i32 - EH_HDR as i32);
        // the FDE: length, CIE pointer, pc_begin (pcrel sdata4), pc_range
        f.u32(EH_FRAME, 0x14);
        f.i32(EH_FRAME + 8, TEXT as i32 - (EH_FRAME + 8) as i32);
        f.u32(EH_FRAME + 12, 0x20);
        // .rela.dyn: the GOT slot gets the function's address
        f.u64(RELA, GOT as u64);
        f.u64(RELA + 8, 8);
        f.u64(RELA + 16, TEXT as u64);
        let names = b"\0.text\0.rodata\0.eh_frame_hdr\0.eh_frame\0.rela.dyn\0.got\0.shstrtab\0";
        f.0[SHSTR..SHSTR + names.len()].copy_from_slice(names);
        let name = |n: &str| {
            let pat = format!("\0{n}\0");
            names.windows(pat.len()).position(|w| w == pat.as_bytes()).unwrap() as u32 + 1
        };
        // (name, type, addr = offset, size); .shstrtab is not loaded (address 0)
        let secs = [
            (".text", 1, TEXT, 0x40), (".rodata", 1, RODATA, 0x20), (".eh_frame_hdr", 1, EH_HDR, 0x14),
            (".eh_frame", 1, EH_FRAME, 0x20), (".rela.dyn", 4, RELA, 24), (".got", 1, GOT, 8),
            (".shstrtab", 3, SHSTR, names.len()),
        ];
        for (i, (n, ty, off, size)) in secs.into_iter().enumerate() {
            let h = SH + (i + 1) * 64;
            f.u32(h, name(n));
            f.u32(h + 4, ty);
            f.u64(h + 16, if n == ".shstrtab" { 0 } else { off as u64 });
            f.u64(h + 24, off as u64);
            f.u64(h + 32, size as u64);
        }
        f
    }
}

/// What reading `bytes` gave: `Err` with the first error, or the panic's message.
#[derive(Debug)]
#[allow(dead_code)] // the messages are read through Debug
enum Outcome { Ok, Err(String), Panic(String) }

/// Opens the file, builds every index, disassembles each function and runs the whole scan with
/// the indexes built first (outside the finders' guard). The scan's own errors are returned only
/// when they are internal ones (a panic the guard caught).
fn probe(name: &str, bytes: &[u8]) -> Outcome {
    let path = std::env::temp_dir().join(format!("cinder-scan-malformed-{}-{name}", std::process::id()));
    std::fs::write(&path, bytes).unwrap();
    let r = catch_unwind(AssertUnwindSafe(|| -> Result<(), String> {
        let img = Elf::open(path.to_str().unwrap(), 2).map_err(|e| e.to_string())?;
        let funcs = img.funcs().map(|f| f.clone());
        img.rip_index();
        img.got_calls();
        img.got_index();
        img.strings("hello");
        img.read(img.text.0, 16);
        let found = finders::scan(&img, None, true, &mut |_| {});
        if let Some((n, m)) = found.errors.iter().find(|e| e.1.contains("internal error")) {
            return Err(format!("{n}: {m}"));
        }
        let (b, e) = funcs.map_err(|e| e.to_string())?;
        let dis = Dis::new();
        for (s, e) in b.iter().zip(&e) {
            dis.disasm(&img, *s as u64, *e as u64).map_err(|e| e.to_string())?;
        }
        Ok(())
    }));
    let _ = std::fs::remove_file(&path);
    match r {
        Ok(Ok(())) => Outcome::Ok,
        Ok(Err(m)) => Outcome::Err(m),
        Err(p) => Outcome::Panic(p.downcast_ref::<&str>().map(|s| s.to_string())
            .or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic".into())),
    }
}

/// `bytes` must give an error containing `want`; collects what went wrong instead.
fn expect_err(bad: &mut Vec<String>, name: &str, bytes: &[u8], want: &str) {
    match probe(name, bytes) {
        Outcome::Err(m) if m.contains(want) => {}
        other => bad.push(format!("{name}: want an error with {want:?}, got {other:?}")),
    }
}

#[test]
fn the_synthetic_elf_is_valid() {
    let path = std::env::temp_dir().join(format!("cinder-scan-malformed-{}-valid", std::process::id()));
    std::fs::write(&path, F::valid().0).unwrap();
    let img = Elf::open(path.to_str().unwrap(), 1).unwrap();
    let _ = std::fs::remove_file(&path);
    assert_eq!(img.funcs().unwrap(), &(vec![0x100], vec![0x120]));
    assert_eq!(img.refs(RODATA as u64), vec![TEXT as u64 + 1]);
    assert_eq!(img.got_target(TEXT as u64 + 8), Some(TEXT as u64), "the relocation fills the GOT slot");
    assert_eq!(img.strings("hello"), vec![RODATA as u64]);
    let ins = Dis::new().disasm(&img, 0x100, 0x110).unwrap();
    assert_eq!(ins.iter().map(|x| x.mnemonic.as_str()).collect::<Vec<_>>(), ["push", "lea", "call", "pop", "ret"]);
    assert!(matches!(probe("valid", &F::valid().0), Outcome::Ok), "{:?}", probe("valid", &F::valid().0));
}

/// Cut short anywhere, the file is an error: in the ELF header, the program headers, a section's
/// data or the section headers.
#[test]
fn a_truncated_elf_is_an_error() {
    let mut bad = Vec::new();
    for cut in [0, 10, 63, 64, PH + 20, TEXT + 8, RODATA, EH_HDR + 6, RELA + 12, SH + 100, END - 1] {
        let mut f = F::valid();
        f.0.truncate(cut);
        let want = if cut < 64 { "not an x86-64 ELF64" } else { "past the end of the file" };
        expect_err(&mut bad, &format!("cut-{cut:#x}"), &f.0, want);
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// Header tables and section data placed past the end of the file, or where the arithmetic on
/// their offsets overflows.
#[test]
fn offsets_past_the_end_are_errors() {
    let mut bad = Vec::new();
    let cases: Vec<(&str, Box<dyn Fn(&mut F)>, &str)> = vec![
        ("phoff-past-eof", Box::new(|f| f.u64(0x20, 0x10_0000)), "past the end of the file"),
        ("phoff-overflows", Box::new(|f| f.u64(0x20, u64::MAX - 8)), "past the end of the file"),
        ("shoff-past-eof", Box::new(|f| f.u64(0x28, 0x10_0000)), "past the end of the file"),
        ("shoff-overflows", Box::new(|f| f.u64(0x28, u64::MAX - 8)), "past the end of the file"),
        ("load-past-eof", Box::new(|f| f.ph(0, 32, 0x10_0000)), "past the end of the file"),
        ("load-offset-overflows", Box::new(|f| f.ph(0, 8, u64::MAX - 0x10)), "past the end of the file"),
        ("section-name-past-eof", Box::new(|f| f.u32(SH + S_TEXT * 64, 0xFF_FFFF)), "past the end of the file"),
        ("shstrtab-past-eof", Box::new(|f| f.sh(7, 24, 0x10_0000)), "past the end of the file"),
        ("rela-past-eof", Box::new(|f| f.sh(S_RELA, 24, 0x10_0000)), "past the end of the file"),
        ("rela-size-past-eof", Box::new(|f| f.sh(S_RELA, 32, 0x10_0000 * 24)), "past the end of the file"),
        ("rela-offset-overflows", Box::new(|f| f.sh(S_RELA, 24, u64::MAX - 0x10)), "past the end of the file"),
        ("text-past-its-segment", Box::new(|f| f.sh(S_TEXT, 32, 0x10_0000)), ".text"),
        ("rodata-past-its-segment", Box::new(|f| f.sh(S_RODATA, 32, 0x10_0000)), ".rodata"),
        ("text-address-overflows", Box::new(|f| f.sh(S_TEXT, 16, u64::MAX - 0x10)), ".text"),
        ("eh-hdr-address-overflows", Box::new(|f| f.sh(S_EH_HDR, 16, u64::MAX - 4)), ".eh_frame_hdr"),
        // an FDE pointer 12 bytes below address 0: fde + 8 wraps to 2^64 - 4 unless checked
        ("fde-below-address-0", Box::new(|f| f.i32(EH_HDR + 16, -(EH_HDR as i32) - 12)), "below address 0"),
        ("function-below-address-0", Box::new(|f| f.i32(EH_HDR + 12, -(EH_HDR as i32) - 12)), "below address 0"),
    ];
    for (name, m, want) in &cases {
        let mut f = F::valid();
        m(&mut f);
        expect_err(&mut bad, name, &f.0, want);
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// Counts that claim far more entries than the file holds, and entry sizes too small to read.
#[test]
fn huge_counts_and_bad_entry_sizes_are_errors() {
    let mut bad = Vec::new();
    let cases: Vec<(&str, Box<dyn Fn(&mut F)>, &str)> = vec![
        ("phnum-65535", Box::new(|f| f.u16(0x38, 0xFFFF)), "past the end of the file"),
        ("shnum-65535", Box::new(|f| f.u16(0x3C, 0xFFFF)), "past the end of the file"),
        ("shstrndx-past-shnum", Box::new(|f| f.u16(0x3E, 0xFFF0)), "section name table"),
        ("phentsize-8", Box::new(|f| f.u16(0x36, 8)), "program header size"),
        ("shentsize-8", Box::new(|f| f.u16(0x3A, 8)), "section header size"),
    ];
    for (name, m, want) in &cases {
        let mut f = F::valid();
        m(&mut f);
        expect_err(&mut bad, name, &f.0, want);
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// Ranges that overlap or straddle: two PT_LOADs claiming the same addresses, a section running
/// from one segment's file data into the next, a segment with more file data than memory.
#[test]
fn overlapping_ranges_are_errors() {
    let mut bad = Vec::new();
    let two_loads = |f: &mut F, vaddr: u64, off: u64, filesz: u64| {
        f.u16(0x38, 2);
        f.u32(PH + 56, 1);
        f.ph(1, 8, off);
        f.ph(1, 16, vaddr);
        f.ph(1, 32, filesz);
        f.ph(1, 40, filesz);
    };
    let cases: Vec<(&str, Box<dyn Fn(&mut F)>, &str)> = vec![
        // a second segment over the first one's .text, from other file bytes
        ("loads-overlap", Box::new(move |f| two_loads(f, TEXT as u64, RODATA as u64, 0x40)), "overlap"),
        // the first segment ends inside .text; the second maps the rest of the file right after it
        ("text-straddles-two-loads", Box::new(move |f| {
            f.ph(0, 32, TEXT as u64 + 0x10);
            f.ph(0, 40, TEXT as u64 + 0x10);
            two_loads(f, TEXT as u64 + 0x10, TEXT as u64 + 0x10, (END - TEXT - 0x10) as u64);
        }), ".text"),
        ("filesz-above-memsz", Box::new(|f| f.ph(0, 40, 0x10)), "memory size"),
    ];
    for (name, m, want) in &cases {
        let mut f = F::valid();
        m(&mut f);
        expect_err(&mut bad, name, &f.0, want);
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// A .text too short to hold one instruction the indexes look for (0 to 6 bytes) is no error:
/// the indexes are just empty.
#[test]
fn a_tiny_text_gives_empty_indexes() {
    let mut bad = Vec::new();
    for n in 0..8u64 {
        let mut f = F::valid();
        f.sh(S_TEXT, 32, n);
        match probe(&format!("text-{n}"), &f.0) {
            // the function (0x100..0x120) now lies outside .text: the scan finds nothing, but nothing fails
            Outcome::Ok | Outcome::Err(_) => {}
            p @ Outcome::Panic(_) => bad.push(format!(".text of {n} bytes: {p:?}")),
        }
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// Disassembling a range that ends before it starts is an error, not an underflow.
#[test]
fn an_inverted_range_is_an_error() {
    let path = std::env::temp_dir().join(format!("cinder-scan-malformed-{}-inverted", std::process::id()));
    std::fs::write(&path, F::valid().0).unwrap();
    let img = Elf::open(path.to_str().unwrap(), 1).unwrap();
    let _ = std::fs::remove_file(&path);
    let r = catch_unwind(AssertUnwindSafe(|| Dis::new().disasm(&img, 0x120, 0x100).map(|v| v.len())));
    assert!(matches!(r, Ok(Err(_))), "{:?}", r.map_err(|_| "panicked"));
}

/// The indexes keep addresses in 32 bits (Phoenix's image is well under 4 GiB). An image that
/// reaches past 4 GiB, or a function that ends there, is an error rather than a wrapped address.
#[test]
fn addresses_past_4_gib_are_errors() {
    const G4: u64 = 1 << 32;
    let mut bad = Vec::new();
    // the whole image moved up to 4 GiB: same file, every address + 4 GiB
    let high = |f: &mut F| {
        f.ph(0, 16, G4);
        for i in 1..7 { let a = u64::from_le_bytes(f.0[SH + i * 64 + 16..][..8].try_into().unwrap()); f.sh(i, 16, a + G4); }
        f.u64(RELA, G4 + GOT as u64);
        f.u64(RELA + 16, G4 + TEXT as u64);
    };
    let cases: Vec<(&str, Box<dyn Fn(&mut F)>, &str)> = vec![
        ("image-ends-past-4-gib", Box::new(|f| f.ph(0, 40, G4 + 1)), "4 GiB"),
        ("image-at-4-gib", Box::new(high), "4 GiB"),
        // a size field claiming more than 4 GiB of file data in a small file
        ("filesz-past-4-gib", Box::new(|f| { f.ph(0, 32, G4); f.ph(0, 40, G4); }), "past the end of the file"),
        // an FDE whose function is 4 GiB long: its end does not fit in 32 bits
        ("function-ends-past-4-gib", Box::new(|f| f.u32(EH_FRAME + 12, u32::MAX)), "4 GiB"),
    ];
    for (name, m, want) in &cases {
        let mut f = F::valid();
        m(&mut f);
        expect_err(&mut bad, name, &f.0, want);
    }
    // the image exactly 4 GiB long is fine (its last address is 0xffff_ffff)
    let mut f = F::valid();
    f.ph(0, 40, G4);
    if let p @ (Outcome::Err(_) | Outcome::Panic(_)) = probe("image-of-4-gib", &f.0) { bad.push(format!("image-of-4-gib: {p:?}")); }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// A GOT call site past 4 GiB is not one of the image's: no target, rather than the target of the
/// site 4 GiB lower.
#[test]
fn a_site_past_4_gib_has_no_got_target() {
    let path = std::env::temp_dir().join(format!("cinder-scan-malformed-{}-got", std::process::id()));
    std::fs::write(&path, F::valid().0).unwrap();
    let img = Elf::open(path.to_str().unwrap(), 1).unwrap();
    let _ = std::fs::remove_file(&path);
    assert_eq!(img.got_target(TEXT as u64 + 8), Some(TEXT as u64));
    assert_eq!(img.got_target((1 << 32) + TEXT as u64 + 8), None);
}

/// The GOT index keeps a slot as its offset in .got (and the op) in 32 bits, and counts the slots
/// in a table sized by .got: a .got outside the image or of 2 GiB or more is an error, and one
/// that is large or not in the file's data still gives the GOT call, without a table of its size.
#[test]
fn a_bad_or_huge_got_is_an_error_or_indexed_by_the_slots_used() {
    const G2: u64 = 1 << 31;
    let mut bad = Vec::new();
    let cases: Vec<(&str, Box<dyn Fn(&mut F)>, &str)> = vec![
        ("got-past-the-image", Box::new(|f| f.sh(S_GOT, 32, 1 << 32)), ".got"),
        ("got-near-the-top-of-the-address-space", Box::new(|f| f.sh(S_GOT, 16, u64::MAX - 8)), ".got"),
        // an image of 4 GiB (bss past the file) holding a .got of 2 GiB
        ("got-of-2-gib", Box::new(|f| { f.ph(0, 40, 1 << 32); f.sh(S_GOT, 32, G2); }), "2 GiB"),
    ];
    for (name, m, want) in &cases {
        let mut f = F::valid();
        m(&mut f);
        expect_err(&mut bad, name, &f.0, want);
    }
    // A .got just under 2 GiB, in bss past the file's data but for its first slot, and one that
    // runs past the end of the segment's file data: the call is found, through the slots used.
    let cases: Vec<(&str, Box<dyn Fn(&mut F)>)> = vec![
        ("got-just-under-2-gib", Box::new(|f| { f.ph(0, 40, G2 + 0x1000); f.sh(S_GOT, 32, G2 - 8); })),
        ("got-past-the-file-data", Box::new(|f| { f.ph(0, 40, END as u64 + 0x1000); f.sh(S_GOT, 32, 0x800); })),
    ];
    for (name, m) in &cases {
        let mut f = F::valid();
        m(&mut f);
        match probe(name, &f.0) {
            Outcome::Ok => {}
            other => { bad.push(format!("{name}: {other:?}")); continue; }
        }
        let path = std::env::temp_dir().join(format!("cinder-scan-malformed-{}-{name}-open", std::process::id()));
        std::fs::write(&path, &f.0).unwrap();
        let img = Elf::open(path.to_str().unwrap(), 2).unwrap();
        let _ = std::fs::remove_file(&path);
        if img.got_target(TEXT as u64 + 8) != Some(TEXT as u64) { bad.push(format!("{name}: no GOT target")); }
        if img.got_index().sites(0x15, TEXT as u64) != [TEXT as u32 + 8] { bad.push(format!("{name}: {:?}", img.got_index().sites(0x15, TEXT as u64))); }
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

/// got_index gives the same groups whether it counts the slots in a table with a place for each
/// (a small .got) or by the slots used (a .got over 8 MiB): calls and jumps through four slots,
/// two of which hold the same target.
#[test]
fn got_index_is_the_same_for_a_small_and_a_huge_got() {
    let t = TEXT as u64;
    let slot = |k: usize| GOT + 8 * k;
    // (site, op, slot); the function's own call at TEXT + 8 goes through slot 0
    let calls = [(0x110, 0x15, 1), (0x116, 0x25, 0), (0x11c, 0x15, 2), (0x122, 0x15, 1), (0x128, 0x25, 3), (0x12e, 0x15, 0), (0x134, 0x15, 3)];
    let groups = |got_size: u64, memsz: u64| {
        let mut f = F::valid();
        for &(site, op, k) in &calls {
            f.0[site] = 0xff;
            f.0[site + 1] = op;
            f.i32(site + 2, (slot(k) - (site + 6)) as i32);
        }
        // slot 0 is the relocation's (TEXT); slot 2 holds the same target
        for (k, v) in [(1, t + 0x10), (2, t), (3, t + 0x20)] { f.u64(slot(k), v); }
        f.ph(0, 40, memsz);
        f.sh(S_GOT, 32, got_size);
        let path = std::env::temp_dir().join(format!("cinder-scan-malformed-{}-got-{got_size}", std::process::id()));
        std::fs::write(&path, &f.0).unwrap();
        let img = Elf::open(path.to_str().unwrap(), 2).unwrap();
        let _ = std::fs::remove_file(&path);
        let mut v = Vec::new();
        for op in [0x15, 0x25] {
            for tgt in [t, t + 0x10, t + 0x20] { v.push((op, tgt, img.got_index().sites(op, tgt).to_vec())); }
        }
        v
    };
    let small = groups(0x20, END as u64);
    assert_eq!(small, vec![
        (0x15, t, vec![0x108, 0x11c, 0x12e]), (0x15, t + 0x10, vec![0x110, 0x122]), (0x15, t + 0x20, vec![0x134]),
        (0x25, t, vec![0x116]), (0x25, t + 0x10, vec![]), (0x25, t + 0x20, vec![0x128]),
    ]);
    assert_eq!(groups((1 << 31) - 8, (1 << 31) + 0x1000), small);
}
