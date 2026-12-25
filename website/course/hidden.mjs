// A backtick in a word of the reader's would end the `code` that a text puts around it. So this sign, which nobody types,
// goes in for it, and the page shows a backtick again.
export const HIDDEN = '\uE000';
export const inCode = (text) => text.replaceAll('`', HIDDEN);
