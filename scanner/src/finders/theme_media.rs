//! A theme's own sounds, boost animations and tray icons (runtime/ui/theme_sounds.cpp, theme_boost.cpp, theme_icons.cpp).
//!
//!   - voice_sound_play(out: rdi, self: rsi, kind: edx, name: rcx, len: r8, label: r9, label len, bytes.., volume: xmm0) ->
//!     out: plays one of a call's sounds once. After the label's length come the sound's bytes and three more words on the stack.
//!   - voice_sound_loop(out: rdi, self: rsi, name: rdx, len: rcx, &Option<Cow<[u8]>>: r8, volume: xmm0) -> out: the ring.
//!     Both are only called by the call sounds' actor, the one function that names "call sounds: the engine ended the
//!     ring", and both end in the same function of the voice engine.
//!   - the field voice_sound_bytes: 1 when voice_sound_play gets the bytes as one Cow<[u8]>*, 2 for a pointer and a length.
//!   - boost_peek_lottie, boost_row_lottie(out: rdi, id: rsi, path: rdx, len: rcx, size: xmm0) -> out: starts the animation at
//!     a path, for the character on a boost message and for the boost row. Two copies of it, one for each kind of id.
//!   - tray_icon_load(out: rdi, state: sil, has size: edx, size: ecx) -> out: the picture of a state of the tray icon. The one
//!     function that names all six files, and it uses the state only to pick one of them.
//!   - tile_paint(sprite: rdi, state: rsi, -, bounds: rcx, -, -, window, app), or tile_paint_5(sprite: rdi, state: rsi,
//!     bounds: rdx, window: rcx, app: r8) from canary 2.0.102335 on: draws one sprite of a tile, among them the Home button's
//!     icon. Found twice, by its name and by what it draws.
//!
//! What a function does with its arguments is followed through its code up to the call in question (`Flow`), so that a build
//! with other arguments is a miss and not a wrong answer. Every step must give exactly one answer.
use super::util::{one, parse_int, DESKTOP, rip_target, rmatch, Fields, Miss, Scan, R};
use crate::dis::Ins;
use crate::miss;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

const PEEK: &str = "lottie/boost_easter_egg/top_left.json";
const ROW: &str = "lottie/server_boost_highlight.json";
const TRAY: [&str; 6] = ["tray.png", "tray-unread.png", "tray-connected.png", "tray-speaking.png", "tray-muted.png", "tray-deafened.png"];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    Ok(match name {
        "voice_sound_play" => sounds(s)?.play,
        "voice_sound_loop" => sounds(s)?.ring,
        "boost_peek_lottie" => lottie(s, PEEK, name)?,
        "boost_row_lottie" => lottie(s, ROW, name)?,
        "tray_icon_load" => tray(s)?,
        "tile_paint" | "tile_paint_5" => {
            let (f, five) = *tile(s)?;
            if five != (name == "tile_paint_5") { return Err(Miss::Absent(format!("{name}: this build has {}", if five { "tile_paint_5" } else { "tile_paint" }))); }
            f
        }
        _ => return Err(Miss::Error(format!("theme_media has no {name}"))),
    })
}

pub fn fields(s: &Scan) -> R<Fields> { super::extra(s, "voice_sound_bytes", |s| Ok(sounds(s)?.bytes)) }

struct Sounds { play: u64, ring: u64, bytes: i64 }

fn sounds(s: &Scan) -> R<Arc<Sounds>> {
    s.memo("_lx_voice_sounds", || {
        let actor = one(s.string_funcs("call sounds: the engine ended the ring"), "voice_sounds: the call sounds actor")?;
        let body = s.lx_body(actor, None)?;
        let (mut plays, mut rings) = (BTreeSet::new(), BTreeSet::new());
        for f in s.lx_direct(&body).into_iter().collect::<BTreeSet<_>>() {
            let Some((b, e)) = s.lx_fn(f) else { continue };
            if b != f || e - b > 0x400 || s.lx_callers(f).iter().any(|&c| s.lx_fn(c).map(|x| x.0) != Some(actor)) { continue; }
            let ins = s.lx_body(f, None)?;
            if let Some((bytes, engine)) = plays_once(&ins) { plays.insert((f, bytes, engine)); }
            if let Some(engine) = plays_again(&ins) { rings.insert((f, engine)); }
        }
        let (play, bytes, engine) = one(plays, "voice_sound_play: what the call sounds actor plays once with")?;
        let (ring, same) = one(rings, "voice_sound_loop: what the call sounds actor rings with")?;
        if engine != same { miss!("voice_sounds: {play:#x} and {ring:#x} don't end in the same function"); }
        // (a theme's sound goes without a name, as Discord's own do that aren't one of its files)
        if !may_have_no_name(&body, play) { miss!("voice_sound_play: no caller passes a name that may be null"); }
        Ok(Sounds { play, ring, bytes })
    })
}

/// How voice_sound_play gets a sound's bytes, and the engine's function it passes them on to: with its own self, name and
/// volume as they came, and as bytes either two of its arguments (2) or what a call made of one, which is a Cow (1).
fn plays_once(ins: &[Ins]) -> Option<(i64, u64)> {
    let (flow, calls) = follow(ins);
    for c in calls.iter().filter(|c| c.reg("rsi") == arg("rsi") && c.reg("xmm0") == arg("xmm0")) {
        let Some(engine) = c.target else { continue };
        if c.reg("rcx") != arg("rcx") || c.reg("r8") != arg("r8") { continue; }
        let (form, slots) = match (c.reg("r9"), c.stack.0.clone()) {
            (Some(V::Stack(1)), Some(V::Stack(2))) => (2, 6),
            (Some(V::Ret(a, 0)), Some(V::Ret(b, 1))) if a == b && calls[a].reg("rdi") == Some(V::Stack(1)) && frees_a_cow(ins, flow.frame + 0x10) => (1, 5),
            _ => continue,
        };
        // (the runtime passes on exactly these)
        if stack_args(ins, flow.frame) == (0..slots).collect() { return Some((form, engine)); }
    }
    None
}

/// The engine's function that voice_sound_loop rings with: it gets self and volume as they came, 1 for again and again, and the
/// bytes of the Option<Cow<[u8]>> in r8, which is none when its first word is -2.
fn plays_again(ins: &[Ins]) -> Option<u64> {
    let (flow, calls) = follow(ins);
    if !stack_args(ins, flow.frame).is_empty() { return None; }
    calls.iter().find(|c| {
        let cow = |a: usize| calls[a].at_rdi == [0, 8, 16].map(|at| Some(V::In("r8", at)));
        c.reg("rsi") == arg("rsi") && c.reg("xmm0") == arg("xmm0") && c.reg("rdx") == Some(V::Num(1))
            && matches!((c.reg("r9"), &c.stack.0), (Some(V::Ret(a, 0)), Some(V::Ret(b, 1))) if a == *b && cow(a))
    })?.target
}

/// Whether the word that the argument at [rsp + at] points to is compared with -1: a Cow that is borrowed needs no freeing.
fn frees_a_cow(ins: &[Ins], at: i64) -> bool {
    ins.windows(2).any(|w| w[0].mnemonic == "mov" && w[1].mnemonic == "cmp"
        && rmatch(r"(r\w+), qword ptr \[rsp \+ (0x[0-9a-f]+)\]$", &w[0].op_str)
            .is_some_and(|m| parse_int(&m[2]) == Some(at) && w[1].op_str == format!("qword ptr [{}], -1", &m[1])))
}

/// Whether a caller of `f` gets the name by a cmov, from null or a name.
fn may_have_no_name(ins: &[Ins], f: u64) -> bool {
    ins.iter().enumerate().filter(|(_, x)| target(x) == Some(f))
        .any(|(k, _)| ins[..k].iter().rev().take_while(|x| x.mnemonic != "call").any(|x| x.mnemonic.starts_with("cmov") && x.op_str.starts_with("rcx, ")))
}

fn lottie(s: &Scan, path: &str, what: &str) -> R<u64> {
    let user = one(s.string_funcs(path), &format!("{what}: functions using {path}"))?;
    let body = s.lx_body(user, None)?;
    let mut hits = BTreeSet::new();
    for f in s.lx_direct(&body).into_iter().collect::<BTreeSet<_>>() {
        let Some((b, e)) = s.lx_fn(f) else { continue };
        if b == f && e - b <= 0x200 && starts_an_animation(&s.lx_body(f, None)?) && gets_a_size(&body, f) { hits.insert(f); }
    }
    one(hits, &format!("{what}: what starts {path}"))
}

/// A function whose first call copies the path as it came (rsi, rdx from rdx, rcx), which has no argument on the stack, and
/// puts the size into the animation (out).
fn starts_an_animation(ins: &[Ins]) -> bool {
    let (flow, calls) = follow(ins);
    let Some(first) = calls.first() else { return false };
    let path = first.reg("rsi") == arg("rdx") && first.reg("rdx") == arg("rcx") && matches!(first.reg("rdi"), Some(V::Local(_)));
    path && stack_args(ins, flow.frame).is_empty() && flow.into_out.contains(&V::Arg("xmm0"))
}

/// Whether every call of `f` in `ins` gets a float in xmm0: one loaded for it, or the caller's own argument, which it keeps.
fn gets_a_size(ins: &[Ins], f: u64) -> bool {
    let sites: Vec<usize> = ins.iter().enumerate().filter(|(_, x)| target(x) == Some(f)).map(|(k, _)| k).collect();
    !sites.is_empty() && sites.iter().all(|&k| {
        let from = ins[..k].iter().rposition(|x| x.mnemonic == "call").map_or(0, |c| c + 1);
        match ins[from..k].iter().rfind(|x| x.op_str.starts_with("xmm0, ")) {
            Some(x) => x.mnemonic == "movss",
            None => from == 0 && ins[..k].iter().any(|x| x.mnemonic == "movss" && x.op_str.ends_with("], xmm0")),
        }
    })
}

fn tray(s: &Scan) -> R<u64> {
    let names = TRAY[1..].concat();     // (one after another; the first is short and kept elsewhere)
    let f = one(s.string_funcs(&names), "tray_icon_load: functions using the tray's file names")?;
    let text = |at: u64, len: i64| s.img.read(at, len.clamp(0, 64) as u64).into_owned();
    if !picks_a_file(&s.lx_body(f, None)?, text) { miss!("tray_icon_load: {f:#x} doesn't pick one of its files by the state"); }
    Ok(f)
}

/// Whether the function begins with a table of the six names {pointer, length}, in their order, and takes one of them by sil,
/// which it has no other use for. `text` reads the program.
fn picks_a_file(ins: &[Ins], text: impl Fn(u64, i64) -> Vec<u8>) -> bool {
    let (mut flow, mut picked) = (Flow::new(), None);
    for (k, x) in ins.iter().enumerate() {
        if leaves(x) { return false; }
        if x.mnemonic == "movzx" && x.op_str == "eax, sil" {
            let at = ins.get(k + 1).filter(|y| y.mnemonic == "shl" && y.op_str == "eax, 4").and(ins.get(k + 2))
                .and_then(|y| rmatch(r"xmm\d+, xmmword ptr \[rsp \+ rax \+ (0x[0-9a-f]+)\]$", &y.op_str)).and_then(|m| parse_int(&m[1]));
            picked = at.map(|at| at - flow.depth);
            break;
        }
        if reads_state(x) { return false; }
        flow.step(x);
    }
    let Some(table) = picked else { return false };
    let named = |k: usize| {
        let at = table + 16 * k as i64;
        match (flow.mem.get(&at), flow.mem.get(&(at + 8))) {
            (Some(V::Text(p)), Some(&V::Num(n))) => n == TRAY[k].len() as i64 && text(*p, n) == TRAY[k].as_bytes(),
            _ => false,
        }
    };
    // from there on to where rsi gets something else
    let used = ins.iter().skip_while(|x| x.op_str != "eax, sil").skip(1).find_map(|x| {
        let other = matches!(x.mnemonic.as_str(), "lea" | "mov") && (x.op_str.starts_with("rsi, ") || x.op_str.starts_with("esi, "));
        (other || leaves(x) || reads_state(x)).then_some(!other)
    });
    (0..TRAY.len()).all(named) && used == Some(false)
}

fn reads_state(x: &Ins) -> bool { rmatch(r".*\b(sil|si|esi|rsi)\b", &x.op_str).is_some() }

/// Whether the code goes on elsewhere, or may.
fn leaves(x: &Ins) -> bool { x.mnemonic.starts_with('j') || matches!(x.mnemonic.as_str(), "call" | "ret" | "ud2") }

// ------------------------------------------------------------------ one sprite of a tile

/// Where a sprite has its mask, and the mask its kind, its icon's SVG and the icon's scale: the runtime reads the same places.
const MASK: i64 = 0x280;
const KIND: i64 = 0x50;

/// (the function, whether it is the form with five arguments)
fn tile(s: &Scan) -> R<Arc<(u64, bool)>> {
    s.memo("_lx_tile_paint", || {
        let src = format!("{DESKTOP}mana-gpui/src\\components\\blob_mask\\");
        let mut named = BTreeMap::new();
        for f in s.location_funcs_any(&format!("{src}sprite.rs")) {
            if let Some(five) = draws_in_bounds(&s.lx_body(f, None)?) { named.insert(f, five); }
        }
        let f = one(named.keys().copied(), "tile_paint: what names sprite.rs and draws")?;
        // and from the other side: what gives its mask to the function that makes the pixels of an icon
        let with_callers = |fs: &BTreeSet<u64>| -> BTreeSet<u64> { fs.iter().flat_map(|&f| s.lx_callers(f)).filter_map(|c| s.lx_fn(c).map(|x| x.0)).collect() };
        let mut icons = BTreeSet::new();
        for f in s.location_funcs_any(&format!("{src}raster.rs")) { if reads_an_icon(&s.lx_body(f, None)?) { icons.insert(f); } }
        let mut makers = BTreeSet::new();
        for f in icons.union(&with_callers(&icons)) { if takes_icons_apart(&s.lx_body(*f, None)?) { makers.insert(*f); } }
        let maker = one(makers, "tile_paint: what makes the pixels of a tile's icon")?;
        let mut drawn = BTreeSet::new();
        for f in with_callers(&BTreeSet::from([maker])) { if gives_its_mask(&s.lx_body(f, None)?) { drawn.insert(f); } }
        if drawn != BTreeSet::from([f]) { miss!("tile_paint: {f:#x} by its name, but by what it draws {drawn:x?}"); }
        Ok((f, named[&f]))
    })
}

/// Every instruction of a function from its start to its end with the state before it, as if no branch were taken: what it
/// keeps of its arguments over all of its code.
fn sweep(ins: &[Ins], mut each: impl FnMut(&Flow, &Ins)) -> i64 {
    let mut flow = Flow::new();
    for x in ins {
        each(&flow, x);
        match x.mnemonic.as_str() {
            "call" => { flow.call(x, 0); }
            "ret" => flow.depth = flow.frame,
            _ => flow.step(x),
        }
    }
    flow.frame
}

/// Whether a function draws a sprite: it reads a size (+8, +0xc) from its argument for the bounds, and the scale from that
/// for the window. Some(true) for the form with five arguments. Any other number of arguments is none.
fn draws_in_bounds(ins: &[Ins]) -> Option<bool> {
    let (mut wide, mut high, mut scale) = (Vec::new(), Vec::new(), Vec::new());
    let frame = sweep(ins, |flow, x| {
        if x.mnemonic != "movss" { return; }
        let Some((v, at)) = x.op_str.split_once(", ").and_then(|(_, from)| flow.place(from)) else { return };
        match at { 8 => wide.push(v), 0xc => high.push(v), 0x4000..=0x7fff => scale.push(v), _ => {} }
    });
    let given = |bounds: V, window: V| wide.contains(&bounds) && high.contains(&bounds) && scale.contains(&window);
    let words = stack_args(ins, frame);
    if words == BTreeSet::from([0, 1]) && given(V::Arg("rcx"), V::Stack(0)) { return Some(false); }
    (words.is_empty() && given(V::Arg("rdx"), V::Arg("rcx"))).then_some(true)
}

/// Whether a function gives the mask in its first argument away, after it looked at the mask's kind.
fn gives_its_mask(ins: &[Ins]) -> bool {
    let (mut looked, mut given) = (false, false);
    sweep(ins, |flow, x| {
        let Some((dst, src)) = x.op_str.split_once(", ") else { return };
        looked |= x.mnemonic == "cmp" && src == "3" && flow.place(dst) == Some((V::Arg("rdi"), MASK + KIND));
        given |= x.mnemonic == "lea" && dst == "rsi" && flow.place(src) == Some((V::Arg("rdi"), MASK));
    });
    looked && given
}

/// Whether a function takes kind 4 of the mask in its second argument apart: an icon.
fn takes_icons_apart(ins: &[Ins]) -> bool {
    let kind = format!("eax, byte ptr [rsi + {KIND:#x}]");
    ins.windows(2).any(|w| w[0].mnemonic == "movzx" && w[0].op_str == kind && w[1].mnemonic == "sub" && w[1].op_str == "al, 3")
        && ins.iter().take(60).any(|x| x.mnemonic == "cmp" && x.op_str == "eax, 1")
}

/// Whether a function hands on an icon's SVG, an Arc<[u8]> at +0x18 whose bytes begin at 16, with its length at +0x20, and
/// reads the icon's scale at +0x28.
fn reads_an_icon(ins: &[Ins]) -> bool {
    let from = |to: &str, at: &str| -> BTreeSet<String> {
        ins.iter().filter(|x| x.mnemonic == "mov").filter_map(|x| x.op_str.strip_prefix(to)?.strip_prefix(", qword ptr [")?.strip_suffix(at).map(str::to_string)).collect()
    };
    from("rdx", " + 0x18]").intersection(&from("rcx", " + 0x20]")).any(|r| r != "rsp")
        && ins.iter().any(|x| x.mnemonic == "add" && x.op_str == "rdx, 0x10")
        && ins.iter().any(|x| x.mnemonic == "cvtsi2ss" && rmatch(r"xmm\d+, dword ptr \[r\w+ \+ 0x28\]$", &x.op_str).is_some())
}

// ------------------------------------------------------------------ following arguments

/// What a register or a word on the stack holds.
#[derive(Clone, Debug, PartialEq)]
enum V {
    /// The function's own argument in this register.
    Arg(&'static str),
    /// Its argument on the stack, the n-th from 0.
    Stack(usize),
    /// The word at this place of what the argument in this register points to.
    In(&'static str, i64),
    /// What a call gave back: its number here, and 0 for rax, 1 for rdx.
    Ret(usize, u8),
    /// The address of this place in the function's own stack frame, from rsp at its start.
    Local(i64),
    /// An address in the program.
    Text(u64),
    Num(i64),
}

const ARGS: [&str; 7] = ["rdi", "rsi", "rdx", "rcx", "r8", "r9", "xmm0"];
const KEPT: [&str; 6] = ["rbx", "rbp", "r12", "r13", "r14", "r15"];        // over a call

fn arg(r: &'static str) -> Option<V> { Some(V::Arg(r)) }

/// A call, with what it is given: registers, the first two words on the stack, and the first three of what rdi points to.
struct Call { target: Option<u64>, regs: BTreeMap<String, V>, stack: (Option<V>, Option<V>), at_rdi: [Option<V>; 3] }

impl Call {
    fn reg(&self, r: &str) -> Option<V> { self.regs.get(r).cloned() }
}

/// The function's state while its code is followed in one line.
struct Flow {
    regs: BTreeMap<String, V>,
    /// By place in the frame, as in V::Local: the function's arguments on the stack are at 8, 16, ..
    mem: BTreeMap<i64, V>,
    depth: i64,
    /// The depth once the frame is made.
    frame: i64,
    /// What was written into what the function's rdi points to.
    into_out: Vec<V>,
}

impl Flow {
    fn new() -> Flow {
        let mem = (0..16).map(|k| (8 + 8 * k as i64, V::Stack(k))).collect();
        Flow { regs: ARGS.iter().map(|r| (r.to_string(), V::Arg(r))).collect(), mem, depth: 0, frame: 0, into_out: Vec::new() }
    }

    /// The place `[base + offset]` of an operand, as what the base holds and the offset. With an index: none.
    fn place(&self, op: &str) -> Option<(V, i64)> {
        let m = rmatch(r"(?:\w+ ptr )?\[(\w+)(?: ([+-]) (\w+))?\]$", op)?;
        let off = match m.get(3) { Some(n) => parse_int(n.as_str())? * if &m[2] == "-" { -1 } else { 1 }, None => 0 };
        if &m[1] == "rsp" { return Some((V::Local(-self.depth), off)); }
        Some((self.regs.get(&m[1])?.clone(), off))
    }

    /// The word at `more` after the operand's place.
    fn word(&self, op: &str, more: i64) -> Option<V> {
        match self.place(op)? {
            (V::Local(at), off) => self.mem.get(&(at + off + more)).cloned(),
            (V::Arg(r), off) => Some(V::In(r, off + more)),
            _ => None,
        }
    }

    fn set(&mut self, r: &str, v: Option<V>) {
        match v { Some(v) => { self.regs.insert(r.into(), v); } None => { self.regs.remove(r); } }
    }

    fn store(&mut self, op: &str, more: i64, v: Option<V>) {
        match self.place(op) {
            Some((V::Local(at), off)) => match v {
                Some(v) => { self.mem.insert(at + off + more, v); }
                None => { self.mem.remove(&(at + off + more)); }
            },
            Some((V::Arg("rdi"), _)) => self.into_out.extend(v),
            _ => {}
        }
    }

    fn step(&mut self, x: &Ins) {
        let (dst, src) = x.op_str.split_once(", ").unwrap_or((&x.op_str, ""));
        let num = |s: &str| if s.starts_with("0x") || s.starts_with('-') || s.starts_with(|c: char| c.is_ascii_digit()) { parse_int(s) } else { None };
        let wide = x.op_str.contains("xmmword ptr");
        match x.mnemonic.as_str() {
            "push" => {
                let v = if dst.contains('[') { self.word(dst, 0) } else { self.regs.get(dst).cloned() };
                self.depth += 8;
                match v { Some(v) => { self.mem.insert(-self.depth, v); } None => { self.mem.remove(&-self.depth); } }
            }
            "pop" => { self.depth -= 8; self.set(dst, None); }
            "sub" | "add" if dst == "rsp" => {
                let by = num(src).unwrap_or(0);
                self.depth += if x.mnemonic == "sub" { by } else { -by };
                if x.mnemonic == "sub" && self.frame == 0 { self.frame = self.depth; }
            }
            "cmp" | "test" | "nop" => {}
            "mov" | "movabs" | "movss" | "movups" | "movaps" | "movdqu" | "movdqa" if dst.contains('[') => {
                let v = num(src).map(V::Num).or_else(|| self.regs.get(&whole(src)).cloned());
                if wide {
                    // (the second half of a pair goes with the first)
                    let (a, b) = match v { Some(V::In(r, at)) => (Some(V::In(r, at)), Some(V::In(r, at + 8))), _ => (None, None) };
                    self.store(dst, 0, a);
                    self.store(dst, 8, b);
                } else { self.store(dst, 0, v); }
            }
            "mov" | "movabs" | "movss" | "movups" | "movaps" | "movdqu" | "movdqa" => {
                let v = if src == "rsp" { Some(V::Local(-self.depth)) }
                    else if src.contains('[') { self.word(src, 0).filter(|v| !wide || matches!(v, V::In(..))) }
                    else { num(src).map(V::Num).or_else(|| self.regs.get(&whole(src)).cloned()) };
                self.set(&whole(dst), v);
            }
            "lea" => {
                let v = rip_target(x).map(V::Text).or_else(|| match self.place(src)? { (V::Local(at), off) => Some(V::Local(at + off)), _ => None });
                self.set(&whole(dst), v);
            }
            "xor" if dst == src => self.set(&whole(dst), Some(V::Num(0))),
            _ if dst.contains('[') => self.store(dst, 0, None),
            _ => self.set(&whole(dst), None),
        }
    }

    fn call(&mut self, x: &Ins, number: usize) -> Call {
        let word = |at: i64| self.mem.get(&at).cloned();
        let at_rdi = match self.regs.get("rdi") { Some(&V::Local(at)) => [word(at), word(at + 8), word(at + 16)], _ => [None, None, None] };
        let call = Call { target: target(x), regs: self.regs.clone(), stack: (word(-self.depth), word(-self.depth + 8)), at_rdi };
        self.regs.retain(|r, _| KEPT.contains(&r.as_str()));
        self.regs.insert("rax".into(), V::Ret(number, 0));
        self.regs.insert("rdx".into(), V::Ret(number, 1));
        call
    }
}

/// The function's state and its calls, in one line from its start to its first branch. The one branch that is taken on the way:
/// `cmp .., -2; jne` (or je, not taken), where a Rust value is not none.
fn follow(ins: &[Ins]) -> (Flow, Vec<Call>) {
    let (mut flow, mut calls, mut k) = (Flow::new(), Vec::new(), 0);
    while let Some(x) = ins.get(k) {
        k += 1;
        if x.mnemonic == "call" { let n = calls.len(); calls.push(flow.call(x, n)); continue; }
        if leaves(x) {
            let some = k >= 2 && ins[k - 2].mnemonic == "cmp" && ins[k - 2].op_str.ends_with(", -2");
            match (x.mnemonic.as_str(), some) {
                ("je", true) => continue,
                ("jne", true) => {
                    let to = parse_int(&x.op_str).and_then(|t| ins.iter().position(|y| y.address as i64 == t)).filter(|&t| t > k);
                    match to { Some(t) => { k = t; continue; } None => break }
                }
                _ => break,
            }
        }
        flow.step(x);
    }
    (flow, calls)
}

/// Which of its arguments on the stack a function reads, each from 0. After a return the frame is whole again.
fn stack_args(ins: &[Ins], frame: i64) -> BTreeSet<usize> {
    let (mut depth, mut out) = (0, BTreeSet::new());
    for x in ins {
        if let Some(at) = rmatch(r".*\[rsp \+ (0x[0-9a-f]+|\d+)\]", &x.op_str).and_then(|m| parse_int(&m[1])) {
            if at >= depth + 8 { out.insert(((at - depth - 8) / 8) as usize); }
        }
        match x.mnemonic.as_str() {
            "push" => depth += 8,
            "pop" => depth -= 8,
            "ret" => depth = frame,
            "sub" | "add" => if let Some(by) = x.op_str.strip_prefix("rsp, ").and_then(parse_int) { depth += if x.mnemonic == "sub" { by } else { -by }; },
            _ => {}
        }
    }
    out
}

/// The function that a call goes to.
fn target(x: &Ins) -> Option<u64> {
    (x.mnemonic == "call" && x.op_str.starts_with("0x")).then(|| parse_int(&x.op_str)).flatten().map(|t| t as u64)
}

/// The whole register that `r` is a part of: edx, dx and dl are rdx.
fn whole(r: &str) -> String {
    if r.starts_with("xmm") { return r.into(); }
    if let Some(m) = rmatch(r"(r\d+)[dwb]$", r) { return m[1].into(); }
    let part = r.strip_prefix(['r', 'e']).unwrap_or(r);
    match part {
        "al" | "bl" | "cl" | "dl" => format!("r{}x", &part[..1]),
        "sil" | "dil" | "bpl" => format!("r{}", &part[..2]),
        _ if part.starts_with(|c: char| c.is_ascii_digit()) => format!("r{part}"),
        _ => format!("r{part}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made-up code, one instruction at each address from 0.
    fn code(lines: &[&str]) -> Vec<Ins> {
        lines.iter().enumerate().map(|(i, l)| {
            let (m, o) = l.split_once(' ').unwrap_or((l, ""));
            Ins { address: i as u64, size: 1, mnemonic: m.into(), op_str: o.into() }
        }).collect()
    }
    /// The same with the line `old`, which is there once, as `new`.
    fn with(lines: &[&str], old: &str, new: &str) -> Vec<Ins> {
        assert_eq!(lines.iter().filter(|l| **l == old).count(), 1, "{old}");
        code(&lines.iter().map(|l| if *l == old { new } else { l }).collect::<Vec<_>>())
    }

    // voice_sound_play(.., label len: +0x60, Cow*: +0x68, .., .., ..: +0x80, volume) with 0x50 + 8 bytes of frame
    const COW: &[&str] = &[
        "push rbx", "sub rsp, 0x50", "movss dword ptr [rsp + 4], xmm0", "mov rbx, rcx", "mov ebp, edx", "mov r12, rsi", "mov r13, r8",
        "mov rdi, qword ptr [rsp + 0x68]", "mov eax, dword ptr [rsp + 0x80]", "mov rcx, qword ptr [rsp + 0x70]",
        "mov rdx, qword ptr [rsp + 0x78]", "call 0x7000", "mov r9, rax", "mov rax, rdx", "xor edx, edx", "setne dl",
        "lea r10, [rsp + 0x28]", "lea rdi, [rsp + 8]", "mov rsi, r12", "mov rcx, rbx", "mov r8, r13", "movss xmm0, dword ptr [rsp + 4]",
        "push r10", "push rax",
        "call 0x9000", "add rsp, 0x10", "push qword ptr [rsp + 0x60]", "add rsp, 8", "mov rdi, qword ptr [rsp + 0x68]",
        "cmp qword ptr [rdi], -1", "je 0x20", "call 0x8000", "add rsp, 0x50", "pop rbx", "ret"];
    // and with pointer and length: +0x68, +0x70, .., .., ..: +0x88
    const APART: &[&str] = &[
        "push rbx", "sub rsp, 0x50", "mov r15, rsi", "mov r9, qword ptr [rsp + 0x68]", "mov rax, qword ptr [rsp + 0x70]",
        "mov rdx, qword ptr [rsp + 0x78]", "mov esi, dword ptr [rsp + 0x88]", "mov rdi, qword ptr [rsp + 0x80]", "xor edx, edx",
        "mov r12, rsp", "mov rdi, r12", "mov rsi, r15", "push r10", "push rax", "call 0x9000", "add rsp, 0x10",
        "push qword ptr [rsp + 0x60]", "add rsp, 8", "add rsp, 0x50", "pop rbx", "ret"];

    #[test]
    fn a_sound_is_played_once_with_its_bytes_in_one_argument_or_two() {
        assert_eq!(plays_once(&code(COW)), Some((1, 0x9000)));
        assert_eq!(plays_once(&code(APART)), Some((2, 0x9000)));
        // the name, self or the volume isn't passed on as it came
        assert_eq!(plays_once(&with(COW, "mov rcx, rbx", "mov rcx, rbp")), None);
        assert_eq!(plays_once(&with(COW, "mov r8, r13", "mov r8, rbp")), None);
        assert_eq!(plays_once(&with(COW, "mov rsi, r12", "lea rsi, [r12 + 8]")), None);
        assert_eq!(plays_once(&with(COW, "movss xmm0, dword ptr [rsp + 4]", "movss xmm0, dword ptr [rip + 4]")), None);
        assert_eq!(plays_once(&with(APART, "mov rsi, r15", "mov rsi, rbx")), None);
        // the bytes: of another argument, mixed up, or not a Cow
        assert_eq!(plays_once(&with(COW, "mov rax, rdx", "mov rax, r9")), None);
        assert_eq!(plays_once(&with(COW, "cmp qword ptr [rdi], -1", "cmp qword ptr [rdi], 0")), None);
        assert_eq!(plays_once(&with(APART, "mov r9, qword ptr [rsp + 0x68]", "mov r9, qword ptr [rsp + 0x70]")), None);
        // one argument more or fewer than the runtime passes on
        assert_eq!(plays_once(&with(COW, "mov eax, dword ptr [rsp + 0x80]", "mov eax, dword ptr [rsp + 0x88]")), None);
        assert_eq!(plays_once(&with(APART, "mov esi, dword ptr [rsp + 0x88]", "xor esi, esi")), None);
        // a branch before it: nothing is known after that
        assert_eq!(plays_once(&with(COW, "mov ebp, edx", "je 0x5")), None);
    }

    const RING: &[&str] = &[
        "push rbx", "sub rsp, 0x80", "mov r12, r8", "movss dword ptr [rsp + 0x2c], xmm0", "mov r14, rsi", "call 0x6000",
        "mov rax, qword ptr [r12]", "cmp rax, -2", "jne 0xb", "call 0x6001", "jmp 0x1b",
        "movups xmm0, xmmword ptr [r12 + 8]", "mov rdi, rsp", "mov qword ptr [rdi], rax", "movups xmmword ptr [rdi + 8], xmm0", "call 0x7000",
        "mov r9, rax", "mov rax, rdx", "mov rsi, r14", "mov edx, 1", "movss xmm0, dword ptr [rsp + 0x2c]", "push r10", "push rax",
        "call 0x9000", "add rsp, 0x10", "add rsp, 0x80", "pop rbx", "ret"];

    #[test]
    fn the_ring_is_played_again_and_again_with_the_bytes_it_may_have() {
        assert_eq!(plays_again(&code(RING)), Some(0x9000));
        assert_eq!(plays_again(&with(RING, "cmp rax, -2", "cmp rax, -1")), None);          // another way to say none
        assert_eq!(plays_again(&with(RING, "mov edx, 1", "mov edx, 0")), None);            // once
        assert_eq!(plays_again(&with(RING, "mov r12, r8", "mov r12, r9")), None);          // of another argument
        assert_eq!(plays_again(&with(RING, "movups xmm0, xmmword ptr [r12 + 8]", "movups xmm0, xmmword ptr [r12 + 0x10]")), None);
        assert_eq!(plays_again(&with(RING, "mov rsi, r14", "mov rsi, rbx")), None);
        assert_eq!(plays_again(&with(RING, "push r10", "push qword ptr [rsp + 0x90]")), None);      // it has an argument on the stack
        assert_eq!(plays_again(&code(COW)), None);
        assert_eq!(plays_once(&code(RING)), None);
    }

    // tile_paint(sprite, state, -, bounds, -, -, window: +0x50, app: +0x58) with 0x40 + 8 bytes of frame
    const EIGHT: &[&str] = &[
        "push rbx", "sub rsp, 0x40", "mov qword ptr [rsp + 8], rcx", "mov r13, rdi", "mov r12, qword ptr [rsp + 0x50]", "mov rbp, qword ptr [rsp + 0x58]",
        "call 0x7000", "mov rax, qword ptr [rsp + 8]", "movss xmm0, dword ptr [rax + 8]", "movss xmm1, dword ptr [rax + 0xc]",
        "movss xmm0, dword ptr [r12 + 0x43d8]", "cmp byte ptr [r13 + 0x2d0], 3", "jae 0xe", "lea rsi, [r13 + 0x280]", "add rsp, 0x40", "pop rbx", "ret"];
    // tile_paint_5(sprite, state, bounds, window, app)
    const FIVE: &[&str] = &[
        "push rbx", "sub rsp, 0x40", "mov r14, rdx", "mov r13, rdi", "mov r12, rcx", "mov rbp, r8", "call 0x7000",
        "movss xmm0, dword ptr [r14 + 8]", "movss xmm1, dword ptr [r14 + 0xc]", "movss xmm0, dword ptr [r12 + 0x57d8]", "add rsp, 0x40", "pop rbx", "ret"];

    #[test]
    fn a_sprite_is_drawn_in_its_bounds_in_one_of_two_forms() {
        assert_eq!(draws_in_bounds(&code(EIGHT)), Some(false));
        assert_eq!(draws_in_bounds(&code(FIVE)), Some(true));
        // the bounds or the window is another argument
        assert_eq!(draws_in_bounds(&with(EIGHT, "mov qword ptr [rsp + 8], rcx", "mov qword ptr [rsp + 8], rdx")), None);
        assert_eq!(draws_in_bounds(&with(EIGHT, "mov r12, qword ptr [rsp + 0x50]", "mov r12, r9")), None);
        assert_eq!(draws_in_bounds(&with(FIVE, "mov r14, rdx", "mov r14, r8")), None);
        assert_eq!(draws_in_bounds(&with(FIVE, "mov r12, rcx", "mov r12, r9")), None);
        assert_eq!(draws_in_bounds(&with(FIVE, "movss xmm1, dword ptr [r14 + 0xc]", "nop")), None);
        // an argument more than the runtime passes on
        assert_eq!(draws_in_bounds(&with(EIGHT, "jae 0xe", "mov rdx, qword ptr [rsp + 0x60]")), None);
        assert_eq!(draws_in_bounds(&with(FIVE, "mov rbp, r8", "mov rbp, qword ptr [rsp + 0x50]")), None);
    }

    #[test]
    fn a_sprites_mask_and_its_icon_are_where_the_runtime_reads_them() {
        assert!(gives_its_mask(&code(EIGHT)) && !gives_its_mask(&code(FIVE)));
        assert!(!gives_its_mask(&with(EIGHT, "cmp byte ptr [r13 + 0x2d0], 3", "cmp byte ptr [r13 + 0x2d8], 3")));
        assert!(!gives_its_mask(&with(EIGHT, "lea rsi, [r13 + 0x280]", "lea rsi, [r13 + 0x288]")));
        assert!(!gives_its_mask(&with(EIGHT, "mov r13, rdi", "mov r13, rsi")));
        const MAKER: &[&str] = &["movzx eax, byte ptr [rsi + 0x50]", "sub al, 3", "movzx eax, al", "cmp eax, 1", "jne 0x9",
            "cvtsi2ss xmm1, dword ptr [r15 + 0x28]", "mov rdx, qword ptr [r15 + 0x18]", "mov rcx, qword ptr [r15 + 0x20]", "add rdx, 0x10"];
        assert!(takes_icons_apart(&code(MAKER)) && reads_an_icon(&code(MAKER)));
        assert!(!takes_icons_apart(&with(MAKER, "sub al, 3", "sub al, 2")) && !takes_icons_apart(&with(MAKER, "cmp eax, 1", "cmp eax, 2")));
        for (old, new) in [("mov rdx, qword ptr [r15 + 0x18]", "mov rdx, qword ptr [r15 + 0x10]"), ("mov rcx, qword ptr [r15 + 0x20]", "mov rcx, qword ptr [rbx + 0x20]"),
                           ("add rdx, 0x10", "add rdx, 8"), ("cvtsi2ss xmm1, dword ptr [r15 + 0x28]", "nop")] {
            assert!(!reads_an_icon(&with(MAKER, old, new)), "{new}");
        }
    }

    #[test]
    fn a_name_may_be_null_where_it_is_chosen() {
        const CALLER: &[&str] = &["mov ecx, 0", "cmovne rcx, r15", "mov r8, rax", "call 0x5000", "mov rcx, rbx", "call 0x5000"];
        assert!(may_have_no_name(&code(CALLER), 0x5000));
        assert!(!may_have_no_name(&code(CALLER), 0x5001));
        assert!(!may_have_no_name(&with(CALLER, "cmovne rcx, r15", "mov rcx, r15"), 0x5000));
        assert!(!may_have_no_name(&with(CALLER, "mov r8, rax", "call 0x4000"), 0x5000));            // for another call
    }

    const START: &[&str] = &[
        "push r14", "push rbx", "sub rsp, 0x48", "movss dword ptr [rsp + 4], xmm0", "mov r14, rsi", "mov rbx, rdi",
        "movups xmm0, xmmword ptr [rsi]", "movaps xmmword ptr [rsp + 0x20], xmm0", "lea rdi, [rsp + 8]", "mov rsi, rdx", "mov rdx, rcx",
        "call 0x7000", "movss xmm0, dword ptr [rsp + 4]", "movss dword ptr [rbx + 0x78], xmm0", "add rsp, 0x48", "pop rbx", "pop r14", "ret"];

    #[test]
    fn an_animation_starts_with_a_copy_of_its_path() {
        assert!(starts_an_animation(&code(START)));
        assert!(!starts_an_animation(&with(START, "mov rsi, rdx", "mov rsi, r14")));
        assert!(!starts_an_animation(&with(START, "mov rdx, rcx", "mov edx, 0x25")));
        assert!(!starts_an_animation(&with(START, "movss dword ptr [rbx + 0x78], xmm0", "nop")));               // no size
        assert!(!starts_an_animation(&with(START, "movss dword ptr [rbx + 0x78], xmm0", "movss dword ptr [r14 + 0x78], xmm0")));
        assert!(!starts_an_animation(&with(START, "mov r14, rsi", "mov r14, qword ptr [rsp + 0x60]")));         // another argument
    }

    #[test]
    fn an_animation_gets_its_size() {
        const USER: &[&str] = &["lea rdx, [rip + 0x100]", "mov ecx, 0x25", "movss xmm0, dword ptr [rip + 0x200]", "lea rdi, [rsp + 8]", "call 0x5000"];
        assert!(gets_a_size(&code(USER), 0x5000));
        assert!(!gets_a_size(&code(USER), 0x5001));
        assert!(!gets_a_size(&with(USER, "movss xmm0, dword ptr [rip + 0x200]", "movaps xmm0, xmm1"), 0x5000));
        assert!(!gets_a_size(&with(USER, "lea rdi, [rsp + 8]", "call 0x6000"), 0x5000));
        // the caller's own
        const ROW: &[&str] = &["push rbx", "movss dword ptr [rsp + 4], xmm0", "call 0x5000"];
        assert!(gets_a_size(&code(ROW), 0x5000));
        assert!(!gets_a_size(&with(ROW, "movss dword ptr [rsp + 4], xmm0", "nop"), 0x5000));
        assert!(!gets_a_size(&with(ROW, "push rbx", "call 0x6000"), 0x5000));
    }

    /// The names' addresses in `tray_code`: 0x1000, 0x2000, ..
    fn names(at: u64, len: i64) -> Vec<u8> {
        let name = TRAY.get((at / 0x1000) as usize - 1).copied().unwrap_or("");
        format!("{name}sharp texts go on").into_bytes()[..len as usize].to_vec()
    }
    fn tray_code(order: [u64; 6], tail: &[&str]) -> Vec<Ins> {
        let mut out: Vec<String> = ["push rbx", "sub rsp, 0x148", "mov ebp, ecx", "mov r14d, edx", "mov rbx, rdi"].map(String::from).to_vec();
        for (k, n) in order.iter().enumerate() {
            out.push(format!("lea rax, [rip + {:#x}]", (n + 1) * 0x1000 - out.len() as u64 - 1));
            out.push(format!("mov qword ptr [rsp + {:#x}], rax", 0x50 + 16 * k));
            out.push(format!("mov qword ptr [rsp + {:#x}], {:#x}", 0x58 + 16 * k, TRAY[*n as usize].len()));
        }
        out.extend(tail.iter().map(|l| l.to_string()));
        code(&out.iter().map(String::as_str).collect::<Vec<_>>())
    }

    #[test]
    fn the_tray_picks_one_of_six_files() {
        const PICK: &[&str] = &["movzx eax, sil", "shl eax, 4", "movups xmm0, xmmword ptr [rsp + rax + 0x50]", "lea rsi, [rip + 0x10]", "call 0x7000", "ret"];
        let own = [0, 1, 2, 3, 4, 5];
        assert!(picks_a_file(&tray_code(own, PICK), names));
        assert!(!picks_a_file(&tray_code([0, 2, 1, 3, 4, 5], PICK), names));                        // another order
        for (at, line) in [(0, "movzx eax, dl"), (1, "shl eax, 3"), (2, "movups xmm0, xmmword ptr [rsp + rax + 0x60]"),
                           (3, "mov rdi, rsi"), (3, "call 0x7000"), (3, "je 0x40")] {               // ..., the state is used once more, or may be
            let mut tail = PICK.to_vec();
            tail[at] = line;
            assert!(!picks_a_file(&tray_code(own, &tail), names), "{line}");
        }
        assert!(!picks_a_file(&tray_code(own, PICK), |at, len| names(at ^ 0x3000, len)));
        assert!(!picks_a_file(&tray_code(own, &[]), names));
    }
}
