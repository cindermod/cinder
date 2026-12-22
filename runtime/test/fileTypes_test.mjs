// What stays of a file's name when it is hidden (js/cinder/fileTypes.js): an ending that says what kind of file it is, and
// nothing that could be part of a name.
import { endingOf } from "../js/cinder/fileTypes.js";
import { check, done } from "./harness.mjs";

const each = (names, type) => names.map(n => endingOf(n, type));
check("a name's last part is no ending", each(["2026-12-22 J.Smith", "Dr.Anna", "contract.Anna", "Contract v1.2 Anna Svensson", "J.Berg", "K.Max", "A.Ma", "Anna.Svensson", "Anna", "Anna."]), Array(10).fill(""));
check("a name that begins with its only dot is all name", each([".anna", ".png", ".gitignore"]), ["", "", ""]);
check("known ones stay, as they are written", each(["a.png", "a.JPEG", "a b.HEIC", "a.b.c.pdf", "a.mp3", "a.7z", "a.docx", "a.cpp"]), [".png", ".JPEG", ".HEIC", ".pdf", ".mp3", ".7z", ".docx", ".cpp"]);
check("longer ones as well", each(["a.torrent", "a.SQLite3", "a.gradle", "a.unitypackage", "a.mcworld", "a.crdownload"]), [".torrent", ".SQLite3", ".gradle", ".unitypackage", ".mcworld", ".crdownload"]);
check("a packed one keeps what is in it, but no name", each(["a.tar.gz", "a.TAR.XZ", "a.sql.gz", "anna.gz", "contract.Anna.gz", "J.Smith.tar.gz"]), [".tar.gz", ".TAR.XZ", ".sql.gz", ".gz", ".gz", ".tar.gz"]);
check("an unusual one if the file's type says the same", [endingOf("a.foo", "application/x-foo"), endingOf("a.foo", "application/octet-stream"), endingOf("J.Smith", "image/png"), endingOf("a.image", "image/png"), endingOf("a.foo", 5)], [".foo", "", "", "", ""]);
check("letters that only look like it, a space, something unreadable", each(["a.p\u0301ng", "a.png ", "a.pn g", "a.\u202egnp", "a.png\n"]), ["", "", "", "", ""]);
done();
