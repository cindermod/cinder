// The small helpers that plugins written for Vencord take along.
import { DataStore as Store, Notices } from "@api/index";
import { HeaderBarButton } from "@api/HeaderBar";
import { PlainSettings, SettingsStore } from "@api/Settings";
import { Card, CheckedTextInput, ErrorBoundary, Notice, UnorderedList } from "@components/index";
import { debounce } from "@shared/debounce";
import { isTruthy } from "@utils/guards";
import { proxyLazy } from "@utils/lazy";
import { LazyComponent } from "@utils/lazyReact";
import { mergeDefaults } from "@utils/mergeDefaults";
import { parseUrl, tryOrElse } from "@utils/misc";
import { onlyOnce } from "@utils/onlyOnce";
import { Queue } from "@utils/Queue";
import { useFluxSubscription, useTimer } from "@utils/react";
import { formatDuration, humanFriendlyJoin } from "@utils/text";
import { chooseFile, saveFile } from "@utils/web";
import { type Same, is } from "./same";

const Late = LazyComponent<{ name: string; }>(() => ({ name }) => <span>{name}</span>);
export function Everything() {
    const time = useTimer({ interval: 500 });
    useFluxSubscription("MESSAGE_CREATE", () => { });
    return (
        <ErrorBoundary>
            <Card><Late name={formatDuration(time)} /></Card>
            <Notice.Warning action={<b>a</b>}>b</Notice.Warning>
            <UnorderedList>{["a"].map(a => <span>{a}</span>)}</UnorderedList>
            <CheckedTextInput initialValue="a" validate={text => text !== "" || "Write something"} onChange={text => { is<Same<typeof text, string>>(true); }} />
            <HeaderBarButton icon={() => <b>a</b>} tooltip={null} iconSize={20} />
        </ErrorBoundary>
    );
}

const texts = ["a", 0, null].filter(isTruthy);
is<Same<typeof texts, (string | number)[]>>(true);
const later = debounce((text: string, times: number) => text.repeat(times), 100);
is<Same<ReturnType<typeof later>, void>>(true);
later("a", 2);
is<Same<ReturnType<typeof parseUrl>, URL | null>>(true);
const count = tryOrElse(() => 1, 2), list = proxyLazy(() => ["a"]);
is<Same<typeof count, number>>(true);
is<Same<typeof list, string[]>>(true);
const all = mergeDefaults({ a: 1 }, { a: 2, b: "c" });
is<Same<typeof all.b, string>>(true);
new Queue(5).push(async () => { });
SettingsStore.addChangeListener("plugins.MyPlugin.color", () => { });
void [onlyOnce(later), Store.get("a"), Notices.showNotice, PlainSettings.plugins.MyPlugin, humanFriendlyJoin([1, 2], String)];
chooseFile("image/*").then(file => { if (file) saveFile(file); });

// @ts-expect-error it keeps what the function takes
later(1);
// @ts-expect-error the late component has its props
void <Late />;
// @ts-expect-error there are four kinds of it
void <Notice variant="loud">a</Notice>;
// @ts-expect-error there may be no file
chooseFile("image/*").then(file => file.name);
