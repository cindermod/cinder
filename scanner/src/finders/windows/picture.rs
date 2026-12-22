//! Ports `_render_image_shift` and `_check_paint_image` (phxpatch.py): the runtime builds the
//! RenderImage it hands to Window::paint_image itself (runtime/core/inline_icons.cpp), so that symbol
//! counts only where paint_image reads one as Cinder lays it out.
use crate::dis::Ins;
use crate::finders::util::{esc, parse_int, rmatch, rsearch, Scan, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};

/// `_render_image_shift`: how far RenderImage's fields sit past where Cinder first built them: 0, or 8
/// where it has a new first field, an Arc of nothing (2.0.101989). Read from RenderImage::new, which
/// Phoenix inlines in a few places; they must all agree.
pub fn shift(s: &Scan) -> R<u64> {
    let r = s.memo("_render_image_shift", || {
        let (mut shifts, mut arc) = (BTreeSet::new(), false);
        for sh in [0u64, 8] {
            // mov dword ptr [R + 0x138 + S], 1.0
            for (at, _) in s.match_code(&format!(r"[\x40-\x4f]?\xc7[\x80-\x87]{}\x00\x00\x80\x3f", esc(&(0x138 + sh as u32).to_le_bytes()))) {
                let ins = s.disasm(at - 0x48, at + 0xa0)?;
                let Some(k) = ins.iter().position(|x| x.address == at) else { continue };
                let Some(reg) = rmatch(r"dword ptr \[(r\w+) \+ ", &ins[k].op_str).map(|m| m[1].to_string()) else { continue };
                let after = &ins[k.saturating_sub(2)..ins.len().min(k + 20)];
                let stores = |size: &str, off: u64, value: &str| { let p = format!("{size} ptr [{reg} + {:#x}], {value}", off + sh); after.iter().any(|x| x.op_str.starts_with(&p)) };
                if !(stores("qword", 0xf0, "") && stores("byte", 0x50, "2") && stores("dword", 0xe4, "0xffffffff")
                    && [0xf8, 0x108, 0x118, 0x128].iter().all(|&o| stores("xmmword", o, ""))) { continue; }
                let first: BTreeSet<&str> = after.iter().filter_map(|x| x.op_str.strip_prefix(&format!("qword ptr [{reg}], "))).collect();
                if first != BTreeSet::from([if sh == 0 { "0" } else { "rax" }]) { miss!("render image: the constructor at {at:#x} starts the image with {first:?}"); }
                arc |= sh != 0 && makes_empty_arc(&ins[..k]);
                shifts.insert(sh);
            }
        }
        if shifts.len() != 1 { miss!("render image: constructors with shifts {shifts:?}"); }
        let sh = shifts.pop_first().unwrap();
        if sh != 0 && !arc { miss!("render image: no constructor shows the first field to be an Arc of nothing"); }
        Ok(sh)
    })?;
    Ok(*r)
}

/// `mov ecx, 0x10; mov edx, 8; call alloc`, then both counts set to 1.
fn makes_empty_arc(ins: &[Ins]) -> bool {
    let is = |x: &Ins, m: &str, o: &str| x.mnemonic == m && x.op_str == o;
    ins.windows(4).enumerate().any(|(i, w)| {
        let rest = &ins[i + 3..];
        is(&w[0], "mov", "ecx, 0x10") && is(&w[1], "mov", "edx, 8") && w[2].mnemonic == "call"
            && rest.iter().any(|x| is(x, "mov", "qword ptr [rax], 1")) && rest.iter().any(|x| is(x, "mov", "qword ptr [rax + 8], 1"))
    })
}

/// `_check_paint_image`: paint_image reads the ImageId, the frame count and the Frame where Cinder
/// puts them.
pub fn check(s: &Scan, f: u64) -> R<()> {
    let sh = shift(s)?;
    let mut read: BTreeMap<String, BTreeSet<(String, u64)>> = BTreeMap::new();
    for x in s.lx_body(f, None)? {
        if !matches!(x.mnemonic.as_str(), "mov" | "movzx" | "movss") { continue; }
        let Some(m) = rsearch(r"(dword|byte|qword) ptr \[(r\w+) \+ (0x[0-9a-f]+)\]", &x.op_str) else { continue };
        if !x.op_str.starts_with(&m[1]) { read.entry(m[2].to_string()).or_default().insert((m[1].to_string(), parse_int(&m[3]).unwrap() as u64)); }
    }
    let want = BTreeSet::from([("dword".to_string(), 0xf4 + sh), ("byte".to_string(), 0xf8 + sh), ("qword".to_string(), 0x100 + sh)]);
    if !read.values().any(|r| r.is_superset(&want)) {
        miss!("paint_image: RenderImage is not read at the offsets Cinder builds it with (shift {sh:#x}: ImageId +{:#x}, frames +{:#x}, Frame +{:#x}), images in text off",
            0xf0 + sh, 0xf8 + sh, 0x100 + sh);
    }
    Ok(())
}
