// What stays of a file's name when it is hidden (js/cinder/fileTypes.js): an ending that says what kind of file it is, and
// nothing that could be part of a name.
import { endingOf } from "../js/cinder/fileTypes.js";
import { check, done } from "./harness.mjs";

const each = names => names.map(n => endingOf(n));
check("a name's last part is no ending", each(["2026-12-22 J.Smith", "Dr.Anna", "contract.Anna", "Contract v1.2 Anna Svensson", "J.Berg", "K.Max", "A.Ma", "Anna.Svensson", "Anna", "Anna."]), Array(10).fill(""));
check("a name that begins with its only dot is all name", each([".anna", ".png", ".gitignore"]), ["", "", ""]);
check("known ones stay, as they are written", each(["a.png", "a.JPEG", "a b.HEIC", "a.b.c.pdf", "a.mp3", "a.7z", "a.docx", "a.cpp"]), [".png", ".JPEG", ".HEIC", ".pdf", ".mp3", ".7z", ".docx", ".cpp"]);
check("longer ones as well", each(["a.torrent", "a.SQLite3", "a.gradle", "a.unitypackage", "a.mcworld", "a.crdownload"]), [".torrent", ".SQLite3", ".gradle", ".unitypackage", ".mcworld", ".crdownload"]);
check("a packed one keeps what is in it, but no name", each(["a.tar.gz", "a.TAR.XZ", "a.sql.gz", "anna.gz", "contract.Anna.gz", "J.Smith.tar.gz"]), [".tar.gz", ".TAR.XZ", ".sql.gz", ".gz", ".gz", ".tar.gz"]);
check("the parts of a split archive", each(["a.zip.001", "a.7z.002", "a.r00", "a.R15", "a.z01", "a.part1.rar", "a.part001.RAR", "a.part2.exe", "a.vol03+04.par2", "a.tar.gz.003", "a.001"]), [".zip.001", ".7z.002", ".r00", ".R15", ".z01", ".part1.rar", ".part001.RAR", ".part2.exe", ".vol03+04.par2", ".tar.gz.003", ".001"]);
check("but no name in front of them", each(["J.Smith.001", "J.Smith.r00", "J.Smith.part1.rar", "contract.Anna.zip.001", ".part1.rar"]), [".001", ".r00", ".part1.rar", ".zip.001", ".rar"]);
check("more of what people send", each(["a.ova", "a.pst", "a.kdbx", "a.rvt", "a.rmvb", "a.ac3", "a.mxf", "a.indd", "a.sldprt", "a.vmdk", "a.dcm", "a.mbox"]), [".ova", ".pst", ".kdbx", ".rvt", ".rmvb", ".ac3", ".mxf", ".indd", ".sldprt", ".vmdk", ".dcm", ".mbox"]);
check("an unusual one goes", each(["a.foo", "a.image", "a.v2x"]), ["", "", ""]);
check("letters that only look like it, a space, something unreadable", each(["a.p\u0301ng", "a.png ", "a.pn g", "a.\u202egnp", "a.png\n"]), ["", "", "", "", ""]);
done();
