// Gives a held run an order from outside the sandbox:  node talk.mjs <run>/out/ctl.sock < code
// Prints what the code said and checked, and its value: 0, or 1 when it threw or a check in it failed. "--stop" instead of code ends the run.
import net from "node:net";
import fs from "node:fs";

const [file, what] = process.argv.slice(2);
const socket = net.connect(file);
socket.on("error", e => { console.error(`no run listens there (${e.code})`); process.exit(6); });
let text = "";
socket.on("data", d => { text += d; });
socket.on("end", () => {
    if (!text) { console.error("the run ended meanwhile: see run.txt"); process.exit(5); }
    const { said, value, error, failed } = JSON.parse(text);
    for (const s of said) console.log(s);
    if (error) { console.error(error); process.exit(1); }
    if (value !== "undefined") console.log(value);
    if (failed) process.exitCode = 1;
});
socket.end(JSON.stringify(what === "--stop" ? { stop: true } : { code: fs.readFileSync(0, "utf8") }));
