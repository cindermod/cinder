//! Rust port of the Linux scan in patcher/phxpatch.py. The Python scan is the oracle: for every
//! Phoenix build both must write the same symbol map. It reads Linux builds (x86-64 ELF, image.rs)
//! and Intel Mac ones (x86-64 Mach-O, macho.rs), with the same finders, and Windows builds (x64 PE,
//! pe.rs), with finders/windows.rs and the patterns in patterns.rs: so far part of the symbols.
pub mod check;
pub mod decls;
pub mod dis;
pub mod finders;
pub mod image;
pub mod patterns;
pub mod query;
pub mod tables;
