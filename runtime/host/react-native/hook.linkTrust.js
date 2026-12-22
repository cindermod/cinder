// "Leaving Discord": Discord asks its MaskedLinkStore whether a link goes to a domain the user trusts. With the
// choice links.trusted the answer is yes for every one.
// Nothing else is touched: Discord's list of blocked sites comes before this question, links with another
// scheme than http(s) have one of their own, and so have files that can run code.
import { choice } from "./lib/choices.js";

export default cinder => ({
    late: true,   // with the first message or link
    module(exports, { path }) {
        if (path !== "stores/MaskedLinkStore.tsx") return;
        const store = cinder.value(exports, "default"), type = store && Object.getPrototypeOf(store);
        const trusted = cinder.value(type, "isTrustedDomain");
        if (typeof trusted !== "function") return cinder.missing();
        cinder.replace(type, "isTrustedDomain", function () { return choice("links.trusted") === true || trusted.apply(this, arguments); });
        cinder.ready();
    },
});
