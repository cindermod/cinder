//! The Linux scan. tests/golden holds the maps it has to write.
//!
//! It is a port of the Linux scan patcher/phxpatch.py had, which wrote those maps. The `_lx_...` and
//! `ElfImage` names in the comments and memo keys are that code's: `git log -S_lx_button_style --
//! patcher/phxpatch.py` finds it.
pub mod dis;
pub mod finders;
pub mod image;
