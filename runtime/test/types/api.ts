// The modules of @api.
import { addProfileBadge, BadgePosition } from "@api/Badges";
import * as DataStore from "@api/DataStore";
import { addGatewayInterceptor, addGatewaySendInterceptor, canRefreshPresence, refreshPresence } from "@api/Gateway";
import { addHttpInterceptor } from "@api/Http";
import { addMessagePreSendListener, removeMessagePreSendListener } from "@api/MessageEvents";
import { NoticeColors, showNotice } from "@api/Notices";
import { showNotification } from "@api/Notifications";
import { isPluginEnabled, plugins } from "@api/PluginManager";
import { openFile, sendFiles } from "@api/Upload";
import { type Same, is } from "./same";

export async function test() {
    const count = await DataStore.get<number>("count");
    is<Same<typeof count, number | undefined>>(true);
    await DataStore.update("count", (n = 0) => n + 1);
    const file = await openFile({ title: "A picture" });
    // @ts-expect-error nobody has to choose a file
    void file.name;
    if (file) await sendFiles("100000000000000001", [file, { name: "a.txt", data: "a" }], "Look");
    const answer = await fetch("https://example.com", { method: "POST", body: new URLSearchParams({ a: "b" }) });
    is<Same<typeof answer.ok, boolean>>(true);
}
const listener = addMessagePreSendListener((_, message) => { message.content += "!"; });
removeMessagePreSendListener(listener);
const end = addGatewayInterceptor("TYPING_START", () => null);
end();
addGatewaySendInterceptor("PRESENCE_UPDATE", data => data);
is<Same<ReturnType<typeof refreshPresence>, boolean>>(true);
if (!canRefreshPresence()) refreshPresence();
addHttpInterceptor("block", "POST /science", () => true);
addProfileBadge({ description: "a", iconSrc: "https://example.com/a.png", position: BadgePosition.START, shouldShow: ({ userId }) => userId === "1" });
showNotice({ message: "a", color: NoticeColors.INFO, buttonText: "b", callback({ dismiss }) { dismiss(); } });
showNotification({ title: "a", body: "b", onClick() { } });
void [isPluginEnabled("A"), plugins.A.started];
setTimeout((a: string) => a, 10, "b");

// @ts-expect-error a notification has a title
showNotification({ body: "b" });
// @ts-expect-error there is no such thing to tell the server
addGatewaySendInterceptor("PRESENCE", data => data);
// @ts-expect-error a file has a name
sendFiles("1", [{ data: "a" }]);
// @ts-expect-error a badge stands at the start or the end
addProfileBadge({ position: "start" });
// @ts-expect-error there is no web page
document.body.append("a");
