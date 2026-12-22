//! Rust port of the Linux scan in patcher/phxpatch.py. The Python scan is the oracle: for every
//! Phoenix build both must write the same symbol map. It reads Linux builds (x86-64 ELF, image.rs)
//! and Intel Mac ones (x86-64 Mach-O, macho.rs), with the same finders.
pub mod check;
pub mod decls;
pub mod dis;
pub mod finders;
pub mod image;
pub mod pat;
pub mod query;
