//! The reverse-engineering queries (`cinder-scan strings | refs | callers | dis`), in place of the
//! one-off tools/q*.py scripts (#110): where a string lives and the code that uses it, what
//! references an address, who calls a function, and the code at an address. All on the indexes
//! the finders use (image.rs, finders/util.rs): nothing here scans the binary its own way.
use crate::finders::util::{rip_target, Scan};
use crate::image::{Elf, Result};
use std::collections::BTreeSet;
use std::fmt::Write;

/// An address as given: `0x`-prefixed hex, else decimal.
pub fn parse_addr(s: &str) -> std::result::Result<u64, String> {
    let t = s.trim();
    let v = match t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        Some(h) => u64::from_str_radix(h, 16),
        None => t.parse::<u64>(),
    };
    v.map_err(|_| format!("{s:?} is not an address (0x-prefixed hex, or decimal)"))
}

pub struct Query<'a> { s: Scan<'a>, img: &'a Elf }

impl<'a> Query<'a> {
    pub fn new(img: &'a Elf) -> Query<'a> { Query { s: Scan::new(img), img } }

    fn img(&self) -> &Elf { self.img }

    /// An address must lie in the image.
    fn in_image(&self, rva: u64) -> Result<()> {
        if rva >= self.img().size_of_image {
            return Err(crate::image::Error(format!("{rva:#x} is past the end of the image ({:#x})", self.img().size_of_image)));
        }
        Ok(())
    }

    /// The (smallest) section holding `rva`.
    fn section(&self, rva: u64) -> Option<&str> {
        self.img().sections.iter().filter(|(_, s)| rva >= s.0 && rva < s.0 + s.1)
            .min_by_key(|(_, s)| s.1).map(|(n, _)| n.as_str())
    }

    /// "fn 0x..+0x.." for an address in a function, "no function" otherwise.
    fn place(&self, rva: u64) -> String {
        match self.s.lx_fn(rva) {
            Some((b, _)) if b == rva => format!("fn {b:#x}"),
            Some((b, _)) => format!("fn {b:#x}+{:#x}", rva - b),
            None => match self.section(rva) { Some(n) => format!("{n}, no function"), None => "no function".into() },
        }
    }

    /// The instruction at `site`, as the finders see it.
    fn ins(&self, site: u64) -> String {
        match self.s.disasm(site, site + 15) {
            Ok(v) if !v.is_empty() => format!("{} {}", v[0].mnemonic, v[0].op_str).trim_end().to_string(),
            _ => "(no instruction)".into(),
        }
    }

    /// The text at `rva`, up to 60 characters: to the first NUL, control character or byte that is
    /// not UTF-8 (Rust strings have no NUL: the next literal follows, often binary data).
    fn text_at(&self, rva: u64) -> String {
        let b = self.img().read(rva, 240);
        let text = match std::str::from_utf8(&b) { Ok(t) => t, Err(e) => std::str::from_utf8(&b[..e.valid_up_to()]).unwrap() };
        let mut out = String::from("\"");
        let mut n = 0;
        for c in text.chars() {
            if c == '\0' || (c.is_control() && c != '\n' && c != '\t') { break; }
            if n == 60 { out.push_str("\"..."); return out; }
            match c {
                '"' => out.push_str("\\\""),
                '\\' => out.push_str("\\\\"),
                '\n' => out.push_str("\\n"),
                '\t' => out.push_str("\\t"),
                c => out.push(c),
            }
            n += 1;
        }
        out.push('"');
        out
    }

    /// What refers to `rva` in code: rip-relative lea/mov, and pointers to it in the data
    /// sections with the code that loads them. Lines indented by `pad`.
    fn data_refs(&self, rva: u64, pad: &str, out: &mut String) {
        for site in self.s.refs(rva) {
            let _ = writeln!(out, "{pad}{site:#010x}  {:<24} {}", self.place(site), self.ins(site));
        }
        for at in self.s.qword_hits(rva) {
            let sec = self.section(at).unwrap_or("?");
            let len = self.s.qword(at + 8);
            let len = if len > 0 && len < 0x10000 { format!(", len {len:#x} after it") } else { String::new() };
            let _ = writeln!(out, "{pad}pointer at {at:#010x} ({sec}{len})");
            for site in self.s.refs(at) {
                let _ = writeln!(out, "{pad}  {site:#010x}  {:<24} {}", self.place(site), self.ins(site));
            }
        }
    }

    /// `strings <text...>`: each occurrence in .rodata and the code referring to it (to its first
    /// byte: the text should be the start of a literal), at most `limit` per text.
    pub fn strings(&self, texts: &[String], limit: usize) -> String {
        let mut out = String::new();
        for t in texts {
            let hits = self.s.strings(t);
            let _ = writeln!(out, "{t:?}: {} in .rodata", hits.len());
            for &h in hits.iter().take(limit) {
                let _ = writeln!(out, "  {h:#010x}  {}", self.text_at(h));
                self.data_refs(h, "    ", &mut out);
            }
            if hits.len() > limit { let _ = writeln!(out, "  ({} more: --limit)", hits.len() - limit); }
        }
        out
    }

    /// `refs <addr>`: rip-relative lea/mov, calls and jumps to it (rel32 and through the GOT),
    /// and pointers to it in the data sections.
    pub fn refs(&self, rva: u64) -> Result<String> {
        self.in_image(rva)?;
        let mut out = String::new();
        let what = if self.section(rva) == Some(".rodata") { format!("  {}", self.text_at(rva)) } else { String::new() };
        let _ = writeln!(out, "{rva:#010x}  {}{what}", self.place(rva));
        let calls = self.s.lx_callers(rva);
        let jumps = self.s.rel32_sites(0xE9, rva);
        let rip = self.s.refs(rva);
        let ptrs = self.s.qword_hits(rva);
        let _ = writeln!(out, "{} lea/mov, {} calls, {} jumps, {} pointers", rip.len(), calls.len(), jumps.len(), ptrs.len());
        for (kind, sites) in [("lea/mov", &rip), ("call", &calls), ("jmp", &jumps)] {
            for &site in sites {
                let _ = writeln!(out, "  {kind:<8} {site:#010x}  {:<24} {}", self.place(site), self.ins(site));
            }
        }
        for at in ptrs {
            let _ = writeln!(out, "  pointer  {at:#010x}  {}", self.section(at).unwrap_or("?"));
            for site in self.s.refs(at) {
                let _ = writeln!(out, "    {site:#010x}  {:<24} {}", self.place(site), self.ins(site));
            }
        }
        Ok(out)
    }

    /// `callers <func> [--depth N]`: the functions calling it (rel32 and GOT calls, and jumps:
    /// tail calls), then theirs, to `depth` levels; at most `limit` functions in all.
    pub fn callers(&self, rva: u64, depth: usize, limit: usize) -> Result<String> {
        self.in_image(rva)?;
        let mut out = String::new();
        match self.s.lx_fn(rva) {
            Some((b, e)) if b == rva => { let _ = writeln!(out, "fn {rva:#x} ({:#x} bytes)", e - b); }
            Some((b, _)) => { let _ = writeln!(out, "{rva:#x} is inside fn {b:#x} (+{:#x}), not at its start: callers of {rva:#x} as given", rva - b); }
            None => { let _ = writeln!(out, "{rva:#x}: no function covers it"); }
        }
        let mut seen = BTreeSet::from([rva]);
        let mut shown = 0;
        self.callers_of(rva, 1, depth, limit, &mut seen, &mut shown, &mut out);
        if shown >= limit { let _ = writeln!(out, "(stopped at {limit} functions: --limit)"); }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    fn callers_of(&self, rva: u64, level: usize, depth: usize, limit: usize, seen: &mut BTreeSet<u64>, shown: &mut usize, out: &mut String) {
        // caller function (or None) -> [(kind, site)]
        let mut by: Vec<(Option<(u64, u64)>, Vec<(&str, u64)>)> = Vec::new();
        let calls = self.s.lx_callers(rva).into_iter().map(|x| ("call", x));
        let jumps = self.s.rel32_sites(0xE9, rva).into_iter().map(|x| ("jmp", x));
        for (kind, site) in calls.chain(jumps) {
            let f = self.s.lx_fn(site);
            match by.iter_mut().find(|e| e.0 == f) { Some(e) => e.1.push((kind, site)), None => by.push((f, vec![(kind, site)])) }
        }
        by.sort_by_key(|e| e.0.map_or(u64::MAX, |f| f.0));
        let pad = "  ".repeat(level);
        if level == 1 {
            let n: usize = by.iter().map(|e| e.1.len()).sum();
            let _ = writeln!(out, "{n} call sites in {} functions", by.len());
        }
        for (f, sites) in by {
            if *shown >= limit { return; }
            *shown += 1;
            let at: Vec<String> = sites.iter().map(|(k, s)| if *k == "call" { format!("{s:#x}") } else { format!("{s:#x} (jmp)") }).collect();
            match f {
                Some((b, e)) => {
                    let again = if seen.contains(&b) { "  (above)" } else { "" };
                    let _ = writeln!(out, "{pad}fn {b:#010x} ({:#x} bytes)  at {}{again}", e - b, at.join(", "));
                    if again.is_empty() && level < depth {
                        seen.insert(b);
                        self.callers_of(b, level + 1, depth, limit, seen, shown, out);
                    }
                }
                None => { let _ = writeln!(out, "{pad}no function  at {}", at.join(", ")); }
            }
        }
    }

    /// `dis <addr> [--len N | --func]`: the code at `rva`, `len` bytes of it or (`func`) the whole
    /// function holding it, with what each rip-relative operand and direct call points at.
    pub fn dis(&self, rva: u64, len: u64, func: bool) -> Result<String> {
        self.in_image(rva)?;
        let (beg, end) = if func { self.s.func_of(rva).map_err(|e| crate::image::Error(e.msg().to_string()))? } else { (rva, rva.saturating_add(len)) };
        let mut out = String::new();
        let _ = writeln!(out, "{beg:#x}..{end:#x}  {}", self.place(beg));
        // --len: the instructions that start before the end, the last one whole
        let to = if func { end } else { end.saturating_add(15).min(self.img().size_of_image) };
        let mut ins = self.s.disasm(beg, to)
            .or_else(|_| self.s.disasm(beg, end)).map_err(|e| crate::image::Error(e.msg().to_string()))?;
        ins.retain(|x| x.address < end);
        for x in &ins {
            let mark = if func && x.address == rva && rva != beg { ">" } else { " " };
            let mut note = String::new();
            if let Some(t) = rip_target(x) {
                note = match self.section(t) {
                    Some(".rodata") => format!("  ; {t:#x} {}", self.text_at(t)),
                    Some(n) => format!("  ; {t:#x} ({n}{})", self.s.lx_fn(t).map_or(String::new(), |_| format!(", {}", self.place(t)))),
                    None => format!("  ; {t:#x}"),
                };
            } else if matches!(x.mnemonic.as_str(), "call" | "jmp") || x.mnemonic.starts_with('j') {
                if let Some(t) = x.op_str.strip_prefix("0x").and_then(|h| u64::from_str_radix(h, 16).ok()) {
                    if !(beg..end).contains(&t) || x.mnemonic == "call" { note = format!("  ; {}", self.place(t)); }
                }
            }
            let _ = writeln!(out, "{mark}{:#010x}  {:<7} {}{note}", x.address, x.mnemonic, x.op_str);
        }
        let last = ins.last().map_or(beg, |x| x.address + x.size as u64);
        // (with --len, an instruction that runs past the end was decoded whole: last >= end)
        if last < end { let _ = writeln!(out, "  (stopped at {last:#x}: no instruction decodes there)"); }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::parse_addr;

    #[test]
    fn addresses_are_hex_with_0x_else_decimal() {
        assert_eq!(parse_addr("0x1f"), Ok(0x1f));
        assert_eq!(parse_addr("0X1F"), Ok(0x1f));
        assert_eq!(parse_addr("31"), Ok(31));
        assert!(parse_addr("1f").is_err());
        assert!(parse_addr("0x").is_err());
        assert!(parse_addr("-4").is_err());
    }
}
