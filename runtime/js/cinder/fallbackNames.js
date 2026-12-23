// The file endings rule (cinder/fileTypes) for js/cinder.js, which can't import: what stays of a
// file's name in the neutral names a request goes with when its check ran out of time (httpBody's
// fallback). One rule for both, so they never differ.
import { endingOf } from "cinder/fileTypes";

globalThis.__cinder.fileEndingOf = endingOf;
