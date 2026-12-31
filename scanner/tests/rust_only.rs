//! The symbols and fields only cinder-scan looks for (patcher/cinder_symbols.py LINUX_RUST_ONLY and
//! LINUX_RUST_ONLY_FIELDS), each checked on every Phoenix build given against its reference map
//! (tests/golden/linux-<sha12>.json): found where the map has it, at the same address, and missing
//! where the map leaves it out. The Python scan cannot be the oracle for these (it has no finder),
//! so this is their per-symbol check; golden.sh compares the whole map.
//!
//!     CINDER_GOLDEN_BINS="<phoenix binary> <phoenix binary>..." cargo test --release --test rust_only -- --include-ignored
//!
//! The other test reads the menu layouts of the same builds with the finders that builds from 2.0.102221 on
//! need them from (menu_item_* and menu_record_*), and compares them with the runtime's own numbers.
//!
//! The binaries are not in the repo: a plain `cargo test` lists the tests as ignored.
use cinder_scan::image::Elf;
use sha2::{Digest, Sha256};
use std::path::Path;

/// A tuple of names in cinder_symbols.py: `NAME = ( "a", "b", )`, without its comments.
fn py_tuple(text: &str, name: &str) -> Vec<String> {
    let start = text.find(&format!("\n{name} = (")).unwrap_or_else(|| panic!("{name} not in cinder_symbols.py"));
    let body = &text[start + name.len() + 5..].lines().map(|l| l.split('#').next().unwrap()).collect::<Vec<_>>().join("\n");
    let body = &body[..body.find(')').expect("tuple end")];
    body.split(',').map(|s| s.trim().trim_matches('"').to_string()).filter(|s| !s.is_empty()).collect()
}

fn sha256(path: &str) -> String {
    let data = std::fs::read(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
#[ignore = "needs Phoenix binaries: CINDER_GOLDEN_BINS"]
fn rust_only_symbols_match_the_reference_maps() {
    let bins = std::env::var("CINDER_GOLDEN_BINS").unwrap_or_default();
    assert!(!bins.trim().is_empty(), "CINDER_GOLDEN_BINS is not set: no Phoenix binary to check the Rust-only finders on");
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let decls = std::fs::read_to_string(root.join("../patcher/cinder_symbols.py")).unwrap();
    let (names, fields) = (py_tuple(&decls, "LINUX_RUST_ONLY"), py_tuple(&decls, "LINUX_RUST_ONLY_FIELDS"));
    assert!(!names.is_empty());
    let mut bad = Vec::new();
    for bin in bins.split_whitespace() {
        let sha = sha256(bin);
        let golden = root.join(format!("tests/golden/linux-{}.json", &sha[..12]));
        let map: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&golden)
            .unwrap_or_else(|e| panic!("{bin}: no reference map {}: {e}", golden.display()))).unwrap();
        let img = Elf::open(bin, cinder_scan::finders::scan_threads(None).unwrap()).unwrap();
        let found = cinder_scan::finders::scan(&img, None, false, &mut |_| {});
        for n in &names {
            let want = map["symbols"].get(n).map(|s| s["rva"].as_u64().unwrap());
            let got = found.symbols.iter().find(|s| &s.0 == n).map(|s| s.1);
            let err = found.errors.iter().find(|e| &e.0 == n).map(|e| e.1.clone()).unwrap_or_default();
            println!("{n:28} linux-{}: reference {want:x?}, found {got:x?} {err}", &sha[..12]);
            if want != got { bad.push(format!("{n} on linux-{}: reference {want:x?}, found {got:x?} {err}", &sha[..12])); }
        }
        for f in &fields {
            let want = map["fields"].get(f).map(|v| v.as_i64().unwrap());
            let got = found.fields.iter().find(|x| &x.0 == f).map(|x| x.1);
            println!("field {f:22} linux-{}: reference {want:?}, found {got:?}", &sha[..12]);
            if want != got { bad.push(format!("field {f} on linux-{}: reference {want:?}, found {got:?}", &sha[..12])); }
        }
    }
    assert!(bad.is_empty(), "{}", bad.join("\n"));
}

/// The runtime knows the layouts up to 2.0.102220 by their sizes (runtime/core/menu_layout.h and
/// menu_item_style.h), so no field says them; what the finders read there must be the same.
#[test]
#[ignore = "needs Phoenix binaries: CINDER_GOLDEN_BINS"]
fn the_menu_layouts_the_runtime_knows_are_read_from_the_code_too() {
    use cinder_scan::finders::{layout::ItemLayout, navmenus, util::Scan};
    let bins = std::env::var("CINDER_GOLDEN_BINS").unwrap_or_default();
    assert!(!bins.trim().is_empty(), "CINDER_GOLDEN_BINS is not set: no Phoenix binary to read menus from");
    for bin in bins.split_whitespace() {
        let img = Elf::open(bin, cinder_scan::finders::scan_threads(None).unwrap()).unwrap();
        let s = Scan::new(&img);
        // From 2.0.102221 on the fields say them, and the reference maps hold those.
        if !navmenus::item_fields(&s).unwrap().is_empty() { continue; }
        // Items of 0x220 bytes and records of 0x4b0, which all of them have.
        let item = navmenus::item_layout(&s).unwrap_or_else(|e| panic!("{bin}: {e:?}"));
        assert_eq!(item, ItemLayout { label: 0xb0, id: 0xc8, icon: 0x1f8, icon_2: None, disabled: 0x203, danger: 0x20e }, "{bin}");
        assert_eq!(navmenus::record(&s).unwrap_or_else(|e| panic!("{bin}: {e:?}")),
                   navmenus::Record { label: 0x1b8, id: 0x1a0, disabled: 0x49e, danger: 0x4aa }, "{bin}");
        // The emoji picker's menu is made of the same records there; the maps don't have its functions.
        let picker = navmenus::picker(&s).unwrap_or_else(|e| panic!("{bin}: {e:?}"));
        assert_eq!((picker.icon, picker.icon_2), (0x496, None), "{bin}");
        assert!(navmenus::item_fields(&s).unwrap().is_empty() && navmenus::record_fields(&s).unwrap().is_empty(), "{bin}");
    }
}

/// Since 2.0.102251 builds lost the source file names that some finders went by. The other ways to the same
/// functions have to give the reference maps' addresses on the builds before.
#[test]
#[ignore = "needs Phoenix binaries: CINDER_GOLDEN_BINS"]
fn functions_that_lost_their_file_names_are_found_without_them_too() {
    use cinder_scan::finders::{native, navmenus, settings, sites, util::Scan};
    let bins = std::env::var("CINDER_GOLDEN_BINS").unwrap_or_default();
    assert!(!bins.trim().is_empty(), "CINDER_GOLDEN_BINS is not set: no Phoenix binary to look in");
    for bin in bins.split_whitespace() {
        let golden = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/golden/linux-{}.json", &sha256(bin)[..12]));
        let map: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&golden).unwrap()).unwrap();
        let img = Elf::open(bin, cinder_scan::finders::scan_threads(None).unwrap()).unwrap();
        let s = Scan::new(&img);
        for (name, found) in [("menu_user_kind_build", navmenus::user_kind_by_strings(&s)), ("ui_site_chatbar_send", sites::send_by_kind(&s)),
                              ("ui_text_input_placeholder", native::text_input_placeholder(&s))] {
            assert_eq!(Some(found.unwrap_or_else(|e| panic!("{bin}: {e:?}"))), map["symbols"][name]["rva"].as_u64(), "{name} in {bin}");
        }
        let (page, dispatch) = settings::page_and_dispatch(&s).unwrap_or_else(|e| panic!("{bin}: {e:?}"));
        assert_eq!((Some(dispatch), Some(page)), (map["symbols"]["settings_page_dispatch"]["rva"].as_u64(), map["fields"]["settings_page_off"].as_u64()), "{bin}");
    }
}
