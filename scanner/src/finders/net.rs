//! Ports `sym_bytes_static_clone`, `_ws_buffer_frames`, `sym_rest_encode_body` and `_rest_future`
//! (phxpatch.py): outgoing gateway frames and the REST hooks. They follow strings, calls and a
//! vtable, so they hold on Linux and Windows alike; only bytes_static_clone's bytes differ (the
//! Windows ones: windows.rs).
use super::util::{one, Fields, Miss, Scan, R};
use crate::miss;
use std::collections::BTreeSet;
use std::sync::Arc;

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    match name {
        // mov rax, rdi; mov [rdi+8], rdx; mov [rdi+0x10], rcx; and/mov qword [rdi+0x18], 0
        "bytes_static_clone" => static_clone(s, b"\x48\x89\xf8\x48\x89\x57\x08\x48\x89\x4f\x10",
            [b"\x48\x83\x67\x18\x00", b"\x48\xc7\x47\x18\x00\x00\x00\x00"]),
        "ws_buffer_frame_a" => Ok(ws_buffer_frames(s)?[0]),
        "ws_buffer_frame_b" => Ok(ws_buffer_frames(s)?[1]),
        "rest_encode_body" => rest_encode_body(s),
        "rest_future_poll" => Ok(rest_future(s)?.poll),
        "rest_future_drop" => {
            let (drop, (t0, n)) = (rest_future(s)?.drop, s.img.text());
            // Rust leaves a vtable's drop 0 for a type with nothing to drop
            if !(t0..t0 + n).contains(&drop) { miss!("rest_future_drop: the request future's vtable has no drop function"); }
            Ok(drop)
        }
        _ => Err(Miss::Error(format!("net has no {name}"))),
    }
}

/// `{"rest_future_size": _rest_future(img)["size"]}`.
pub fn rest_future_size(s: &Scan) -> R<Fields> {
    Ok(vec![("rest_future_size".to_string(), rest_future(s)?.size as i64)])
}

/// `sym_bytes_static_clone`: bytes::Bytes STATIC_VTABLE.clone, by its bytes: `head` (the first three
/// fields stored), one of `zeros` (the fourth zeroed), `lea rcx, [rip+..]`.
pub fn static_clone(s: &Scan, head: &[u8], zeros: [&[u8]; 2]) -> R<u64> {
    let t = s.img.text_bytes();
    let mut hits = Vec::new();
    for zero in zeros {
        let pat = [head, zero, b"\x48\x8d\x0d"].concat();
        let finder = memchr::memmem::Finder::new(&pat);
        let mut i = 0;
        // `t.find(pat, i + 1)`: overlapping matches too
        while let Some(p) = finder.find(&t[i..]) {
            hits.push(s.img.text().0 + (i + p) as u64);
            i += p + 1;
        }
    }
    if hits.len() != 1 { miss!("bytes_static_clone: expected 1 static_clone, found {}", hits.len()); }
    Ok(hits[0])
}

/// `_jmp_sites(img, target)`: every `jmp rel32` (and ELF `jmp [rip + GOT]`) landing on target.
fn jmp_sites(s: &Scan, target: u64) -> Vec<u64> { s.rel32_sites(0xE9, target) }

/// `_ws_buffer_frames`: tungstenite WebSocketContext::buffer_frame, both copies, sorted: the one
/// caller of each FrameCodec::buffer_frame ("Bug: can't write to vector").
fn ws_buffer_frames(s: &Scan) -> R<Arc<Vec<u64>>> {
    s.memo("_ws_buffer_frames", || {
        let codecs = s.funcs_referencing("Bug: can't write to vector")?;
        if codecs.len() != 2 {
            miss!("ws_buffer_frame: expected 2 FrameCodec::buffer_frame copies, found {}", codecs.len());
        }
        let mut out = Vec::new();
        for &(beg, _) in &codecs {
            let mut callers = BTreeSet::new();
            for x in s.call_sites(beg).into_iter().chain(jmp_sites(s, beg)) {
                callers.insert(s.func_of(x)?.0);
            }
            if callers.len() != 1 { miss!("ws_buffer_frame: expected 1 caller of {beg:#x}, found {}", callers.len()); }
            out.push(callers.into_iter().next().unwrap());
        }
        out.sort();
        Ok(out)
    })
}

/// `sym_rest_encode_body`: the function with both "invalid Content-Type" refs.
fn rest_encode_body(s: &Scan) -> R<u64> {
    one(s.funcs_referencing("invalid Content-Type")?.into_iter().map(|f| f.0), "encode_body")
}

/// `_callers(img, target)`: functions with a call (rel32 or GOT) to target; sites outside any
/// function are skipped.
pub fn callers(s: &Scan, target: u64) -> BTreeSet<u64> {
    s.call_sites(target).into_iter().filter_map(|x| s.lx_fn(x).map(|f| f.0)).collect()
}

/// `_callers_upto(img, func, goal, depth)`: the functions of `goal` reaching `func` through at most
/// `depth` levels of direct calls.
fn callers_upto(s: &Scan, func: u64, goal: &BTreeSet<u64>, depth: usize) -> BTreeSet<u64> {
    let mut frontier = BTreeSet::from([func]);
    let mut seen = frontier.clone();
    for _ in 0..depth {
        let mut next = BTreeSet::new();
        for &f in &frontier { next.extend(callers(s, f)); }
        frontier = &next - &seen;
        let hit = &frontier & goal;
        if !hit.is_empty() { return hit; }
        seen.extend(frontier.iter().copied());
    }
    BTreeSet::new()
}

pub struct RestFuture {
    pub poll: u64,
    pub drop: u64,
    pub vtable: u64,
    pub size: u64,
}

/// `_rest_future`: libdiscord http client.rs's boxed request future vtable {drop, size, align, poll}.
pub fn rest_future(s: &Scan) -> R<Arc<RestFuture>> {
    s.memo("_rest_future", || {
        let exe = one(s.funcs_referencing("rest gate: waiting out the route's pause")?.into_iter().map(|f| f.0), "rest executor")?;
        let captcha: BTreeSet<u64> = s.funcs_referencing("captcha: retry answered")?.into_iter().map(|f| f.0).collect();
        let poll = one(callers_upto(s, exe, &captcha, 3), "rest future poll")?;
        let secs = s.qword_sections();
        let mut hits = Vec::new();
        for at in s.pointers_to(poll) {
            let (sec, _) = *secs.iter().find(|(a, n)| at >= *a && at < a + n).unwrap();
            if (at - sec) / 8 < 3 { continue; }
            let (size, align) = (s.qword(at - 16), s.qword(at - 8));
            if (0x1000..=0x10000).contains(&size) && (align == 8 || align == 16) {
                hits.push((at - 24, s.qword(at - 24).wrapping_sub(s.img.base()), size));
            }
        }
        let (vtable, drop, size) = one(hits, "rest future vtable")?;
        Ok(RestFuture { poll, drop, vtable, size })
    })
}
