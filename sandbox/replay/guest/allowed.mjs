// Says whether a replay run may start here, and changes nothing. start.ps1 asks it first.
import { assertFresh, assertSealed } from "../seal.mjs";
try { assertSealed(); assertFresh(); } catch (e) { console.log(e.message); process.exit(2); }
