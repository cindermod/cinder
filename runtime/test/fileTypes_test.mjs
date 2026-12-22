// What stays of a file's name when it is hidden (js/cinder/fileTypes.js): an ending that says what kind of file it is, and
// nothing that could be part of a name, a date or a version. All names here are made up.
import { endingOf } from "../js/cinder/fileTypes.js";
import { check, done, ok } from "./harness.mjs";

const all = (what, names) => check(what, Object.fromEntries(Object.keys(names).map(n => [n, endingOf(n)])), names);
const none = (what, names) => all(what, Object.fromEntries(names.map(n => [n, ""])));
none("a name's last part is no ending", ["2026-12-22 J.Smith", "Dr.Anna", "contract.Anna", "Contract v1.2 Anna Svensson", "J.Berg", "K.Max", "A.Ma", "Photo Anna.M", "Anna.S", "Anna.Z", "Anna.Svensson", "Anna", "Anna.", "Anna..", ""]);
none("a date", ["Arztbrief 03.12.24", "Anna 12.05.90", "Anna 12.05", "Anna 3.4.1990", "1990.04.03", "Letter 2024.12", "03.12.024", "Anna 12.May", "Anna 3.dec.24", "12.05.90.", "Anna.12.05.001", "2024-12-03T10.15.30", "Anna.120590"]);
none("a version", ["Report 1.2.3", "Report v2.10", "report.1.2.rc1", "lib.so.1.2.3", "a.v2", "a.1", "a.7", "a.001", "J.Smith.001", "a.0000"]);
none("a number, whatever other ending is in front of it", ["a.pdf.001", "a.mkv.001", "a.txt.24", "a.zip.1", "a.zip.24", "a.zip.2024", "a.zip.0001", "a.zip.001.24", "a.z00"]);
none("only an ending is all name", [".anna", ".png", ".gitignore", ".001", ".zip.001", ".r00", ".part1", "."]);
none("an unusual one goes", ["a.foo", "a.image", "a.v2x", "a.part1", "a.vol1+2"]);
none("letters that only look like one, a space, something unreadable", ["a.p\u0301ng", "a.png ", "a.pn g", "a.\u202egnp", "a.png\n", "a.\u0660\u0661", "a.zip.\u0660\u0660\u0661"]);
all("known ones stay, as they are written", { "a.png": ".png", "a.JPEG": ".JPEG", "a b.HEIC": ".HEIC", "a.b.c.pdf": ".pdf", "a.mp3": ".mp3", "a.7z": ".7z", "a.docx": ".docx", "a.cpp": ".cpp", "a.c": ".c", "a..png": ".png" });
all("also after a date, a version or a name", { "Anna 12.05.90.pdf": ".pdf", "Arztbrief 03.12.24.docx": ".docx", "app-1.2.3.zip": ".zip", "app-1.2.3.tar.gz": ".tar.gz", "Dr.Anna.Svensson.jpg": ".jpg" });
all("longer ones as well", { "a.torrent": ".torrent", "a.SQLite3": ".SQLite3", "a.gradle": ".gradle", "a.unitypackage": ".unitypackage", "a.mcworld": ".mcworld", "a.crdownload": ".crdownload" });
all("a packed one keeps what is in it when that is known", { "a.tar.gz": ".tar.gz", "a.TAR.XZ": ".TAR.XZ", "a.sql.gz": ".sql.gz", "anna.gz": ".gz", "contract.Anna.gz": ".gz", "Anna 12.05.90.gz": ".gz", "J.Smith.tar.gz": ".tar.gz", ".tar.gz": ".gz" });
all("others don't come in twos", { "a.pdf.exe": ".exe", "a.d.ts": ".ts", "a.Anna.pdf.zip": ".zip" });
all("the parts of a split archive", { "a.zip.001": ".zip.001", "a.7z.002": ".7z.002", "a.tar.gz.003": ".tar.gz.003", "a.tar.7z.001": ".7z.001", "a.r00": ".r00", "a.R15": ".R15", "a.z01": ".z01", "a.part1.rar": ".part1.rar", "a.part001.RAR": ".part001.RAR", "a.part2.exe": ".part2.exe", "a.vol03+04.par2": ".vol03+04.par2" });
all("but no name in front of them, and not of other files", { "J.Smith.r00": ".r00", "J.Smith.part1.rar": ".part1.rar", "contract.Anna.zip.001": ".zip.001", ".part1.rar": ".rar", "Anna.part2.pdf": ".pdf", "Anna.part12345.rar": ".rar" });
all("more of what people send", { "a.ova": ".ova", "a.pst": ".pst", "a.kdbx": ".kdbx", "a.rvt": ".rvt", "a.rmvb": ".rmvb", "a.ac3": ".ac3", "a.mxf": ".mxf", "a.indd": ".indd", "a.sldprt": ".sldprt", "a.vmdk": ".vmdk", "a.dcm": ".dcm", "a.mbox": ".mbox" });

const long = "Anna.12.05.90 ".repeat(20000), from = Date.now();
check("very long ones", [`${long}.png`, long, `a.${"b".repeat(100000)}`, `${"a.".repeat(100000)}tar.gz`, `a${".001".repeat(100000)}`, `a${".zip.001".repeat(50000)}`].map(endingOf), [".png", "", "", ".tar.gz", "", ".zip.001"]);
ok("and quickly", Date.now() - from < 2000, `${Date.now() - from} ms`);
done();
