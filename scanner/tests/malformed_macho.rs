//! x86-64 Mach-Os (macho.rs): a small synthetic one reads as patcher/macho_x64.py reads it, thin
//! and fat, with both chained pointer formats; a malformed one is an error the scan reports, never
//! a panic and never an endless loop (malformed_elf.rs does the same for ELF).
use cinder_scan::dis::Dis;
use cinder_scan::finders;
use cinder_scan::image::{Elf, Image};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};

const BASE: u64 = 0x1_0000_0000;
// The image, by RVA; the file has the same layout up to __LINKEDIT, unless Spec::gap says otherwise.
const TEXT: usize = 0x1000; // f1 at 0x1000, f2 at 0x1010, up to 0x1100
const CSTR: usize = 0x1100;
const CONST: usize = 0x2000; // __DATA_CONST
const DATA: usize = 0x3000; // __DATA: file data, then 0x1000 of zero-fill, then __LINKEDIT
const PLAIN: u64 = 0x1234; // a qword that is in no chain

// The load commands' offsets.
const C_PAGEZERO: usize = 32;
const C_TEXT: usize = C_PAGEZERO + 72;
const C_CONST: usize = C_TEXT + 72 + 2 * 80;
const C_DATA: usize = C_CONST + 72 + 80;
const C_LINK: usize = C_DATA + 72 + 80;
const C_FSTARTS: usize = C_LINK + 72;
const C_FIXUPS: usize = C_FSTARTS + 16;
const C_END: usize = C_FIXUPS + 16;
// In a segment command: vmaddr, vmsize, fileoff, filesize, nsects. In a section: addr, size.
const VA: usize = 24;
const VS: usize = 32;
const FO: usize = 40;
const FS: usize = 48;
const NSECTS: usize = 64;
const S0: usize = 72;
const S1: usize = S0 + 80;

// __LINKEDIT: the function starts, then the fixups (header, starts of 5 segments, one record each
// for __DATA_CONST and __DATA).
const L_FIXUPS: usize = 16;
const L_STARTS: usize = L_FIXUPS + 28;
const L_CONST: usize = L_STARTS + 24;
const L_DATA: usize = L_CONST + 24;
const L_END: usize = L_DATA + 24;

struct F(Vec<u8>);

/// What `F::new` varies: the pointer format, how far __DATA_CONST and what follows lie past their
/// RVAs in the file, __DATA's file size.
#[derive(Clone, Copy)]
struct Spec { fmt: u16, gap: usize, data: usize }

const PLAIN_SPEC: Spec = Spec { fmt: 6, gap: 0, data: 0x1000 };

impl Spec {
    /// __LINKEDIT's file offset.
    fn link(&self) -> usize { DATA + self.gap + self.data }
}

impl F {
    fn put(&mut self, at: usize, b: &[u8]) { self.0[at..at + b.len()].copy_from_slice(b); }
    fn u16(&mut self, at: usize, v: u16) { self.put(at, &v.to_le_bytes()); }
    fn u32(&mut self, at: usize, v: u32) { self.put(at, &v.to_le_bytes()); }
    fn u64(&mut self, at: usize, v: u64) { self.put(at, &v.to_le_bytes()); }

    fn segment(&mut self, at: usize, name: &str, va: u64, vs: usize, fo: usize, fs: usize, sects: &[(&str, usize, usize)]) {
        self.u32(at, 0x19);
        self.u32(at + 4, (72 + 80 * sects.len()) as u32);
        self.put(at + 8, name.as_bytes());
        self.u64(at + VA, va);
        self.u64(at + VS, vs as u64);
        self.u64(at + FO, fo as u64);
        self.u64(at + FS, fs as u64);
        self.u32(at + NSECTS, sects.len() as u32);
        for (i, &(s, rva, size)) in sects.iter().enumerate() {
            let h = at + S0 + 80 * i;
            self.put(h, s.as_bytes());
            self.put(h + 16, name.as_bytes());
            self.u64(h + 32, BASE + rva as u64);
            self.u64(h + 40, size as u64);
        }
    }

    fn new(s: Spec) -> F {
        let link = s.link();
        let mut f = F(vec![0; link + L_END]);
        for (i, v) in [0xFEED_FACF, 0x0100_0007, 3, 2, 7, (C_END - 32) as u32].into_iter().enumerate() { f.u32(4 * i, v); }
        let (con, dat) = (CONST + s.gap, DATA + s.gap);
        f.segment(C_PAGEZERO, "__PAGEZERO", 0, BASE as usize, 0, 0, &[]);
        f.segment(C_TEXT, "__TEXT", BASE, 0x2000, 0, 0x2000, &[("__text", TEXT, 0x100), ("__cstring", CSTR, 0x20)]);
        f.segment(C_CONST, "__DATA_CONST", BASE + CONST as u64, 0x1000, con, 0x1000, &[("__const", CONST, 0x40)]);
        f.segment(C_DATA, "__DATA", BASE + DATA as u64, s.data + 0x1000, dat, s.data, &[("__data", DATA, 0x20)]);
        f.segment(C_LINK, "__LINKEDIT", BASE + (DATA + s.data + 0x1000) as u64, 0x1000, link, L_END, &[]);
        for (at, cmd, off, size) in [(C_FSTARTS, 0x26, link, 8), (C_FIXUPS, 0x8000_0034, link + L_FIXUPS, L_END - L_FIXUPS)] {
            for (i, v) in [cmd, 16, off as u32, size as u32].into_iter().enumerate() { f.u32(at + 4 * i, v); }
        }
        // f1: call f2; ret. f2: lea rax, [rip + "src/gateway.rs"]; ret
        f.put(TEXT, &[0xe8, 0x0b, 0, 0, 0, 0xc3]);
        f.put(TEXT + 0x10, &[0x48, 0x8d, 0x05, 0xe9, 0, 0, 0, 0xc3]);
        f.put(CSTR, b"src/gateway.rs\0hello\0");
        // in no section, but in .rodata's span: a string from __TEXT into __DATA_CONST
        f.put(CONST - 4, b"acro");
        f.put(con, b"ss-segs\0");
        for i in 0..s.gap / 8 { f.put(CONST + i * 8, b"hello\0\0\0"); } // not in the image
        // __DATA_CONST: a rebase to the string, one to f2, a bind; __DATA: a rebase to f2
        let to = |rva: usize| if s.fmt == 2 { BASE + rva as u64 } else { rva as u64 };
        f.u64(con + 8, to(CSTR) | 2 << 51);
        f.u64(con + 16, to(TEXT + 0x10) | 2 << 51);
        f.u64(con + 24, 1 << 63 | 3);
        f.u64(con + 32, PLAIN);
        f.u64(dat, to(TEXT + 0x10));
        // function starts: 0x1000, + 0x10, end
        f.put(link, &[0x80, 0x20, 0x10, 0]);
        f.u32(link + L_FIXUPS + 4, 28); // starts_offset
        f.u32(link + L_STARTS, 5);
        for (seg, at, rva, first) in [(2, L_CONST, CONST, 8), (3, L_DATA, DATA, 0)] {
            f.u32(link + L_STARTS + 4 + 4 * seg, (at - L_STARTS) as u32);
            f.starts(link + at, s.fmt, rva, &[first]);
        }
        f
    }

    /// A segment's record in the chained starts.
    fn starts(&mut self, at: usize, fmt: u16, rva: usize, pages: &[u16]) {
        self.u32(at, 22 + 2 * pages.len() as u32);
        self.u16(at + 4, 0x1000);
        self.u16(at + 6, fmt);
        self.u64(at + 8, rva as u64);
        self.u16(at + 20, pages.len() as u16);
        for (i, &p) in pages.iter().enumerate() { self.u16(at + 22 + 2 * i, p); }
    }

    fn valid() -> F { F::new(PLAIN_SPEC) }
}

/// The offset of the x86_64 slice in `fat`.
const SLICE: usize = 0x800;

/// A fat file: an arm64 slice (not a real one), then `thin`. `wide`: 64-bit offsets and sizes.
fn fat(thin: &[u8], wide: bool) -> Vec<u8> {
    let mut f = Vec::new();
    f.extend(if wide { 0xCAFE_BABFu32 } else { 0xCAFE_BABE }.to_be_bytes());
    f.extend(2u32.to_be_bytes());
    for (cpu, off, size) in [(0x0100_000Cu32, 0x400u64, 0x100u64), (0x0100_0007, SLICE as u64, thin.len() as u64)] {
        f.extend(cpu.to_be_bytes());
        f.extend(0u32.to_be_bytes());
        if wide { f.extend(off.to_be_bytes()); f.extend(size.to_be_bytes()); f.extend([0; 8]); }
        else { f.extend((off as u32).to_be_bytes()); f.extend((size as u32).to_be_bytes()); f.extend([0; 4]); }
    }
    f.resize(SLICE, 0);
    f.extend(thin);
    f
}

/// `f` with `bytes` as a file, deleted when it returns.
fn with_file<T>(bytes: &[u8], f: impl FnOnce(&str) -> T) -> T {
    static N: AtomicUsize = AtomicUsize::new(0);
    let path = std::env::temp_dir().join(format!("cinder-scan-macho-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    std::fs::write(&path, bytes).unwrap();
    let r = catch_unwind(AssertUnwindSafe(|| f(path.to_str().unwrap())));
    let _ = std::fs::remove_file(&path);
    r.unwrap_or_else(|p| std::panic::resume_unwind(p))
}

/// What reading `bytes` gave: `Err` with the first error, or the panic's message.
#[derive(Debug)]
#[allow(dead_code)] // the messages are read through Debug
enum Outcome { Ok, Err(String), Panic(String) }

/// Opens the file, builds every index, disassembles each function and runs the whole scan with the
/// indexes built first. The scan's own errors count only when they are internal ones (a panic the
/// finders' guard caught).
fn probe(bytes: &[u8]) -> Outcome {
    let r = catch_unwind(AssertUnwindSafe(|| with_file(bytes, |path| -> Result<(), String> {
        let img = Elf::open(path, 2).map_err(|e| e.to_string())?;
        let (b, e) = img.funcs().map_err(|e| e.to_string())?;
        img.rip_index();
        img.strings("hello");
        img.read(img.text.0, 16);
        let found = finders::scan(&img, None, true, &mut |_| {});
        if let Some((n, m)) = found.errors.iter().find(|e| e.1.contains("internal error")) { return Err(format!("{n}: {m}")); }
        let dis = Dis::new();
        for (s, e) in b.iter().zip(e) { dis.disasm(&img, *s as u64, *e as u64).map_err(|e| e.to_string())?; }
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
    assert!(matches!(probe(&F::valid().0), Outcome::Ok), "{:?}", probe(&F::valid().0));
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

/// The image every variant of the valid file must give.
fn check(name: &str, bytes: &[u8], spec: Spec) {
    with_file(bytes, |path| {
        let img = Elf::open(path, 2).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(img.system, "osx-x64", "{name}");
        assert_eq!(img.size_of_image, (DATA + spec.data + 0x2000) as u64, "{name}");
        assert_eq!((img.text, img.rodata, img.rdata), ((0x1000, 0x100), (0x1100, 0xf40), (0x1100, 0xf40)), "{name}");
        assert_eq!(img.sections[".data"], (DATA as u64, 0x20), "{name}");
        // rebases read as RVAs, the bind as 0, other data as it is
        let q = |rva: usize| img.u64_at(rva as u64);
        assert_eq!([8, 16, 24, 32].map(|o| q(CONST + o)), [Some(CSTR as u64), Some(0x1010), Some(0), Some(PLAIN)], "{name}");
        assert_eq!(q(DATA), Some(0x1010), "{name}");
        assert_eq!(img.read((DATA + spec.data) as u64, 8)[..], [0; 8], "{name}: zero-fill");
        // strings: in __TEXT, across the two segments, and only what the image holds
        assert_eq!(img.strings("src\\gateway.rs"), [CSTR as u64], "{name}");
        assert_eq!(img.strings("hello"), [CSTR as u64 + 15], "{name}");
        assert_eq!(img.strings("across-segs"), [CONST as u64 - 4], "{name}");
        assert_eq!(img.funcs().unwrap(), &(vec![0x1000, 0x1010], vec![0x1010, 0x1100]), "{name}");
        assert_eq!(img.refs(CSTR as u64), [0x1010], "{name}");
        let ins = Dis::new().disasm(&img, 0x1000, 0x1006).unwrap();
        assert_eq!(ins.iter().map(|x| (x.mnemonic.as_str(), x.op_str.as_str())).collect::<Vec<_>>(), [("call", "0x1010"), ("ret", "")], "{name}");
        assert!(img.got_calls().sites.is_empty() && img.got_target(0x1000).is_none(), "{name}");
        let s = finders::util::Scan::new(&img);
        assert_eq!(s.qword_hits(0x1010), [CONST as u64 + 16, DATA as u64], "{name}: pointers in .rdata, then .data");
    });
    assert!(matches!(probe(bytes), Outcome::Ok), "{name}: {:?}", probe(bytes));
}

/// Thin and fat (32- and 64-bit headers), both pointer formats, and a file whose segments do not
/// follow each other as in memory (read through a copy laid out like the image).
#[test]
fn a_mach_o_reads_as_its_image() {
    for fmt in [6, 2] {
        for gap in [0, 0x1000, 0x18] {
            let spec = Spec { fmt, gap, ..PLAIN_SPEC };
            let thin = F::new(spec).0;
            check(&format!("thin, format {fmt}, gap {gap:#x}"), &thin, spec);
            check(&format!("fat, format {fmt}, gap {gap:#x}"), &fat(&thin, false), spec);
            check(&format!("fat64, format {fmt}, gap {gap:#x}"), &fat(&thin, true), spec);
        }
    }
}

/// Two segments mapping the same file bytes: a rebase in one must not show in the other.
#[test]
fn segments_sharing_file_data_stay_apart() {
    let mut f = F::valid();
    f.u64(C_DATA + FO, CONST as u64); // __DATA maps __DATA_CONST's bytes
    f.u16(PLAIN_SPEC.link() + L_DATA + 22, 0xFFFF); // with no chain of its own
    with_file(&f.0, |path| {
        let img = Elf::open(path, 1).unwrap();
        assert_eq!(img.u64_at(CONST as u64 + 8), Some(CSTR as u64));
        assert_eq!(img.u64_at(DATA as u64 + 8), Some(CSTR as u64 | 2 << 51));
    });
}

#[test]
fn an_x86_64_slice_is_needed() {
    let thin = F::valid().0;
    let err = |b: &[u8]| match probe(b) { Outcome::Err(m) => m, o => panic!("{o:?}") };
    let swap = |at: usize, v: u32| { let mut b = fat(&thin, false); b[at..at + 4].copy_from_slice(&v.to_be_bytes()); b };
    assert!(err(&swap(8 + 20, 0x0100_000C)).contains("without an x86_64 slice"));
    assert!(err(&swap(4, 65)).contains("65 architectures"));
    assert!(err(&swap(4, 0)).contains("without an x86_64 slice"));
    assert!(err(&swap(8 + 20 + 8, 0xFFFF_FFF0)).contains("fat x86_64 slice"), "offset past the end");
    assert!(err(&swap(8 + 20 + 12, thin.len() as u32 + 1)).contains("fat x86_64 slice"), "size past the end");
    assert!(err(&swap(8 + 20 + 12, 16)).contains("Mach-O header"), "a slice shorter than a header");
    assert!(err(&swap(8 + 20 + 8, 0x400)).contains("not an x86-64 Mach-O"), "a slice that is no Mach-O");
    let mut wide = fat(&thin, true);
    wide[8 + 32 + 8..][..8].copy_from_slice(&(u64::MAX - 8).to_be_bytes());
    assert!(err(&wide).contains("fat x86_64 slice"), "an offset that overflows");
    for cut in [4, 7, 8, 20, 47] { assert!(err(&fat(&thin, false)[..cut]).contains("fat"), "cut at {cut}"); }
}

/// Cut short anywhere, the file is an error.
#[test]
fn a_truncated_mach_o_is_an_error() {
    let f = F::valid().0;
    let link = PLAIN_SPEC.link();
    for cut in [4, 31, 32, C_TEXT + 20, C_END - 1, TEXT, CONST + 8, DATA, link, link + 2, link + L_CONST, f.len() - 1] {
        let o = probe(&f[..cut]);
        assert!(matches!(&o, Outcome::Err(m) if m.contains("past the end of the file")), "cut at {cut:#x}: {o:?}");
    }
    // too short to say what it is: not a Mach-O, and not an ELF
    assert!(matches!(probe(&f[..3]), Outcome::Err(m) if m.contains("not an x86-64 ELF64")));
}

#[test]
fn bad_headers_are_errors() {
    const PAST: &str = "past the end of the file";
    expect_errors(vec![
        ("32-bit", Box::new(|f| f.u32(0, 0xFEED_FACE)), "not an x86-64 Mach-O"),
        ("arm64", Box::new(|f| f.u32(4, 0x0100_000C)), "not an x86-64 Mach-O"),
        ("ncmds-huge", Box::new(|f| f.u32(16, u32::MAX)), "load commands"),
        ("ncmds-one-more", Box::new(|f| f.u32(16, 8)), "load command #7"),
        ("sizeofcmds-huge", Box::new(|f| f.u32(20, u32::MAX)), PAST),
        ("sizeofcmds-short", Box::new(|f| f.u32(20, 100)), "load command #1"),
        ("cmdsize-0", Box::new(|f| f.u32(C_TEXT + 4, 0)), "size 0"),
        ("cmdsize-huge", Box::new(|f| f.u32(C_TEXT + 4, u32::MAX)), "load command #1"),
        ("segment-command-short", Box::new(|f| f.u32(C_FIXUPS, 0x19)), "load command #6"),
        ("nsects-huge", Box::new(|f| f.u32(C_TEXT + NSECTS, u32::MAX)), "4294967295 sections"),
        ("fileoff-past-eof", Box::new(|f| f.u64(C_TEXT + FO, 0x10_0000)), "segment __TEXT"),
        ("fileoff-overflows", Box::new(|f| f.u64(C_TEXT + FO, u64::MAX - 8)), "segment __TEXT"),
        ("filesize-past-eof", Box::new(|f| f.u64(C_DATA + FS, 0x10_0000)), "segment __DATA"),
        ("no-text-segment", Box::new(|f| f.put(C_TEXT + 8, b"__TEXX")), "no __TEXT segment"),
        ("no-text-section", Box::new(|f| f.put(C_TEXT + S0, b"__texx")), "no __TEXT,__text"),
        ("no-read-only-data", Box::new(|f| { f.put(C_TEXT + S1, b"__x"); f.put(C_CONST + S0, b"__x"); }), "no __TEXT,__const"),
        ("segment-below-text", Box::new(|f| f.u64(C_DATA + VA, BASE - 0x1000)), "below __TEXT"),
        ("segment-overflows", Box::new(|f| f.u64(C_DATA + VA, u64::MAX - 8)), "end of the address space"),
        ("image-far-longer-than-file", Box::new(|f| f.u64(C_DATA + VS, 0x1000_0000)), "span"),
        ("image-past-4-gib", Box::new(|f| f.u64(C_DATA + VS, 0x1_0000_0000)), "span"),
        ("image-empty", Box::new(|f| for c in [C_TEXT, C_CONST, C_DATA, C_LINK] { f.u64(c + VS, 0) }), "span 0x0 bytes"),
        ("section-past-the-image", Box::new(|f| f.u64(C_TEXT + S1 + 40, 0x10_0000)), "section __TEXT,__cstring"),
        ("section-size-overflows", Box::new(|f| f.u64(C_TEXT + S0 + 40, u64::MAX)), "section __TEXT,__text"),
        ("dyld-info-rebases", Box::new(|f| { f.u32(C_FIXUPS, 0x8000_0022); f.u32(C_FIXUPS + 12, 8); }), "only chained fixups"),
    ]);
}

#[test]
fn bad_function_starts_are_errors() {
    let link = PLAIN_SPEC.link();
    expect_errors(vec![
        ("no-command", Box::new(|f| f.u32(C_FSTARTS, 0x2A)), "no LC_FUNCTION_STARTS"),
        ("past-eof", Box::new(|f| f.u32(C_FSTARTS + 8, 0x10_0000)), "function starts"),
        ("size-past-eof", Box::new(|f| f.u32(C_FSTARTS + 12, u32::MAX)), "function starts"),
        ("uleb-too-long", Box::new(move |f| { f.put(link, &[0xFF; 12]); f.u32(C_FSTARTS + 12, 12); }), "ULEB128 too long"),
        ("none", Box::new(move |f| f.0[link] = 0), "no function starts"),
        ("none-in-text", Box::new(move |f| f.put(link, &[1, 0])), "no function starts"),
    ]);
    // distances whose sum passes 2^64 (each at most 70 bits long): past __text, so not functions
    let mut f = F::valid();
    f.put(link + 3, &[0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x7F, 0xFF, 0x7F]);
    f.u32(C_FSTARTS + 12, 15);
    f.u32(C_FIXUPS, 0x2A); // (they lie over the fixups)
    with_file(&f.0, |path| assert_eq!(Elf::open(path, 1).unwrap().funcs().unwrap(), &(vec![0x1000, 0x1010], vec![0x1010, 0x1100])));
}

#[test]
fn bad_fixups_are_errors() {
    let link = PLAIN_SPEC.link();
    expect_errors(vec![
        ("past-eof", Box::new(|f| f.u32(C_FIXUPS + 8, 0x10_0000)), "chained fixups"),
        ("size-past-eof", Box::new(|f| f.u32(C_FIXUPS + 12, u32::MAX)), "chained fixups"),
        ("too-short", Box::new(|f| f.u32(C_FIXUPS + 12, 27)), "chained fixups: header"),
        ("starts-past-the-end", Box::new(move |f| f.u32(link + L_FIXUPS + 4, u32::MAX)), "chained fixups: starts"),
        ("65-segments", Box::new(move |f| f.u32(link + L_STARTS, 65)), "65 segments"),
        ("segments-past-the-end", Box::new(move |f| f.u32(link + L_STARTS, 64)), "chained fixups: starts"),
        ("segment-past-the-end", Box::new(move |f| f.u32(link + L_STARTS + 12, u32::MAX)), "a segment's starts"),
        ("pages-past-the-end", Box::new(move |f| f.u16(link + L_DATA + 20, u16::MAX)), "a segment's pages"),
        ("format-arm64e", Box::new(move |f| f.u16(link + L_CONST + 6, 1)), "pointer format 1"),
        ("page-size", Box::new(move |f| f.u16(link + L_CONST + 4, 0x800)), "page size 0x800"),
        ("segment-elsewhere", Box::new(move |f| f.u64(link + L_CONST + 8, 0x2008)), "no segment starts"),
        ("several-chains-a-page", Box::new(move |f| f.u16(link + L_CONST + 22, 0x8001)), "several chains"),
        ("page-past-the-image", Box::new(move |f| f.u16(link + L_DATA + 22, 0x7000)), "a link at 0xa000"),
    ]);
    // a chain that runs from __DATA's file data into its zero-fill
    let mut f = F::valid();
    f.u16(link + L_DATA + 22, 0xFF0);
    f.u64(DATA + 0xFF0, 0xFFF << 51);
    assert!(matches!(probe(&f.0), Outcome::Err(m) if m.contains("not in the image's file data")));
    // a rebase to outside the image reads as 0, as Python reads it
    for fmt in [2, 6] {
        let mut f = F::new(Spec { fmt, ..PLAIN_SPEC });
        f.u64(DATA, if fmt == 2 { BASE - 8 } else { 0x10_0000 });
        with_file(&f.0, |path| assert_eq!(Elf::open(path, 1).unwrap().u64_at(DATA as u64), Some(0)));
    }
}

/// 64 segment records that all walk the same dense chain, page by page: an error once they pass
/// more links than the image has room for.
#[test]
fn chains_over_each_other_end() {
    let spec = Spec { data: 0x8_0000, ..PLAIN_SPEC };
    let mut f = F::new(spec);
    for at in (DATA..spec.link() - 8).step_by(4) { f.u32(at, 1 << 19); } // next: 4 bytes on
    let fx = f.0.len();
    f.0.resize(fx + 28 + 4 + 64 * 4 + 22 + 2 * 128, 0);
    f.u32(fx + 4, 28);
    f.u32(fx + 28, 64);
    for k in 0..64 { f.u32(fx + 32 + 4 * k, 4 + 64 * 4); }
    f.starts(fx + 32 + 64 * 4, 6, DATA, &[0; 128]);
    let size = (f.0.len() - fx) as u32;
    f.u32(C_FIXUPS + 8, fx as u32);
    f.u32(C_FIXUPS + 12, size);
    let o = probe(&f.0);
    assert!(matches!(&o, Outcome::Err(m) if m.contains("more links than the image has room for")), "{o:?}");
}

/// Seeded mutations of the headers, the link data and the pointers, thin and fat: each file reads
/// or is an error.
#[test]
fn mutated_files_never_panic() {
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut rnd = move |n: usize| { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; (seed >> 11) as usize % n };
    let link = PLAIN_SPEC.link();
    let mut hot: Vec<usize> = (0..C_END).chain(CONST..CONST + 0x28).chain(DATA..DATA + 8).chain(link..link + L_END).collect();
    let thin_hot = hot.len();
    hot.extend(0..48);   // for fat files: the fat header
    let (mut read, mut refused) = (0, 0);
    for i in 0..3000 {
        let is_fat = i % 4 == 0;
        let thin = F::new(Spec { fmt: if i % 2 == 0 { 6 } else { 2 }, ..PLAIN_SPEC }).0;
        let mut b = if is_fat { fat(&thin, i % 8 == 0) } else { thin };
        let mut changes = Vec::new();
        for _ in 0..1 + rnd(5) {
            let k = rnd(if is_fat { hot.len() } else { thin_hot });
            let at = hot[k] + if is_fat && k < thin_hot { SLICE } else { 0 };
            b[at] = match rnd(4) { 0 => 0, 1 => 0xFF, 2 => b[at] ^ 1 << rnd(8), _ => rnd(256) as u8 };
            changes.push((at, b[at]));
        }
        match probe(&b) {
            Outcome::Ok => read += 1,
            Outcome::Err(m) if m.contains("internal error") => panic!("file {i}, bytes {changes:x?}: {m}"),
            Outcome::Err(_) => refused += 1,
            Outcome::Panic(m) => panic!("file {i}, bytes {changes:x?}: {m}"),
        }
    }
    assert!(read > 300 && refused > 300, "{read} read, {refused} refused: the mutations test too little");
}
