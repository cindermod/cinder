//! The pattern engine and the anchor rules on small made-up Windows builds that hold the real tables'
//! functions: which matches count, copies, what a pattern's pins refuse, and that the scan says when a
//! rule stood in for a finder.
use cinder_scan::finders::{self, util::Scan, Found};
use cinder_scan::patterns;

mod win_build;
use win_build::{lea, Build, RDATA};

/// What the pattern of `name` gives.
fn copies(b: &Build, name: &str) -> Result<Vec<u64>, String> {
    b.open(|img| patterns::copies(&Scan::new(img), name).map(|v| v.to_vec()).map_err(|m| m.msg().to_string()))
}

fn scan(b: &Build, only: &[&str]) -> Found {
    let only: Vec<String> = only.iter().map(|n| n.to_string()).collect();
    b.open(|img| finders::scan(img, Some(&only), false, &mut |_| {}))
}

/// The table's bytes for `name`, with 0 for each open one.
fn bytes(name: &str) -> Vec<u8> {
    let p = finders::windows::TABLES.patterns.iter().find(|p| p.name == name).unwrap();
    p.bytes.split(' ').map(|t| if t == "??" { 0 } else { u8::from_str_radix(t, 16).unwrap() }).collect()
}

/// Sets the rel32 of the 5-byte call at `off` of a function at `at` to go to `to`.
fn call(code: &mut [u8], at: u64, off: usize, to: u64) {
    code[off + 1..off + 5].copy_from_slice(&((to as i64 - (at as i64 + off as i64 + 5)) as i32).to_le_bytes());
}

const ARENA: &[u8] = b"attempted to dereference an ArenaRef";

/// ui_style_mut as the table has it, referring to the string it must refer to.
fn style_mut(b: &mut Build, refers: bool) -> u64 {
    let mut code = bytes("ui_style_mut");
    code.extend([0x80, 0x48, 4, 0, 0]);   // the last instruction: mov rax, [rax + 0x448]
    if refers { code.extend(lea(b.next() as u64 + code.len() as u64, RDATA)); }
    code.push(0xc3);
    b.func(&code)
}

/// ui_gap: its call at 37 must go to ui_style_mut; the second one, at 77, can go anywhere.
fn gap(b: &mut Build, style: u64, other: u64) -> u64 {
    let mut code = bytes("ui_gap");
    let second = 37 + 5 + code[42..].iter().position(|&c| c == 0xe8).unwrap();
    call(&mut code, b.next() as u64, 37, style);
    call(&mut code, b.next() as u64, second, other);
    b.func(&code)
}

#[test]
fn a_match_must_refer_to_what_the_function_did() {
    let mut b = Build::new(ARENA);
    style_mut(&mut b, false);
    assert_eq!(copies(&b, "ui_style_mut"), Err("pattern matched 0 functions".into()));
    let real = style_mut(&mut b, true);
    assert_eq!(copies(&b, "ui_style_mut"), Ok(vec![real]));
}

#[test]
fn a_call_must_go_to_the_named_symbol() {
    let mut b = Build::new(ARENA);
    let style = style_mut(&mut b, true);
    let other = b.func(&[0x31, 0xc0, 0xc3]);
    gap(&mut b, other, other);
    let real = gap(&mut b, style, other);
    assert_eq!(copies(&b, "ui_gap"), Ok(vec![real]));
}

/// Copies of one function count as one: the same code, calling functions that are copies themselves.
#[test]
fn copies_are_one_function_and_others_are_not() {
    let (tiny, else_) = ([0x31, 0xc0, 0xc3], [0x31, 0xdb, 0xc3]);
    for (second, same) in [(tiny, true), (else_, false)] {
        let mut b = Build::new(ARENA);
        let style = style_mut(&mut b, true);
        let (x, y) = (b.func(&tiny), b.func(&second));
        let (one, two) = (gap(&mut b, style, x), gap(&mut b, style, y));
        assert_eq!(copies(&b, "ui_gap"), if same { Ok(vec![one, two]) } else { Err("pattern matched 2 functions".into()) });
        if same { assert_eq!(scan(&b, &["ui_gap"]).symbols[0].1, one, "the first copy is the symbol"); }
    }
}

/// A function without a table entry is found anywhere in the code; any other only at a function's start.
#[test]
fn where_a_pattern_may_match() {
    let mut b = Build::new(ARENA);
    b.func(&[0xc3]);   // a build without a function table is refused
    let mut code = vec![0x90; 5];
    code.extend(bytes("entity_handle_clone"));
    let at = b.leaf(&code);
    assert_eq!(copies(&b, "entity_handle_clone"), Ok(vec![at + 5]));
    b.leaf(&code);
    assert_eq!(copies(&b, "entity_handle_clone"), Err("pattern matched 2 functions".into()), "copies of a leaf function are not compared");

    let mut b = Build::new(ARENA);
    let mut code = bytes("ui_style_mut");
    code.extend([0x80, 0x48, 4, 0, 0]);
    code.extend(lea(b.next() as u64 + code.len() as u64, RDATA));
    b.leaf(&code);
    b.func(&[0xc3]);
    assert_eq!(copies(&b, "ui_style_mut"), Err("pattern matched 0 functions".into()), "no function starts there");
}

/// Two functions refer to "invalid Content-Type", so rest_encode_body's own finder has no one answer;
/// its anchor rule does: only one of them also refers to "application/json".
#[test]
fn the_scan_says_when_a_rule_stood_in() {
    let mut b = Build::new(b"invalid Content-Type\0\0\0\0application/json\0");
    let one = b.next() as u64;
    b.func(&[lea(one, RDATA), vec![0xc3]].concat());
    let two = b.next() as u64;
    b.func(&[lea(two, RDATA), lea(two + 7, RDATA + 24), vec![0xc3]].concat());
    let found = scan(&b, &["rest_encode_body"]);
    assert_eq!((found.symbols[0].0.as_str(), found.symbols[0].1), ("rest_encode_body", two));
    assert_eq!((found.fallbacks.len(), found.errors.len()), (1, 0));
    assert_eq!((found.fallbacks[0].0.as_str(), found.fallbacks[0].1.by), ("rest_encode_body", "anchor"));
    assert_eq!(found.fallbacks[0].1.why, "encode_body: expected 1, found 2");

    // where the rule cannot tell either, both reasons are given
    let three = b.next() as u64;
    b.func(&[lea(three, RDATA), lea(three + 7, RDATA + 24), vec![0xc3]].concat());
    let found = scan(&b, &["rest_encode_body"]);
    assert!(found.symbols.is_empty() && found.fallbacks.is_empty());
    assert_eq!(found.errors[0].1, "encode_body: expected 1, found 3; anchors: 2 functions score 2; best scores 2, needs 4");
}

/// A symbol its own finder finds has no fallback, and one that nothing finds has none either.
#[test]
fn no_fallback_without_need() {
    let mut b = Build::new(b"invalid Content-Type\0");
    let at = b.next() as u64;
    b.func(&[lea(at, RDATA), vec![0xc3]].concat());
    let found = scan(&b, &["rest_encode_body", "theme_current"]);
    assert_eq!((found.symbols.len(), found.fallbacks.len(), found.errors.len()), (1, 0, 1));
    assert_eq!(found.errors[0], ("theme_current".into(), "pattern matched 0 functions".into()));
}
