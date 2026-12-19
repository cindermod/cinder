//! The query commands (strings, refs, callers, dis) on the synthetic ELF: one function at 0x100
//! that loads "hello world" (lea at 0x101) and calls itself through the GOT (at 0x108).
use cinder_scan::image::Elf;
use cinder_scan::query::Query;

mod synthetic;
use synthetic::*;

fn with_image<T>(name: &str, f: impl FnOnce(&Elf) -> T) -> T {
    let path = std::env::temp_dir().join(format!("cinder-scan-query-{}-{name}", std::process::id()));
    std::fs::write(&path, F::valid().0).unwrap();
    let img = Elf::open(path.to_str().unwrap(), 2).unwrap();
    let _ = std::fs::remove_file(&path);
    f(&img)
}

#[test]
fn strings_shows_where_a_string_is_and_the_code_using_it() {
    let out = with_image("strings", |img| Query::new(img).strings(&["hello".into(), "absent".into()], 20));
    assert_eq!(out, "\
\"hello\": 1 in .rodata
  0x00000200  \"hello world\"
    0x00000101  fn 0x100+0x1             lea rax, [rip + 0xf8]
\"absent\": 0 in .rodata
");
}

#[test]
fn refs_lists_lea_calls_and_jumps() {
    let (data, code) = with_image("refs", |img| {
        let q = Query::new(img);
        (q.refs(RODATA as u64).unwrap(), q.refs(TEXT as u64).unwrap())
    });
    assert_eq!(data, "0x00000200  .rodata, no function  \"hello world\"\n1 lea/mov, 0 calls, 0 jumps, 0 pointers\n  lea/mov  0x00000101  fn 0x100+0x1             lea rax, [rip + 0xf8]\n");
    // the GOT call is shown as a direct call (as the finders see it)
    assert!(code.contains("0 lea/mov, 1 calls, 0 jumps"), "{code}");
    assert!(code.contains("  call     0x00000108  fn 0x100+0x8             call 0x100\n"), "{code}");
}

#[test]
fn callers_groups_call_sites_by_function() {
    let out = with_image("callers", |img| Query::new(img).callers(TEXT as u64, 3, 200).unwrap());
    // it calls itself: listed once, not followed again
    assert_eq!(out, "fn 0x100 (0x20 bytes)\n1 call sites in 1 functions\n  fn 0x00000100 (0x20 bytes)  at 0x108  (above)\n");
}

#[test]
fn dis_shows_the_function_with_its_targets() {
    let out = with_image("dis", |img| Query::new(img).dis(TEXT as u64 + 8, 0, true).unwrap());
    assert!(out.starts_with("0x100..0x120  fn 0x100\n"), "{out}");
    assert!(out.contains(" 0x00000101  lea     rax, [rip + 0xf8]  ; 0x200 \"hello world\"\n"), "{out}");
    assert!(out.contains(">0x00000108  call    0x100  ; fn 0x100\n"), "{out}");
    let short = with_image("dis-len", |img| Query::new(img).dis(TEXT as u64, 1, false).unwrap());
    assert_eq!(short, "0x100..0x101  fn 0x100\n 0x00000100  push    rbp\n");
}

#[test]
fn addresses_outside_the_image_are_errors() {
    with_image("outside", |img| {
        let q = Query::new(img);
        let past = img.size_of_image + 0x10;
        assert!(q.refs(past).unwrap_err().to_string().contains("past the end of the image"));
        assert!(q.callers(past, 1, 10).is_err());
        assert!(q.dis(past, 16, false).is_err());
        // inside the image but in no function: --func is an error, not a panic
        assert!(q.dis(RODATA as u64, 0, true).is_err());
    });
}
