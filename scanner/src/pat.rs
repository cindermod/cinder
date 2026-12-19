//! Fast byte patterns: the `bre` patterns that are a row of byte sets (`\xHH`, `.`, `[...]`, `{n}`
//! repeats, `?` on one byte, groups without `|`), found by memchr/memmem on a literal of the
//! pattern and a check of the rest around each hit. Most of the finders' patterns start with
//! bytes as common as `48 89`, on which the regex crate falls back to its DFA over all of .text
//! (0.1 s for one pattern); the literal search skips almost all of it.
//!
//! The matches are exactly `regex::bytes::Regex::find_iter`'s (tests: `same_as_the_regex`):
//! leftmost-first and non-overlapping, a `?` taking its byte when the rest still matches. With
//! no `|`, a start has at most one leftmost-first match, so the regex's matches are the starts
//! that match, kept left to right when they begin at or after the previous match's end.
use crate::image::{sweep_by, Pool};

/// One byte position: the bytes it accepts, and whether it may be left out (`?`).
#[derive(Clone, Copy, Debug)]
struct Atom { set: [u64; 4], opt: bool }

impl Atom {
    fn has(&self, b: u8) -> bool { self.set[(b >> 6) as usize] >> (b & 63) & 1 != 0 }
    fn single(&self) -> Option<u8> {
        let n: u32 = self.set.iter().map(|w| w.count_ones()).sum();
        if n != 1 || self.opt { return None; }
        (0..=255u8).find(|&b| self.has(b))
    }
}

/// A parsed pattern, and the literal its hits are found by: `anchor` at `off` bytes from the start.
#[derive(Debug)]
pub struct Pat { atoms: Vec<Atom>, off: usize, anchor: Vec<u8> }

/// How common each byte is in x86-64 code, 0 the rarest, 255 the most common: the byte counts
/// of Discord's .text (the same order on both reference builds). An anchor and the byte pair
/// memmem looks for are chosen by it; its default table is for text and picks badly in code.
const RANK: [u8; 256] = [
    255, 243, 235, 234, 232, 219, 211, 203, 241, 198, 195, 202, 204, 210, 189, 250,
    244, 220,  92,  87, 131, 245,  86,  69, 225, 110,  63,  44,  95,  58,  55, 115,
    228, 104,  45,  36, 252, 127,  47,  38, 221, 207,  31,  62,  80,  64, 100,  46,
    215, 201,  28,  66, 107, 136,  41,  39, 191, 157,  43, 116, 142, 155,  76,  90,
    224, 246, 129, 182, 239, 184, 170, 144, 254, 242,  85, 125, 248, 197, 135, 106,
    206,  57,  67, 192, 199, 165, 190, 174, 161,  65,  16, 196, 176, 164, 193, 163,
    181,  33,  32,  82, 121,  49, 217,  27, 153,  56,  19,  54, 141,  29,  78, 148,
    180,  20, 113, 117, 236, 216, 109,  83, 151,  25,  18, 149, 233,  61, 114, 138,
    213, 186,  52, 240, 237, 222, 112,  99, 185, 253, 119, 247, 166, 249,  73,  23,
    159,  12,  30,  40, 150,  42,  17,  15, 134,   3,   0,  11, 101,   6,   5,   9,
    152,   2,   1,  26,  70,  98,  10,   8, 137,   4,  24,  37,  89,   7,  14,  34,
    171,  53,  13,  77, 178,  96, 154,  97, 167, 156, 179, 162, 223,  51, 175, 139,
    227, 188, 122, 231, 209, 140, 226, 230, 168, 133,  79,  48, 214,  50,  74,  71,
    158,  93, 123,  75,  68,  81, 111, 128, 160,  59,  72,  84,  21,  22, 108, 212,
    169, 105, 102,  35,  88,  60, 126, 173, 238, 218,  91, 229, 177, 145, 132, 147,
    208, 120, 146, 200,  94, 103, 183, 205, 187, 130, 124, 172, 118, 143, 194, 251,
];

struct CodeRank;
impl memchr::arch::all::packedpair::HeuristicFrequencyRank for CodeRank {
    fn rank(&self, b: u8) -> u8 { RANK[b as usize] }
}

impl Pat {
    /// The pattern, if it is one this module takes (else None: use the regex).
    pub fn parse(pattern: &str) -> Option<Pat> {
        let p = pattern.as_bytes();
        let mut atoms: Vec<Atom> = Vec::new();
        let mut i = 0;
        // whether the last item was an atom a quantifier may follow (not a group's `)`)
        let mut quantifiable = false;
        let hex = |i: usize| -> Option<u8> {
            if p.get(i) != Some(&b'\\') || p.get(i + 1) != Some(&b'x') { return None; }
            u8::from_str_radix(std::str::from_utf8(p.get(i + 2..i + 4)?).ok()?, 16).ok()
        };
        while i < p.len() {
            match p[i] {
                b'\\' => {
                    let b = hex(i)?;
                    let mut set = [0u64; 4];
                    set[(b >> 6) as usize] |= 1 << (b & 63);
                    atoms.push(Atom { set, opt: false });
                    i += 4;
                    quantifiable = true;
                }
                b'.' => { atoms.push(Atom { set: [!0; 4], opt: false }); i += 1; quantifiable = true; }
                b'[' => {
                    i += 1;
                    let mut set = [0u64; 4];
                    if p.get(i) == Some(&b'^') { return None; }
                    while p.get(i) != Some(&b']') {
                        let a = hex(i)?;
                        i += 4;
                        let z = if p.get(i) == Some(&b'-') { let z = hex(i + 1)?; i += 5; z } else { a };
                        if z < a { return None; }
                        for b in a..=z { set[(b >> 6) as usize] |= 1 << (b & 63); }
                    }
                    i += 1;
                    if set == [0; 4] { return None; }
                    atoms.push(Atom { set, opt: false });
                    quantifiable = true;
                }
                b'(' => {
                    i += if p.get(i + 1) == Some(&b'?') {
                        if p.get(i + 2) != Some(&b':') { return None; }
                        3
                    } else { 1 };
                    quantifiable = false;
                }
                b')' => { i += 1; quantifiable = false; }
                b'?' if quantifiable => {
                    if matches!(p.get(i + 1), Some(b'?' | b'+')) { return None; }
                    atoms.last_mut()?.opt = true;
                    i += 1;
                    quantifiable = false;
                }
                b'{' if quantifiable => {
                    let close = i + p[i..].iter().position(|&c| c == b'}')?;
                    let n: usize = std::str::from_utf8(&p[i + 1..close]).ok()?.parse().ok()?;
                    if !(1..=64).contains(&n) || matches!(p.get(close + 1), Some(b'?' | b'+')) { return None; }
                    let a = atoms.pop()?;
                    if a.opt { return None; }
                    atoms.extend(std::iter::repeat(a).take(n));
                    i = close + 1;
                    quantifiable = false;
                }
                _ => return None,   // `|`, `*`, `+`, anchors, other escapes, plain characters
            }
        }
        if atoms.iter().all(|a| a.opt) { return None; }   // could match empty
        // The anchor: a run of single bytes at a fixed offset (only mandatory bytes before it),
        // the run whose two rarest bytes are rarest (by their summed rank; one byte counts
        // as a rare byte and the most common), then the longest, then the first.
        let fixed = atoms.iter().position(|a| a.opt).unwrap_or(atoms.len());
        let (mut best, mut at) = ((usize::MAX, 0usize), None::<(usize, usize)>);
        let mut k = 0;
        while k < fixed {
            if atoms[k].single().is_none() { k += 1; continue; }
            let s = k;
            while k < fixed && atoms[k].single().is_some() { k += 1; }
            let mut r: Vec<usize> = atoms[s..k].iter().map(|a| RANK[a.single().unwrap() as usize] as usize).collect();
            r.sort_unstable();
            let score = r[0] + r.get(1).copied().unwrap_or(255);
            if score < best.0 || (score == best.0 && k - s > best.1) { best = (score, k - s); at = Some((s, k)); }
        }
        let (s, e) = at?;
        let anchor = atoms[s..e].iter().map(|a| a.single().unwrap()).collect();
        Some(Pat { atoms, off: s, anchor })
    }

    /// End of the leftmost-first match starting at `p`, if one does (`?` tries its byte first).
    fn match_at(&self, hay: &[u8], p: usize) -> Option<usize> {
        fn go(atoms: &[Atom], hay: &[u8], i: usize) -> Option<usize> {
            let Some((a, rest)) = atoms.split_first() else { return Some(i) };
            if i < hay.len() && a.has(hay[i]) {
                if let Some(e) = go(rest, hay, i + 1) { return Some(e); }
            }
            if a.opt { go(rest, hay, i) } else { None }
        }
        go(&self.atoms, hay, p)
    }

    /// Every match as (start, end), as `find_iter` gives them, the search split over the pool.
    pub fn find(&self, pool: &Pool, hay: &[u8]) -> Vec<(usize, usize)> { self.find_by(pool, hay, 1 << 20) }

    /// `find`, with pieces of at least `min` bytes.
    fn find_by(&self, pool: &Pool, hay: &[u8], min: usize) -> Vec<(usize, usize)> {
        let n = hay.len();
        let fin = memchr::memmem::FinderBuilder::new().build_forward_with_ranker(CodeRank, &self.anchor);
        let (off, alen) = (self.off, self.anchor.len());
        // Matches starting in r: anchors at r + off, read up to the anchor's end.
        let all = sweep_by(pool, n, min, |r| {
            let lo = r.start + off;
            let hi = (r.end + off + alen - 1).min(n);
            if lo >= hi { return Vec::new(); }
            // every hit, overlapping ones too (memmem's find_iter skips those)
            let mut v = Vec::new();
            let mut at = lo;
            while let Some(q) = fin.find(&hay[at..hi]) {
                let p = at + q - off;
                if let Some(e) = self.match_at(hay, p) { v.push((p, e)); }
                at += q + 1;
            }
            v
        });
        let mut out = Vec::with_capacity(all.len());
        let mut end = 0;
        for (p, e) in all {
            if p >= end { out.push((p, e)); end = e; }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The patterns the finders search .text with, and some of the shapes the parser takes.
    const PATTERNS: &[&str] = &[
        r"\x48\x8b\x80(..)\x00\x00\xc6\x80\x77\x02\x00\x00\x01",
        r"\xc6\x80\x79\x02\x00\x00\x04",
        r"\x48\x89.\xb8\x01\x00\x00\x48\x89.\xc0\x01\x00\x00",
        r"\xc6\x83(..)\x00\x00\x02",
        r"[\x48\x4c]\x8d[\x86\x8e\x96\x9e\xa6\xae\xb6\xbe]\xb0\x00\x00\x00",
        r"\x48\x89\xf8\x48\x8b\x79\x10\x48\x89\xb8..\x00\x00\x0f\x10\x01\x0f\x11\x80",
        r"[\x48-\x4f]\x6b[\x40-\x7f]\x18\x5c",
        r"\xc7[\x40-\x47]\x20\xff\xff\xff\xff\xc6[\x40-\x47]\x28\x02",
        r"\x48\x83\xf9\x09",
        r"\x4c\x8d[\x05\x0d\x15\x1d\x25\x2d\x35\x3d].{4}\x4c\x89[\x87\x8f\x97\x9f\xa7\xaf\xb7\xbf]",
        r"\xc6[\x40-\x47]\x6a\x00",
        r"[\x48\x4c]\x89[\x83\x8b\x93\x9b\xa3\xab\xb3\xbb](....)\x48\x8d\x05....\x48\x89\x83(....)",
        r"\xf3[\x40-\x4f]?\x0f\x10[\x80-\xbf]....",
        r"[\x48\x4c]\x8b[\x80-\xbf]....[\x48\x4c]\x3b[\x80-\xbf]....",
        r"\x50\x40\x0f\xb6\xc7\xf3\x0f\x2a\xc0",
        r"\xaa\xaa",
        r"\xaa.\xaa",
        r"\xaa[\xaa\xbb]?\xaa?\xbb",
        r"(?:\xaa\xbb)\xaa{3}",
    ];

    /// A haystack of the pattern's own bytes (each set's first, last and a middle byte) and a few
    /// others, so that matches, near misses and overlaps are frequent.
    fn hay(pat: &Pat, seed: u64, n: usize) -> Vec<u8> {
        let mut alpha: Vec<u8> = vec![0x00, 0x13, 0xff];
        for a in &pat.atoms {
            let bs: Vec<u8> = (0..=255u8).filter(|&b| a.has(b)).collect();
            if bs.len() < 256 { alpha.extend([bs[0], bs[bs.len() / 2], bs[bs.len() - 1]]); }
        }
        let mut x = seed.wrapping_mul(0x9E3779B97F4A7C15) | 1;
        (0..n).map(|_| {
            x ^= x << 13; x ^= x >> 7; x ^= x << 17;
            alpha[(x >> 32) as usize % alpha.len()]
        }).collect()
    }

    #[test]
    fn same_as_the_regex() {
        for (k, pattern) in PATTERNS.iter().enumerate() {
            let pat = Pat::parse(pattern).unwrap_or_else(|| panic!("{pattern} not taken"));
            let re = regex::bytes::Regex::new(&format!("(?s-u){pattern}")).unwrap();
            for seed in 0..4 {
                let h = hay(&pat, k as u64 * 31 + seed, 200_000);
                let want: Vec<(usize, usize)> = re.find_iter(&h).map(|m| (m.start(), m.end())).collect();
                assert_eq!(pat.find(&Pool::new(1), &h), want, "{pattern}, seed {seed}");
                // pieces cut anywhere (a match or an anchor across a cut)
                for (threads, min) in [(3, 1000), (8, 777), (64, 100)] {
                    assert_eq!(pat.find_by(&Pool::new(threads), &h, min), want, "{pattern}, seed {seed}, {threads} threads");
                }
            }
        }
    }

    #[test]
    fn the_anchor_is_the_rarest_run() {
        // only bytes before an optional one are at a fixed offset
        let p = Pat::parse(r"\xf3[\x40-\x4f]?\x0f\x10[\x80-\xbf]....").unwrap();
        assert_eq!((p.anchor.as_slice(), p.off), (&b"\xf3"[..], 0));
        // the run whose rarest bytes are rarest in code (0x79, 0xb8), not the later run of
        // more common ones (0x0f 0x10 0x01 0x0f 0x11 0x80)
        let p = Pat::parse(r"\x48\x89\xf8\x48\x8b\x79\x10\x48\x89\xb8..\x00\x00\x0f\x10\x01\x0f\x11\x80").unwrap();
        assert_eq!((p.anchor.as_slice(), p.off), (&b"\x48\x89\xf8\x48\x8b\x79\x10\x48\x89\xb8"[..], 0));
    }

    #[test]
    fn what_it_leaves_to_the_regex() {
        for p in [r"\x48\x8d\x7b\x40\x48\x89\xe6(?:\xe8|\xff\x15)", r"\xaa*", r"\xaa+", r"\xaa{1,2}", r"(\xaa\xbb)?",
                  r"[^\xaa]\xbb", r"\xaa??", r"^\xaa", r"ab", r".?", r"[\x40-\x4f]?.", r"\xaa\x"] {
            assert!(Pat::parse(p).is_none(), "{p}");
        }
    }
}
