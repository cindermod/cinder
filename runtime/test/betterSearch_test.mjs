// Node test: BetterSearch. Vencord's extra search filters, typed into Phoenix's search box as text,
// are taken out of the search request's `content` and sent as their own parameters (through the
// "url" HTTP handlers, js/cinder.js rewriteUrl).
// Run: node runtime/test/betterSearch_test.mjs (needs npm install in runtime/tools).
import { bootCinder, bundle, check, done } from "./harness.mjs";

const C = bootCinder({ now: () => 1000, pluginEnabled: () => true });
const { default: Plugin, extractFilters, rewriteSearch } = await bundle("plugins/betterSearch");
C.sync();

const ID = "123456789012345678", ID2 = "876543210987654321";
const q = url => [...new URL("https://x" + url).searchParams];

// ---- the text ----------------------------------------------------------------------------------
check("every filter, Vencord's keys and values", extractFilters(
    `includeNsfw:true repliedToMessageId:${ID} repliedToUserId:${ID} mentionsRoleId:${ID} mentionEveryone:false ` +
    `embedType:image embedProvider:YouTube commandId:${ID} commandName:ban slop:7`).params,
    [["include_nsfw", "true"], ["replied_to_message_id", ID], ["replied_to_user_id", ID], ["mentions_role_id", ID], ["mention_everyone", "false"],
     ["embed_type", "image"], ["embed_provider", "YouTube"], ["command_id", ID], ["command_name", "ban"], ["slop", "7"]]);
check("the rest of the text is kept, spaces tidied", extractFilters(`hello  repliedToUserId:${ID}   world`), { content: "hello world", params: [["replied_to_user_id", ID]] });
check("names in any case, a space after the colon", extractFilters(`INCLUDENSFW: TRUE cat`), { content: "cat", params: [["include_nsfw", "true"]] });
check("not a valid value: left in the text", extractFilters(`repliedToUserId:123 slop:101 includeNsfw:maybe`),
    { content: "repliedToUserId:123 slop:101 includeNsfw:maybe", params: [] });
check("a boolean must be a complete value", extractFilters("includeNsfw:trueish mentionEveryone:false1 cat"),
    { content: "includeNsfw:trueish mentionEveryone:false1 cat", params: [] });
check("a decimal is not a slop count", extractFilters("slop:2.5 includeNsfw: FALSE"),
    { content: "slop:2.5", params: [["include_nsfw", "false"]] });
check("an ID must be complete", extractFilters(`commandId:${ID}-bad slop:100`),
    { content: `commandId:${ID}-bad`, params: [["slop", "100"]] });
check("only after a space or at the start (xslop:5 is text)", extractFilters("xslop:5 a"), { content: "xslop:5 a", params: [] });
check("unknown filters and Phoenix's own are left alone", extractFilters("from:someone has:link foo:bar"), { content: "from:someone has:link foo:bar", params: [] });

// ---- the request ---------------------------------------------------------------------------------
const route = "GET /channels/:id/messages/search";
const url = path => C.http("url:" + route, path, "0", "");
check("plugin: both search routes", Object.keys(Plugin.httpUrl).sort(), ["GET /channels/:id/messages/search", "GET /guilds/:id/messages/search"]);
check("DM search: filters become parameters, the text stays",
    q(url(`/channels/1/messages/search?content=hello%20repliedToUserId%3A${ID}%20slop%3A3&offset=0`)),
    [["content", "hello"], ["offset", "0"], ["replied_to_user_id", ID], ["slop", "3"]]);
check("server search: the same", q(C.http("url:GET /guilds/:id/messages/search", `/guilds/2/messages/search?content=includeNsfw%3Atrue%20cat`, "0", "")),
    [["content", "cat"], ["include_nsfw", "true"]]);
check("only filters: content removed", q(url(`/channels/1/messages/search?content=mentionsRoleId%3A${ID}`)), [["mentions_role_id", ID]]);
check("repeated filter: each value once (Vencord's Set); single-valued ones keep the last",
    q(url(`/channels/1/messages/search?content=${encodeURIComponent(`repliedToUserId:${ID} repliedToUserId:${ID2} repliedToUserId:${ID} slop:1 slop:2`)}`)),
    [["replied_to_user_id", ID], ["replied_to_user_id", ID2], ["slop", "2"]]);
check("a filter Phoenix already sent is not doubled", q(url(`/channels/1/messages/search?content=includeNsfw%3Afalse&include_nsfw=true`)), [["include_nsfw", "false"]]);
check("no filters: unchanged", url("/channels/1/messages/search?content=hello%20world&author_id=5"), "");
check("no content (only Phoenix's filters): unchanged", url("/channels/1/messages/search?author_id=5"), "");
check("no query at all: unchanged", url("/channels/1/messages/search"), "");
check("non-ASCII text survives (percent-encoded)", q(url(`/channels/1/messages/search?content=${encodeURIComponent("héllo slop:2")}`)), [["content", "héllo"], ["slop", "2"]]);
const out = rewriteSearch(`/channels/1/messages/search?content=${encodeURIComponent("a+b & c? slop:2")}`);
check("special characters stay inside the content value", [q(out), /^[A-Za-z0-9\-._~/@%?=&+,:;!*'()[\]$]+$/.test(out)], [[["content", "a+b & c?"], ["slop", "2"]], true]);

done();
