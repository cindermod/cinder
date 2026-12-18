// Makes Node look like Cinder's QuickJS where plugins trip over the difference: QuickJS has no
// Intl, only the Collator shim from js/cinder/collate.js, so Intl.DateTimeFormat, NumberFormat
// and the rest are missing. A plugin that uses them works under Node and fails to load in Cinder.
// Date and Number toLocale*String() still work in QuickJS (with fixed en-US output).
// run_all.mjs loads this before every test; a test can also import it itself.
globalThis.Intl = { Collator: Intl.Collator };
