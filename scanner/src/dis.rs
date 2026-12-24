//! Capstone disassembly with the same text phxpatch's finders match (capstone 5, Intel syntax,
//! no detail), and GOT calls/jumps shown as direct ones (`call 0x<target>`), as ElfImage.disasm does.
use crate::image::{Elf, Result};
use capstone::prelude::*;

#[derive(Clone, Debug, PartialEq)]
pub struct Ins {
    pub address: u64,
    pub size: u8,
    pub mnemonic: String,
    pub op_str: String,
}

pub struct Dis { cs: Capstone }

impl Dis {
    pub fn new() -> Dis {
        let cs = Capstone::new().x86().mode(arch::x86::ArchMode::Mode64).build().expect("capstone x86-64");
        Dis { cs }
    }

    /// Instructions from `beg` until `end` or the first byte capstone cannot decode.
    pub fn disasm(&self, img: &Elf, beg: u64, end: u64) -> Result<Vec<Ins>> {
        let len = end.checked_sub(beg).ok_or_else(|| crate::image::Error(format!("{beg:#x}..{end:#x} ends before it starts")))?;
        let code = img.bytes(beg, len).ok_or_else(|| crate::image::Error(format!("{beg:#x}..{end:#x} not in the file")))?;
        let insns = self.cs.disasm_all(code, beg).map_err(|e| crate::image::Error(format!("capstone: {e}")))?;
        Ok(insns.iter().map(|x| {
            let address = x.address();
            let mnemonic = x.mnemonic().unwrap_or("").to_string();
            let op_str = match img.got_target(address) {
                Some(t) => format!("{t:#x}"),
                None => x.op_str().unwrap_or("").to_string(),
            };
            Ins { address, size: x.len() as u8, mnemonic, op_str }
        }).collect())
    }
}

#[cfg(test)]
pub mod tests {
    use super::Ins;

    /// Instructions from "address mnemonic operands" lines.
    pub fn code(lines: &str) -> Vec<Ins> {
        lines.trim().lines().map(|l| {
            let mut p = l.trim().splitn(3, ' ');
            let address = u64::from_str_radix(p.next().unwrap(), 16).unwrap();
            Ins { address, size: 4, mnemonic: p.next().unwrap().into(), op_str: p.next().unwrap_or("").into() }
        }).collect()
    }
}
