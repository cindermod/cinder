// Handlers that only look at an answer (`httpWatch`, addHttpInterceptor("watch", ...)): the core calls them
// once Discord has the answer (core/js.cpp run_http_watches), and a host that doesn't gets them right after
// the handlers that may change it. Run: node test/http_watch_test.mjs
import { bootCinder, bundle, check, done } from "./harness.mjs";

const wants = [];
const C = bootCinder({ now: () => 1000, pluginEnabled: () => true, gatewayWant: (k, watch) => wants.push([k, !!watch]), gatewayUnwant: (k, watch) => wants.push([k, !!watch, "off"]) },
    { allowErrors: /P1 http/ });
const [{ addHttpInterceptor }, { MessageStore }] = await bundle(["@api/Http", "@webpack/common"]);
const KEY = "res:GET /channels/:id/messages", route = KEY.slice(4), path = "/channels/7/messages?limit=1";
check("the stores only look at messages and search results", wants.filter(([k]) => k.startsWith("res:")).every(([, watch]) => watch), true);

const seen = [], page = id => JSON.stringify([{ id, channel_id: "7", content: "c", author: { id: "2", username: "u" } }]);
const http = (id, later) => C.http(KEY, path, "200", page(id), "", later);
C.definePlugin({ name: "P1", description: "", authors: [], httpWatch: { [route](body, req) { seen.push(["P1", body[0].content, req.path, req.status]); body.length = 0; throw new Error("x"); } } });
C.definePlugin({ name: "P2", description: "", authors: [], httpWatch: { [route](body) { seen.push(["P2", body[0].content]); return []; } } });
C.sync();
const of = name => JSON.parse(C.describe()).find(p => p.name === name);
check("the core knows it only looks", [of("P1").gateway, of("P1").watches], [[KEY], [KEY]]);

check("what it returns or changes counts for nothing", http("1"), "");
check("each has a body of its own, and the request", seen.splice(0), [["P1", "c", path, 200], ["P2", "c"]]);
check("the store has the message, also when a plugin fails", MessageStore.getMessage("7", "1")?.content, "c");

check("the core hands it over itself: not twice", [http("2", "watched later"), seen.length, MessageStore.getMessage("7", "2")], ["", 0, undefined]);
C.httpWatched(KEY, path, "200", page("2"), "");
check("... then", [seen.splice(0).length, MessageStore.getMessage("7", "2")?.id], [2, "2"]);

C.definePlugin({ name: "P3", description: "", authors: [], httpWatch: { [route]() { } }, httpResponse: { [route](body) { body[0].content = "changed"; return body; } } });
C.sync();
check("one that also changes it is waited for", [of("P3").gateway, of("P3").watches], [[KEY], []]);
check("they see what Discord gets", [JSON.parse(http("3"))[0].content, seen.splice(0), MessageStore.getMessage("7", "3").content], ["changed", [["P1", "changed", path, 200], ["P2", "changed"]], "changed"]);

wants.length = 0;
const off = addHttpInterceptor("watch", "GET /x", body => { seen.push(body); });
C.http("res:GET /x", "/x", "200", "no json");
off(); off();
C.http("res:GET /x", "/x", "200", "{}");
check("added and removed", [seen, wants], [["no json"], [["res:GET /x", true], ["res:GET /x", true, "off"]]]);
done();
