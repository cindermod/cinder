//! A small synthetic x86-64 ELF for the integration tests (malformed_elf.rs breaks it field by
//! field; query.rs asks it questions): one function at 0x100 with a rip-relative lea of
//! "hello world" in .rodata and a call through the GOT, whose slot a relocation fills.
#![allow(dead_code)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

/// A file of its own with `bytes` in it, deleted at the end of its scope. Make it before the image
/// that is read from it: then the image goes first. Windows doesn't overwrite a file that is still
/// mapped, and may refuse to delete it.
pub struct TempFile(PathBuf);

impl TempFile {
    pub fn new(name: &str, bytes: &[u8]) -> TempFile {
        static N: AtomicUsize = AtomicUsize::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("cinder-scan-{}-{n}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        TempFile(path)
    }
    pub fn path(&self) -> &str { self.0.to_str().unwrap() }
}

impl Drop for TempFile {
    fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); }
}

// File layout (file offset = RVA: one PT_LOAD at offset 0, address 0).
pub const PH: usize = 0x40; // program headers, room for two
pub const TEXT: usize = 0x100; // one function, 0x100..0x120
pub const RODATA: usize = 0x200;
pub const EH_HDR: usize = 0x240;
pub const EH_FRAME: usize = 0x280;
pub const RELA: usize = 0x2c0;
pub const GOT: usize = 0x2e0;
pub const SHSTR: usize = 0x300;
pub const SH: usize = 0x380; // 8 section headers
pub const END: usize = SH + 8 * 64;

/// Section header indexes.
pub const S_TEXT: usize = 1;
pub const S_RODATA: usize = 2;
pub const S_EH_HDR: usize = 3;
pub const S_RELA: usize = 5;
pub const S_GOT: usize = 6;

pub struct F(pub Vec<u8>);

impl F {
    pub fn u16(&mut self, at: usize, v: u16) { self.0[at..at + 2].copy_from_slice(&v.to_le_bytes()); }
    pub fn u32(&mut self, at: usize, v: u32) { self.0[at..at + 4].copy_from_slice(&v.to_le_bytes()); }
    pub fn u64(&mut self, at: usize, v: u64) { self.0[at..at + 8].copy_from_slice(&v.to_le_bytes()); }
    pub fn i32(&mut self, at: usize, v: i32) { self.0[at..at + 4].copy_from_slice(&v.to_le_bytes()); }
    /// The i-th program header's field at `off` (8: p_offset, 16: p_vaddr, 32: p_filesz, 40: p_memsz).
    pub fn ph(&mut self, i: usize, off: usize, v: u64) { self.u64(PH + i * 56 + off, v); }
    /// The i-th section header's field at `off` (16: sh_addr, 24: sh_offset, 32: sh_size).
    pub fn sh(&mut self, i: usize, off: usize, v: u64) { self.u64(SH + i * 64 + off, v); }

    /// A small x86-64 ELF: .text with one function (a rip-relative lea of .rodata and a GOT call),
    /// .rodata, .eh_frame_hdr with its FDE, one R_X86_64_RELATIVE relocation filling the GOT slot.
    pub fn valid() -> F {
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

