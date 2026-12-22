//! Windows builds (pe.rs): a small synthetic x64 PE read as an image, then the same file broken one
//! field at a time. A broken file must give an error when it is opened, never a panic, there or in
//! the indexes, the disassembly and a whole scan.
use cinder_scan::dis::Dis;
use cinder_scan::finders;
use cinder_scan::image;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};

// Headers: the DOS header, the PE header at 0x80 with all 16 data directories, 5 section headers.
const PE: usize = 0x80;
const OPT: usize = PE + 24;
const OPT_SIZE: usize = 240;
const SECS: usize = OPT + OPT_SIZE;
/// The exception directory's entry.
const DIR_PDATA: usize = OPT + 112 + 3 * 8;
const BASE: u64 = 0x1_4000_0000;
const IMAGE: u32 = 0x6000;

// (name, RVA, virtual size, file offset, file size). The file has the sections closer together than
// memory does, so an RVA is never a file offset.
const TEXT: usize = 0;
const RDATA: usize = 1;
const DATA: usize = 2;
const PDATA: usize = 3;
const BSS: usize = 4;
const LAYOUT: [(&str, u32, u32, u32, u32); 5] = [
    (".text", 0x1000, 0x1f0, 0x400, 0x200), (".rdata", 0x2000, 0x180, 0x600, 0x200), (".data", 0x3000, 0x800, 0x800, 0x200),
    (".pdata", 0x4000, 48, 0xa00, 0x200), (".bss", 0x5000, 0x100, 0, 0)];
const END: usize = 0xc00;

struct F(Vec<u8>);

impl F {
    fn u16(&mut self, at: usize, v: u16) { self.0[at..at + 2].copy_from_slice(&v.to_le_bytes()); }
    fn u32(&mut self, at: usize, v: u32) { self.0[at..at + 4].copy_from_slice(&v.to_le_bytes()); }
    fn u64(&mut self, at: usize, v: u64) { self.0[at..at + 8].copy_from_slice(&v.to_le_bytes()); }
    /// Section i's header field at `off` (8: virtual size, 12: RVA, 16: file size, 20: file offset).
    fn sec(&mut self, i: usize, off: usize, v: u32) { self.u32(SECS + 40 * i + off, v); }
    fn name(&mut self, i: usize, n: &str) {
        self.0[SECS + 40 * i..][..8].fill(0);
        self.0[SECS + 40 * i..][..n.len()].copy_from_slice(n.as_bytes());
    }
    /// `b` at an RVA.
    fn at(&mut self, rva: u32, b: &[u8]) {
        let s = LAYOUT.iter().find(|s| rva >= s.1 && rva < s.1 + s.4).unwrap();
        self.0[(s.3 + rva - s.1) as usize..][..b.len()].copy_from_slice(b);
    }
    /// The i-th function table entry.
    fn func(&mut self, i: usize, begin: u32, end: u32) {
        self.at(0x4000 + 12 * i as u32, &[begin.to_le_bytes(), end.to_le_bytes(), 0x2100u32.to_le_bytes()].concat());
    }

    /// .text: 0x1000..0x1010 calls 0x1020; 0x1020..0x1030 is `lea rax, [Location]; ret` with a
    /// second entry for its cold part 0x1040..0x1050; 0x1030 is a leaf function without an entry.
    /// .rdata: a source path, its Location {ptr, len}, a pointer to 0x1020. .data: the same pointer.
    fn valid() -> F {
        let mut f = F(vec![0; END]);
        f.0[..2].copy_from_slice(b"MZ");
        f.u32(0x3c, PE as u32);
        f.0[PE..PE + 4].copy_from_slice(b"PE\0\0");
        f.u16(PE + 4, 0x8664);
        f.u16(PE + 6, LAYOUT.len() as u16);
        f.u16(PE + 20, OPT_SIZE as u16);
        f.u16(OPT, 0x20b);
        f.u64(OPT + 24, BASE);
        f.u32(OPT + 32, 0x1000);
        f.u32(OPT + 36, 0x200);
        f.u32(OPT + 56, IMAGE);
        f.u32(OPT + 108, 16);
        f.u32(DIR_PDATA, 0x4000);
        f.u32(DIR_PDATA + 4, 48);
        for (i, (n, va, vs, off, size)) in LAYOUT.into_iter().enumerate() {
            f.name(i, n);
            for (at, v) in [(8, vs), (12, va), (16, size), (20, off)] { f.sec(i, at, v); }
        }
        f.0[0x400..0x600].fill(0xcc);
        f.at(0x1000, &[0xe8, 0x1b, 0, 0, 0, 0xc3]);                       // call 0x1020; ret
        f.at(0x1020, &[0x48, 0x8d, 0x05, 0x19, 0x10, 0, 0, 0xc3]);        // lea rax, [rip + 0x1019] = 0x2040; ret
        f.at(0x1030, &[0x31, 0xc0, 0xc3]);                                // xor eax, eax; ret
        f.at(0x1040, &[0x48, 0x8b, 0x0d, 0xb9, 0x0f, 0, 0, 0xc3]);        // mov rcx, [rip + 0xfb9] = 0x2000; ret
        f.at(0x2000, b"demo/src\\gateway.rs hello hello");
        f.at(0x2040, &(BASE + 0x2000).to_le_bytes());
        f.at(0x2048, &19u64.to_le_bytes());
        f.at(0x2050, &(BASE + 0x1020).to_le_bytes());
        f.at(0x3000, &(BASE + 0x1020).to_le_bytes());
        // out of order, and one range twice (handlers the linker folded): both occur
        f.func(0, 0x1040, 0x1050);
        f.func(1, 0x1000, 0x1010);
        f.func(2, 0x1020, 0x1030);
        f.func(3, 0x1020, 0x1030);
        f
    }
}

/// `f` with `bytes` as a file, deleted when it returns.
fn with_file<T>(bytes: &[u8], f: impl FnOnce(&str) -> T) -> T {
    static N: AtomicUsize = AtomicUsize::new(0);
    let path = std::env::temp_dir().join(format!("cinder-scan-pe-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&path, bytes).unwrap();
    let r = catch_unwind(AssertUnwindSafe(|| f(path.to_str().unwrap())));
    let _ = std::fs::remove_file(&path);
    r.unwrap_or_else(|p| std::panic::resume_unwind(p))
}

/// What reading `bytes` gave: `Err` with the first error, or the panic's message.
#[derive(Debug, PartialEq)]
enum Outcome { Ok, Err(String), Panic(String) }

/// Opens the file, builds every index, disassembles each function and runs the whole scan with the
/// indexes built first. The scan's own errors count only when they are internal ones (a panic the
/// finders' guard caught).
fn probe(bytes: &[u8]) -> Outcome {
    let r = catch_unwind(AssertUnwindSafe(|| with_file(bytes, |path| -> Result<(), String> {
        let img = image::open(path, 2).map_err(|e| e.to_string())?;
        let (b, e) = img.funcs().map_err(|e| e.to_string())?;
        img.rip_index();
        img.strings("hello");
        for at in [0, img.text().0, img.size_of_image() - 1, img.size_of_image(), u32::MAX as u64, u64::MAX] {
            img.read(at, 16);
            img.byte(at);
            img.file_pieces(at, 16);
            let _ = img.func_of(at);
        }
        let found = finders::scan(&*img, None, true, &mut |_| {});
        if let Some((n, m)) = found.errors.iter().find(|e| e.1.contains("internal error")) { return Err(format!("{n}: {m}")); }
        let dis = Dis::new();
        for (s, e) in b.iter().zip(e) { dis.disasm(&*img, *s as u64, *e as u64).map_err(|e| e.to_string())?; }
        Ok(())
    })));
    match r {
        Ok(Ok(())) => Outcome::Ok,
        Ok(Err(m)) => Outcome::Err(m),
        Err(p) => Outcome::Panic(p.downcast_ref::<&str>().map(|s| s.to_string())
            .or_else(|| p.downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic".into())),
    }
}

type Case = (&'static str, Box<dyn Fn(&mut F)>, &'static str);

/// Each case breaks one thing in the valid file, which must give an error containing its text.
fn expect_errors(cases: Vec<Case>) {
    assert_eq!(probe(&F::valid().0), Outcome::Ok);
    let mut bad = Vec::new();
    for (name, change, want) in &cases {
        let mut f = F::valid();
        change(&mut f);
        match probe(&f.0) {
            Outcome::Err(m) if m.contains(want) => {}
            other => bad.push(format!("{name}: want an error with {want:?}, got {other:?}")),
        }
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

#[test]
fn a_pe_reads_as_its_image() {
    with_file(&F::valid().0, |path| {
        let img = image::open(path, 2).unwrap();
        assert_eq!((img.system(), img.base(), img.size_of_image()), ("win-x64", BASE, IMAGE as u64));
        assert_eq!((img.text(), img.rodata(), img.rdata(), img.got()), ((0x1000, 0x200), (0x2000, 0x200), (0x2000, 0x200), (0, 0)));
        assert_eq!((img.section(".data"), img.section(".idata")), (Some((0x3000, 0x200)), None));
        // bytes: only file data; read: zeros past it (never the next section's bytes), cut at the image's end
        assert_eq!(img.bytes(0x2000, 4), Some(&b"demo"[..]));
        assert_eq!((img.bytes(0x31fc, 8), img.bytes(0x5000, 1), img.bytes(0x1800, 1), img.bytes(u64::MAX, 2)), (None, None, None, None));
        assert_eq!(img.read(0x31fc, 8)[..], [0; 8]);
        assert_eq!(img.read(0x11fe, 4)[..], [0xcc, 0xcc, 0, 0]);
        assert_eq!((img.read(IMAGE as u64 - 2, 8).len(), img.read(IMAGE as u64 + 2, 8).len()), (2, 0));
        assert_eq!((img.byte(0x5000), img.byte(IMAGE as u64)), (Some(0), None));
        assert_eq!(img.file_pieces(0x1000, 0x2010).iter().map(|p| (p.0, p.1.len())).collect::<Vec<_>>(), [(0x1000, 0x200), (0x2000, 0x200), (0x3000, 0x10)]);
        // strings: a source path is searched as given
        assert_eq!(img.strings("src\\gateway.rs"), [0x2005]);
        assert_eq!(img.strings("src/gateway.rs"), [0u64; 0]);
        assert_eq!(img.strings("hello"), [0x2014, 0x201a]);
        assert_eq!(img.strings("").len(), 0x201, "as Python's find: every position and the end");
        assert_eq!((img.refs(0x2040), img.refs(0x2000), img.refs(0x2001)), (vec![0x1020], vec![0x1040], vec![]));
        assert!(img.got_calls().sites.is_empty() && img.got_target(0x1000).is_none());
        let ins = Dis::new().disasm(&*img, 0x1000, 0x1006).unwrap();
        assert_eq!(ins.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect::<Vec<_>>(), [("call", "0x1020"), ("ret", "")]);
        // pointers hold ImageBase + rva
        let s = finders::util::Scan::new(&*img);
        assert_eq!(s.pointers_to(0x1020), [0x2050, 0x3000], ".rdata, then .data");
        assert_eq!((s.qword_hits(0x1020), s.qword_hits(19)), (vec![], vec![0x2048]));
        assert_eq!(s.location_funcs_any("demo/src\\gateway.rs"), [0x1020].into());
        assert_eq!((s.call_sites(0x1020), s.call_sites(0x1030)), (vec![0x1000], vec![]));
        assert_eq!(s.head(0x1020), "488d0519100000c3cccccccccccccccc");
    });
}

/// Every .pdata entry is a function, as phxpatch has it: the parts of a split function are
/// functions of their own, and a leaf function (no entry) is none.
#[test]
fn functions_are_the_pdata_entries() {
    with_file(&F::valid().0, |path| {
        let img = image::open(path, 1).unwrap();
        assert_eq!(img.funcs().unwrap(), &(vec![0x1000, 0x1020, 0x1020, 0x1040], vec![0x1010, 0x1030, 0x1030, 0x1050]));
        let f = |rva| img.func_of(rva).map_err(|e| e.to_string());
        assert_eq!((f(0x1000), f(0x100f), f(0x1020), f(0x102f)), (Ok((0x1000, 0x1010)), Ok((0x1000, 0x1010)), Ok((0x1020, 0x1030)), Ok((0x1020, 0x1030))));
        assert_eq!(f(0x1044), Ok((0x1040, 0x1050)), "the split part alone");
        for rva in [0, 0xfff, 0x1010, 0x1030, 0x1050, 0x2000, u64::MAX] { assert_eq!(f(rva), Err(format!("no function covers {rva:#x}"))); }
    });
}

/// Cut short anywhere, the file is an error; so is one that only starts like a PE.
#[test]
fn a_truncated_pe_is_an_error() {
    for cut in (0..END).step_by(61).chain([1, 2, 63, 64, PE + 23, PE + 24, OPT + 111, SECS - 1, SECS, 0x400, 0xa30, END - 1]) {
        let mut f = F::valid();
        f.0.truncate(cut);
        assert!(matches!(probe(&f.0), Outcome::Err(_)), "{cut:#x} bytes: {:?}", probe(&f.0));
    }
}

/// Each byte of the headers and the function table changed: an error or a scan that ends, never a panic.
#[test]
fn a_header_byte_changed_never_panics() {
    let mut bad = Vec::new();
    for at in (0x3c..0x40).chain(PE..SECS + 40 * LAYOUT.len()).chain(0xa00..0xa30) {
        let mut f = F::valid();
        f.0[at] ^= 0xff;
        if let Outcome::Panic(m) = probe(&f.0) { bad.push(format!("byte {at:#x} = {:#x}: {m}", f.0[at])); }
    }
    assert!(bad.is_empty(), "\n{}", bad.join("\n"));
}

#[test]
fn malformed_headers_are_errors() {
    expect_errors(vec![
        ("pe header past the end", Box::new(|f| f.u32(0x3c, u32::MAX)), "PE header at offset 0xffffffff"),
        ("no PE signature", Box::new(|f| f.0[PE] = b'N'), "no PE signature"),
        ("x86", Box::new(|f| f.u16(PE + 4, 0x14c)), "not an x64 PE (machine 0x14c)"),
        ("arm64", Box::new(|f| f.u16(PE + 4, 0xaa64)), "Windows ARM64"),
        ("PE32", Box::new(|f| f.u16(OPT, 0x10b)), "not a PE32+"),
        ("short optional header", Box::new(|f| f.u16(PE + 20, 96)), "optional header of 96 bytes"),
        ("optional header past the end", Box::new(|f| f.u16(PE + 20, 0xffff)), "optional header at offset"),
        ("no sections", Box::new(|f| f.u16(PE + 6, 0)), "0 sections"),
        ("65535 sections", Box::new(|f| f.u16(PE + 6, 0xffff)), "65535 sections"),
        ("3 directories", Box::new(|f| f.u32(OPT + 108, 3)), "no exception directory"),
        ("base at the top", Box::new(|f| f.u64(OPT + 24, u64::MAX - 0xfff)), "address space"),
        ("image size 0", Box::new(|f| f.u32(OPT + 56, 0)), "runs past the image"),
    ]);
}

#[test]
fn malformed_sections_are_errors() {
    expect_errors(vec![
        ("data past the end", Box::new(|f| f.sec(RDATA, 16, 0x10_0000)), "section #1 (.rdata) at offset 0x600"),
        ("offset past the end", Box::new(|f| f.sec(RDATA, 20, 0xffff_fe00)), "runs past the end of the file"),
        ("offset not a sector", Box::new(|f| f.sec(RDATA, 20, 0x610)), "not a multiple of 512"),
        ("past the image", Box::new(|f| f.sec(BSS, 8, 0x1001)), "runs past the image"),
        ("size overflows", Box::new(|f| f.sec(BSS, 8, u32::MAX)), "runs past the image"),
        ("overlap", Box::new(|f| f.sec(RDATA, 12, 0x11ff)), "overlap"),
        ("file data over the next section", Box::new(|f| f.sec(RDATA, 12, 0x2f00)), "overlap"),
        ("no .text", Box::new(|f| f.name(TEXT, ".code")), "no .text section"),
        ("no .rdata", Box::new(|f| f.name(RDATA, ".rodata")), "no .rdata section"),
        ("two .rdata", Box::new(|f| f.name(BSS, ".rdata")), "two .rdata sections"),
    ]);
    // sections the finders do not ask for may share a name, and .data may be missing
    let mut f = F::valid();
    f.name(DATA, "x");
    f.name(BSS, "x");
    assert_eq!(probe(&f.0), Outcome::Ok);
}

#[test]
fn malformed_function_tables_are_errors() {
    expect_errors(vec![
        ("no table", Box::new(|f| f.u32(DIR_PDATA + 4, 0)), "no exception directory"),
        ("not whole entries", Box::new(|f| f.u32(DIR_PDATA + 4, 40)), "not a multiple of 12"),
        ("outside the sections", Box::new(|f| f.u32(DIR_PDATA, 0x10)), "not in one section's file data"),
        ("past its section", Box::new(|f| f.u32(DIR_PDATA + 4, 12 * 100)), "not in one section's file data"),
        ("huge", Box::new(|f| f.u32(DIR_PDATA + 4, u32::MAX / 12 * 12)), "not in one section's file data"),
        ("past its section's file data", Box::new(|f| f.sec(PDATA, 16, 0)), "not in one section's file data"),
        ("empty function", Box::new(|f| f.func(1, 0x1000, 0x1000)), "function #1 of the exception directory: 0x1000..0x1000"),
        ("backward function", Box::new(|f| f.func(2, 0x1030, 0x1020)), "function #2"),
        ("function past the image", Box::new(|f| f.func(0, 0x1040, IMAGE + 1)), "function #0"),
    ]);
}

/// A .text too short for the instructions the indexes look for gives empty indexes.
#[test]
fn a_tiny_text_gives_empty_indexes() {
    for n in 0..9 {
        let mut f = F::valid();
        f.sec(TEXT, 16, n);
        // the functions then lie outside .text's file data: disassembling one is an error
        let r = probe(&f.0);
        assert!(!matches!(r, Outcome::Panic(_)), ".text of {n} bytes: {r:?}");
    }
}
