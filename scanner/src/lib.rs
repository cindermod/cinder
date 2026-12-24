//! The Linux scan. tests/golden holds the maps it has to write. It reads Linux builds (x86-64 ELF,
//! image.rs) and Intel Mac ones (x86-64 Mach-O, macho.rs), with the same finders.
//!
//! It is a port of the Linux scan patcher/phxpatch.py had, which wrote those maps. The `_lx_...` and
//! `ElfImage` names in the comments and memo keys are that code's: `git log -S_lx_button_style --
//! patcher/phxpatch.py` finds it.
pub mod check;
pub mod decls;
pub mod dis;
pub mod finders;
pub mod image;
pub mod pat;
pub mod query;
