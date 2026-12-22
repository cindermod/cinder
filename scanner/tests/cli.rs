//! `cinder-scan scan` of a Windows build the way the map tools call it: `--out map --errors errors
//! --sha256 HEX --progress`.
use serde_json::Value;
use std::process::Command;

mod win_build;
use win_build::{lea, Build, RDATA};

#[test]
fn a_windows_scan_as_the_map_tools_run_it() {
    // two functions refer to "invalid Content-Type", one of them to "application/json" too:
    // rest_encode_body is found by its anchor rule
    let mut b = Build::new(b"invalid Content-Type\0\0\0\0application/json\0");
    let one = b.next() as u64;
    b.func(&[lea(one, RDATA), vec![0xc3]].concat());
    let two = b.next() as u64;
    b.func(&[lea(two, RDATA), lea(two + 7, RDATA + 24), vec![0xc3]].concat());
    let sha = "0123456789abcdef".repeat(4);
    b.with_file(|exe| {
        let (map, errors) = (format!("{exe}.map"), format!("{exe}.errors"));
        let r = Command::new(env!("CARGO_BIN_EXE_cinder-scan"))
            .args(["scan", exe, "--out", &map, "--errors", &errors, "--sha256", &sha, "--progress"]).output().unwrap();
        let read = |p: &str| { let v: Value = serde_json::from_slice(&std::fs::read(p).unwrap()).unwrap(); std::fs::remove_file(p).unwrap(); v };
        assert!(r.status.success(), "{}", String::from_utf8_lossy(&r.stderr));
        let (map, errors) = (read(&map), read(&errors));

        assert_eq!(map["version"], "win-x64-0123456789ab");
        assert_eq!(map["symbols"], serde_json::json!({"rest_encode_body": {"rva": two, "head": map["symbols"]["rest_encode_body"]["head"]}}));
        assert_eq!(map["symbols"]["rest_encode_body"]["head"].as_str().unwrap().len(), 32);
        assert_eq!(map["fallbacks"]["rest_encode_body"]["by"], "anchor");
        assert!(map["fields"].is_object());

        // progress: the names first, a look at each, a hit for the one found
        let lines: Vec<Value> = String::from_utf8(r.stdout).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let names: Vec<&str> = lines[0]["names"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).collect();
        let looks: Vec<&Value> = lines.iter().filter_map(|l| l.get("look")).collect();
        assert_eq!(looks.len(), names.len());
        assert!(looks.iter().enumerate().all(|(i, l)| l[0] == i && l[1] == names.len() && names.contains(&l[2].as_str().unwrap())));
        assert_eq!(lines.iter().filter_map(|l| l.get("hit")).collect::<Vec<_>>(), [&serde_json::json!(["rest_encode_body", two])]);

        // an error [name, why] for every other symbol
        let failed: Vec<&str> = errors.as_array().unwrap().iter().map(|e| { assert!(e[1].is_string()); e[0].as_str().unwrap() }).collect();
        assert!(names.iter().all(|n| failed.contains(n) != (*n == "rest_encode_body")), "{failed:?}");

        // the summary line has the memory it used, on every system
        let summary = String::from_utf8(r.stderr).unwrap();
        let peak = summary.split("peak RSS ").nth(1).and_then(|t| t.split(' ').next()).unwrap().parse::<u64>().unwrap();
        if cfg!(any(windows, target_os = "linux")) { assert!(peak > 0, "{summary}"); }
    });
}
