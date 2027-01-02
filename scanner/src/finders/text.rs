//! Ports `_lx_crash_gate` / `_lx_crash_gate_n`, `_lx_paint_line`, `_lx_text_align_x` /
//! `_lx_text_align`, `_lx_rich_text_glyph_runs` and `_lx_paint_svg` (phxpatch.py). See the Python
//! docstrings for what each one is.
use super::util::{one, parse_int, rmatch, rsearch, Fields, Miss, Scan, LX_GPUI, R};
use crate::miss;
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        "crash_reports_gate_branch" => crash_gate_n(s, 0),
        "crash_reports_gate_branch_2" => crash_gate_n(s, 1),
        "crash_reports_gate_branch_3" => crash_gate_n(s, 2),
        "crash_reports_gate_branch_4" => crash_gate_n(s, 3),
        "paint_line" => paint_line(s),
        "text_align_x" => Ok(text_align(s)?.0),
        "rich_text_glyph_runs" => rich_text_glyph_runs(s),
        "paint_svg" => paint_svg(s),
        _ => Err(Miss::Error(format!("text group has no {name}"))),
    }
}

/// `{"text_run_size": _lx_text_align(img)[1]}`.
pub fn text_run_size(s: &Scan) -> R<Fields> { Ok(vec![("text_run_size".into(), text_align(s)?.1 as i64)]) }

/// The `call 0x..` targets of `img.disasm(b, e)`, in order.
fn hex_calls(s: &Scan, b: u64, e: u64) -> R<Vec<u64>> {
    Ok(s.disasm(b, e)?.iter().filter(|x| x.mnemonic == "call" && x.op_str.starts_with("0x"))
        .map(|x| parse_int(&x.op_str).unwrap() as u64).collect())
}

/// `_lx_crash_gate(img)`, once per scan (Python recomputes it for each of the four branches).
fn crash_gate(s: &Scan) -> R<std::sync::Arc<Vec<u64>>> {
    s.memo("_lx_crash_gate", || {
        let nodsn: BTreeSet<u64> = s.strings("no DSN in this build").into_iter().collect();
        if nodsn.is_empty() { miss!("crash gate: no 'no DSN in this build' string"); }
        let d = s.img.text_bytes();
        let t0 = s.img.text.0 as i64;
        let mut sites = Vec::new();
        // movups/movaps/lea with a rip-relative operand (optional REX), target = end of instruction + disp
        for (a, e) in rip_loads(s.img.pool(), d) {
            let disp = i32::from_le_bytes(d[e - 4..e].try_into().unwrap()) as i64;
            if nodsn.contains(&((t0 + e as i64 + disp) as u64)) {
                sites.push((t0 + a as i64) as u64);
            }
        }
        let fns: BTreeSet<(u64, u64)> = sites.iter().filter_map(|&a| s.lx_fn(a)).collect();
        if fns.len() != 1 { miss!("crash gate: {} functions load 'no DSN in this build'", fns.len()); }
        let (beg, end) = *fns.iter().next().unwrap();
        let ins = s.disasm(beg, end)?;
        let site = *sites.iter().filter(|&&a| beg <= a && a < end).max().unwrap();
        let targets: BTreeSet<u64> = ins.iter().filter(|x| x.mnemonic.starts_with('j') && x.op_str.starts_with("0x"))
            .map(|x| parse_int(&x.op_str).unwrap() as u64).collect();
        let Some(&block) = targets.iter().filter(|&&t| beg <= t && t <= site).max()
        else { miss!("crash gate: no branch into the no-DSN block") };
        if !ins.iter().any(|x| block <= x.address && x.address < site && x.mnemonic == "mov" && x.op_str == "esi, 0x14") {
            miss!("crash gate: the no-DSN block does not allocate its 20-byte message");
        }
        let bh = format!("{block:#x}");
        let hits: Vec<u64> = ins.windows(2)
            .filter(|w| w[1].mnemonic == "je" && w[1].op_str == bh && w[0].mnemonic == "cmp" && w[0].op_str.ends_with(", -1"))
            .map(|w| w[1].address).collect();
        if !(1..=4).contains(&hits.len()) { miss!("crash gate: {} DSN checks into the no-DSN block", hits.len()); }
        Ok(hits)
    })
}

/// Python's `re.finditer(rb"[\x40-\x4f]?(?:\x0f[\x10\x28]|\x8d)[\x05\x0d\x15\x1d\x25\x2d\x35\x3d]....",
/// d, re.S)` as (start, end), much faster than the regex. Each opcode that matches (image::scan3,
/// 16 bytes at a time, on the pool's threads) gives one or two starts: the REX before it when
/// there is one (the `?` is greedy, and that start is further left), and itself. A start has one
/// match at most, so the regex's matches are those starts taken left to right, each at or after
/// the end of the one before.
fn rip_loads(pool: &crate::image::Pool, d: &[u8]) -> Vec<(usize, usize)> {
    let cands = crate::image::sweep(pool, d.len().saturating_sub(2), |r| {
        let mut v = Vec::new();
        crate::image::scan3(d, r, crate::image::Pat3::RipLoad, |q| {
            let e = q + if d[q] == 0x8d { 6 } else { 7 };
            if e > d.len() { return; }
            if q > 0 && (0x40..=0x4f).contains(&d[q - 1]) { v.push((q - 1, e)); }
            v.push((q, e));
        });
        v
    });
    let mut out = Vec::new();
    let mut pos = 0;
    for (a, e) in cands {
        if a >= pos { out.push((a, e)); pos = e; }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn rip_loads_match_the_regex() {
        let re = crate::finders::util::bre(r"[\x40-\x4f]?(?:\x0f[\x10\x28]|\x8d)[\x05\x0d\x15\x1d\x25\x2d\x35\x3d]....");
        // bytes drawn mostly from the pattern's own, so matches overlap and chain
        let pick = [0x40u8, 0x48, 0x4f, 0x0f, 0x10, 0x28, 0x8d, 0x05, 0x0d, 0x3d, 0x00, 0xff, 0x41];
        let mut x: u64 = 0x9e3779b97f4a7c15;
        for n in [0usize, 1, 5, 6, 7, 8, 9, 50, 4000, 200_000, 2_500_000] {   // the last cut in pieces
            let d: Vec<u8> = (0..n).map(|_| { x ^= x << 13; x ^= x >> 7; x ^= x << 17; pick[(x % pick.len() as u64) as usize] }).collect();
            let want: Vec<(usize, usize)> = re.find_iter(&d).map(|m| (m.start(), m.end())).collect();
            for t in [1, 3] {
                assert_eq!(super::rip_loads(&crate::image::Pool::new(t), &d), want, "{n} bytes, {t} threads");
            }
        }
    }
}

/// `_lx_crash_gate_n(i)(img)`: branches past the build's last are Absent.
fn crash_gate_n(s: &Scan, i: usize) -> R<u64> {
    let hits = crash_gate(s)?;
    match hits.get(i) {
        Some(&a) => Ok(a),
        None => Err(Miss::Absent(format!("crash gate: no branch {}", i + 1))),
    }
}

/// `_lx_paint_line(img)` (memoized: text_align_x and rich_text_glyph_runs start from it too).
fn paint_line(s: &Scan) -> R<u64> {
    let r = s.memo("_lx_paint_line", || {
        let mut hits = BTreeSet::new();
        for (&f, _) in s.lx_scan(r"[\x48-\x4f]\x6b[\x40-\x7f]\x18\x5c", None, None).iter() {
            if s.lx_body(f, None)?.iter().any(|x| x.mnemonic == "imul"
                && rmatch(r"^\w+, qword ptr \[\w+ \+ 0x18\], 0x5c$", &x.op_str).is_some())
            {
                hits.insert(f);
            }
        }
        let f = one(hits, "paint_line")?;
        let mut callers = BTreeSet::new();
        for c in s.call_sites(f) { callers.insert(s.func_of(c)?.0); }
        if callers.len() < 2 { miss!("paint_line: fewer than 2 callers"); }
        Ok(f)
    })?;
    Ok(*r)
}

/// `_lx_text_align(img)`: (aligned_origin_x, the shaped run's size in bytes).
fn text_align(s: &Scan) -> R<(u64, u64)> {
    let r = s.memo("_lx_text_align_cache", || {
        let (b, e) = s.func_of(paint_line(s)?)?;
        let recip: HashMap<&str, u64> = [("0xcccccccccccccccd", 5), ("0xaaaaaaaaaaaaaaab", 3)].into_iter().collect();
        let mut hits: BTreeMap<u64, u64> = BTreeMap::new();
        let targets: BTreeSet<u64> = hex_calls(s, b, e)?.into_iter().collect();
        for t in targets {
            let Ok((tb, te)) = s.func_of(t) else { continue };
            let body = s.disasm(tb, te)?;
            let last = |o: &str| o.rsplit(", ").next().unwrap_or("").to_string();
            let mut divs: BTreeSet<u64> = body.iter().filter(|x| x.mnemonic == "movabs")
                .filter_map(|x| recip.get(last(&x.op_str).as_str()).copied()).collect();
            if divs.len() != 1 || !body.iter().any(|x| x.mnemonic == "cmp" && x.op_str.ends_with(", 0x85")) { continue; }
            let moved: BTreeSet<u64> = body.iter().filter(|x| x.mnemonic == "mov")
                .filter_map(|x| rmatch(r"^\w+, (0xffffffffffff[0-9a-f]{4})$", &x.op_str)
                    .map(|m| u64::from_str_radix(&m[1][2..], 16).unwrap().wrapping_neg()))
                .collect();
            let added: BTreeSet<u64> = body.iter().filter(|x| x.mnemonic == "add")
                .filter_map(|x| rmatch(r"^\w+, -(0x[0-9a-f]+)$", &x.op_str).and_then(|m| parse_int(&m[1])).map(|v| v as u64))
                .collect();
            let d = divs.pop_first().unwrap();
            let sizes: BTreeSet<u64> = moved.intersection(&added).copied()
                .filter(|&n| (0x20..=0x60).contains(&n) && n % 8 == 0 && n % d == 0 && ((n / d) & (n / d - 1)) == 0)
                .collect();
            if sizes.len() == 1 { hits.insert(tb, *sizes.iter().next().unwrap()); }
        }
        let f = one(hits.keys().copied(), "text_align_x")?;
        Ok((f, hits[&f]))
    })?;
    Ok(*r)
}

/// `_span_painter_over_helper(img, runs)`: the span painter since Canary 2.0.102350, which draws each line with a helper
/// around the runs paint and reads no text itself. It calls the helper more than once and reads the span's kind (+8), its
/// second index (+0x68) and its layout (+0x20) from one register, and its first index (+0x60) before it copies the span there.
fn span_painter_over_helper(s: &Scan, runs: u64) -> R<BTreeSet<u64>> {
    let mut helpers = BTreeSet::new();
    for c in s.call_sites(runs) { helpers.insert(s.func_of(c)?.0); }
    let mut hits = BTreeSet::new();
    for h in helpers {
        let mut callers: BTreeMap<u64, usize> = BTreeMap::new();
        for c in s.call_sites(h) { *callers.entry(s.func_of(c)?.0).or_default() += 1; }
        for (&f, _) in callers.iter().filter(|(_, &n)| n > 1) {
            let (b, e) = s.func_of(f)?;
            let mut reads: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
            for x in s.disasm(b, e)?.iter().filter(|x| x.mnemonic == "mov") {
                if let Some(m) = rsearch(r"(dword|qword) ptr \[(r\w+) \+ (8|0x20|0x60|0x68)\]$", &x.op_str) {
                    if &m[2] != "rsp" { reads.entry(m[2].to_string()).or_default().insert(format!("{} {}", &m[1], &m[3])); }
                }
            }
            if reads.values().any(|r| r.contains("dword 0x60"))
                && reads.values().any(|r| ["dword 8", "qword 0x20", "dword 0x68"].iter().all(|k| r.contains(*k))) { hits.insert(f); }
        }
    }
    Ok(hits)
}

/// `_lx_rich_text_glyph_runs(img)`.
fn rich_text_glyph_runs(s: &Scan) -> R<u64> {
    let pl = paint_line(s)?;
    let mut runs = BTreeSet::new();
    for c in s.call_sites(pl) {
        let (b, e) = s.func_of(c)?;
        if e - b <= 0x100 && s.disasm(b, e)?.iter().any(|x| x.mnemonic == "mov" && x.op_str == "rdi, r9") {
            runs.insert(b);
        }
    }
    let runs = one(runs, "shaped_line_paint_runs")?;
    let mut hits = BTreeSet::new();
    for c in s.call_sites(runs) {
        let (b, e) = s.func_of(c)?;
        // The span's text, at +0x28 of the span.
        if s.disasm(b, e)?.iter().any(|x| (x.mnemonic == "add" && x.op_str == "rdi, 0x28")
            || (x.mnemonic == "lea" && rmatch(r"rdi, \[(rbx|rbp|r1[2-5]) \+ 0x28\]$", &x.op_str).is_some())) {
            hits.insert(b);
        }
    }
    if hits.is_empty() { hits = span_painter_over_helper(s, runs)?; }
    one(hits, "rich_text_glyph_runs")
}

/// gpui's Window::paint_svg itself, with nine arguments; `paint_svg` is the small wrapper around it that leaves one out.
fn paint_svg_inner(s: &Scan) -> R<u64> {
    let mut calls: BTreeMap<u64, usize> = BTreeMap::new();
    for f in s.location_funcs_any(&format!("{LX_GPUI}elements/svg.rs")) {
        let (b, e) = s.func_of(f)?;
        for t in hex_calls(s, b, e)? { *calls.entry(t).or_default() += 1; }
    }
    let mut inner = BTreeSet::new();
    for (&t, &n) in &calls {
        if n < 2 { continue; }
        let Ok((b, e)) = s.func_of(t) else { continue };
        let ins = s.disasm(b, e)?;
        // the scale factor: 0x43d4 on stable 2.0.101989, 0x57d4 on canary 2.0.102113
        if ins.iter().take(40).any(|x| rsearch(r"\[rdi \+ 0x[4-7][0-9a-f]{3}\]", &x.op_str).is_some())
            && ins.iter().any(|x| x.mnemonic == "cmp" && rmatch(r"^dword ptr \[\w+ \+ 8\], -1$", &x.op_str).is_some())
        {
            inner.insert(b);
        }
    }
    one(inner, "paint_svg (9 arguments)")
}

/// `_lx_paint_svg(img)`.
fn paint_svg(s: &Scan) -> R<u64> {
    let inner = paint_svg_inner(s)?;
    let mut wrap = BTreeSet::new();
    for c in s.call_sites(inner) {
        let (b, e) = s.func_of(c)?;
        if e - b <= 0x40 && s.disasm(b, e)?.iter().any(|x| x.mnemonic == "mov" && x.op_str.ends_with("], 0xffffffff")) {
            wrap.insert(b);
        }
    }
    one(wrap, "paint_svg")
}
