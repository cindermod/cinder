//! A small made-up Windows x64 build for tests: functions one every 0x100 bytes, one block of
//! read-only data, and the function table.
#![allow(dead_code)] // each test file uses its part
use cinder_scan::image::{self, Image};
use std::sync::atomic::{AtomicUsize, Ordering};

pub const TEXT: u32 = 0x1000;
pub const RDATA: u32 = 0x3000;
pub const BASE: u64 = 0x1_4000_0000;

/// A build with these functions, one every 0x100 bytes from TEXT, and `strings` at RDATA. A leaf
/// function has no entry in the function table.
pub struct Build { code: Vec<u8>, table: Vec<u8>, rdata: Vec<u8>, n: u32 }

impl Build {
    pub fn new(rdata: &[u8]) -> Build { Build { code: vec![0xcc; 0x2000], table: Vec::new(), rdata: rdata.to_vec(), n: 0 } }

    /// Where the next function goes.
    pub fn next(&self) -> u32 { TEXT + 0x100 * self.n }

    pub fn leaf(&mut self, code: &[u8]) -> u64 {
        let at = self.next();
        self.code[(at - TEXT) as usize..][..code.len()].copy_from_slice(code);
        self.n += 1;
        at as u64
    }

    pub fn func(&mut self, code: &[u8]) -> u64 {
        let at = self.next();
        for v in [at, at + code.len() as u32, 0] { self.table.extend(v.to_le_bytes()); }
        self.leaf(code)
    }

    pub fn file(&self) -> Vec<u8> {
        let mut f = vec![0u8; 0x400];
        let put = |f: &mut Vec<u8>, at: usize, b: &[u8]| f[at..at + b.len()].copy_from_slice(b);
        put(&mut f, 0, b"MZ");
        put(&mut f, 0x3c, &0x80u32.to_le_bytes());
        put(&mut f, 0x80, b"PE\0\0\x64\x86\x03\0");
        put(&mut f, 0x80 + 20, &240u16.to_le_bytes());
        let opt = 0x80 + 24;
        put(&mut f, opt, &0x20bu16.to_le_bytes());
        put(&mut f, opt + 24, &BASE.to_le_bytes());
        put(&mut f, opt + 56, &0x6000u32.to_le_bytes());
        put(&mut f, opt + 108, &16u32.to_le_bytes());
        put(&mut f, opt + 112 + 24, &[0x5000u32.to_le_bytes(), (self.table.len() as u32).to_le_bytes()].concat());
        let mut data = Vec::new();
        for (i, (name, rva, b)) in [(".text", TEXT, &self.code), (".rdata", RDATA, &self.rdata), (".pdata", 0x5000, &self.table)].into_iter().enumerate() {
            let size = b.len().next_multiple_of(0x200);
            let h = opt + 240 + 40 * i;
            put(&mut f, h, name.as_bytes());
            put(&mut f, h + 8, &[size as u32, rva, size as u32, 0x400 + data.len() as u32].map(u32::to_le_bytes).concat());
            data.extend(b);
            data.resize(data.len().next_multiple_of(0x200), 0);
        }
        f.extend(data);
        f
    }

    /// The build as a file, deleted when `f` returns.
    pub fn with_file<T>(&self, f: impl FnOnce(&str) -> T) -> T {
        static N: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!("cinder-scan-build-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::write(&path, self.file()).unwrap();
        let r = f(path.to_str().unwrap());
        let _ = std::fs::remove_file(&path);
        r
    }

    pub fn open<T>(&self, f: impl FnOnce(&dyn Image) -> T) -> T { self.with_file(|path| f(&*image::open(path, 2).unwrap())) }
}

/// `lea rax, [rip + target]` at `at`.
pub fn lea(at: u64, target: u32) -> Vec<u8> { [&[0x48, 0x8d, 0x05][..], &((target as i64 - at as i64 - 7) as i32).to_le_bytes()].concat() }
