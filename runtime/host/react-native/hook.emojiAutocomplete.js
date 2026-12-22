// The list of emoji while typing ":". queryEmojiResults({ query, channel, maxCount, matchComparator }) searches all
// emoji, orders them and cuts the list. Here it is asked for all, so that what is left out or moved up doesn't
// leave the list short. The bar that suggests emoji for a word searches with a matchComparator: it stays.
import { choice } from "./lib/choices.js";

const MOST = 10;   // Discord's own limit where none is given

export default cinder => ({
    late: true,
    module(exports, { path }) {
        if (path !== "utils/AutocompleteUtils.tsx") return;
        const utils = cinder.value(exports, "default"), search = cinder.value(utils, "queryEmojiResults");
        if (typeof search !== "function") return cinder.missing();
        const store = () => cinder.value(cinder.find("modules/emojis/EmojiStore.tsx"), "default");
        const guildOf = channel => (channel && typeof channel.getGuildId === "function" ? channel.getGuildId() : undefined) || null;

        function changed(result, guildId, max) {
            const shown = choice("emojis.shown");
            // Only emoji of servers have a guildId.
            const keep = e => !e.guildId || !shown || shown === "currentServer" && !!guildId && e.guildId === guildId;
            let unlocked = result.emojis.unlocked.filter(keep);
            if (choice("emojis.first") === "favorites") {
                const known = store().getDisambiguatedEmojiContext(guildId), isFavorite = e => known.isFavoriteEmojiWithoutFetchingLatest(e);
                unlocked = unlocked.filter(isFavorite).concat(unlocked.filter(e => !isFavorite(e)));
            }
            return Object.assign({}, result, { emojis: Object.assign({}, result.emojis, { unlocked: max > 0 ? unlocked.slice(0, max) : unlocked, locked: result.emojis.locked.filter(keep) }) });
        }
        cinder.replace(utils, "queryEmojiResults", function (question) {
            if (!question || question.matchComparator || !choice("emojis.first") && !choice("emojis.shown")) return search.apply(this, arguments);
            const { maxCount = MOST } = question;
            try { return changed(search.call(this, Object.assign({}, question, { maxCount: 0 })), guildOf(question.channel), maxCount); } catch (e) { cinder.report("emoji"); }
            return search.apply(this, arguments);
        });
        cinder.ready();
    },
});
