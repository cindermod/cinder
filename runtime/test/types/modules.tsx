// The components, helpers, and what Vencord takes from Discord's code.
import { Button } from "@components/Button";
import { ConfirmModal } from "@components/ConfirmModal";
import ErrorBoundary from "@components/ErrorBoundary";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Margins } from "@components/margins";
import { Paragraph } from "@components/Paragraph";
import { StyledName, UserAvatar } from "@components/UserLook";
import { Devs } from "@utils/constants";
import { confirmAction, sendMessage } from "@utils/discord";
import { Logger } from "@utils/Logger";
import { isNonNullish } from "@utils/misc";
import { ModalContent, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { useAwaiter, useForceUpdater } from "@utils/react";
import type { MessageJSON, User } from "@vencord/discord-types";
import { findByPropsLazy, findStoreLazy } from "@webpack";
import {
    FluxDispatcher, IconUtils, Menu, MessageActions, Parser, lodash, RestAPI, SearchableSelect, Select, TabBar, TextInput, Toasts, Tooltip, UserProfileStore,
    UserStore, UserUtils, fetchUserLook, showToast,
    useEffect, useMemo, useReducer, useRef, useState, useStateFromStores,
} from "@webpack/common";
import { Canvas, loadImage } from "cinder/canvas";
import { hostState } from "cinder/host";
import type { UserProfile } from "cinder/userLook";
import { type Same, is } from "./same";

function Everything({ user }: { user: User }) {
    const [open, setOpen] = useState(false), [ids, setIds] = useState<string[] | null>(null), [nothing] = useState<number>();
    is<Same<typeof open, boolean>>(true);
    is<Same<typeof ids, string[] | null>>(true);
    is<Same<typeof nothing, number | undefined>>(true);
    // @ts-expect-error it is a boolean
    setOpen("yes");
    const box = useRef(0), sum = useMemo(() => box.current + 1, [open]), update = useForceUpdater();
    is<Same<typeof sum, number>>(true);
    const [count, add] = useReducer((n: number, by: number) => n + by, 0);
    is<Same<typeof count, number>>(true);
    useEffect(() => { setIds(["1"]); return () => add(1); }, []);
    const [found, error, pending] = useAwaiter(() => UserUtils.getUser(user.id));
    is<Same<typeof found, User | null>>(true);
    is<Same<typeof pending, boolean>>(true);
    const [list] = useAwaiter(async () => ["a"], { fallbackValue: [], deps: [open] });
    is<Same<typeof list, string[]>>(true);
    const me = useStateFromStores([UserStore], () => UserStore.getCurrentUser());
    is<Same<typeof me, User | undefined>>(true);
    return (
        <Flex flexDirection="column" gap={8} className={Margins.top8}>
            <Heading tag="h3">{user.username} {String(error)}</Heading>
            <Paragraph style={{ color: "var(--text-muted)" }}>{Parser.parse("**a**")}</Paragraph>
            <FormSwitch title="a" value={open} onChange={value => { is<Same<typeof value, boolean>>(true); setOpen(value); }} />
            <Button variant="secondary" size="small" disabled={pending} onClick={update}>b</Button>
            <Button color={Button.Colors.RED}>b</Button>
            <TextInput value="a" onChange={text => { is<Same<typeof text, string>>(true); }} />
            <Select options={[{ label: "A", value: 1 }]} isSelected={value => value === 1} select={value => { is<Same<typeof value, number>>(true); }} serialize={String} />
            <SearchableSelect options={[]} value="a" onChange={() => { }} />
            <TabBar selectedItem="a" onItemSelect={() => { }}><TabBar.Item id="a">A</TabBar.Item></TabBar>
            <Tooltip text="a">{props => <span {...props}>b</span>}</Tooltip>
            <Menu.MenuItem id="a" label="b" action={() => { }}><Menu.MenuSeparator /></Menu.MenuItem>
        </Flex>
    );
}
const Safe = ErrorBoundary.wrap(Everything, { noop: true });
export const show = (user: User) => <Safe user={user} />;
openModal(props => <ModalRoot {...props} size={ModalSize.LARGE}><ModalContent>a</ModalContent></ModalRoot>, { onCloseCallback() { } });
openModal(props => <ConfirmModal {...props} title="a" confirmText="b" onConfirm={async setError => setError("c")} />);

export async function helpers() {
    is<Same<Awaited<ReturnType<typeof confirmAction>>, boolean>>(true);
    const sent = await sendMessage("1", { content: "a" });
    is<Same<typeof sent, MessageJSON>>(true);
    const { status, body } = await RestAPI.get({ url: "/users/@me", query: { with_counts: true } });
    is<Same<typeof status, number>>(true);
    new Canvas(10, 10).drawImage(await loadImage("https://example.com/a.png"), 0, 0);
    void body;
}
const texts = ["a", null, undefined].filter(isNonNullish);
is<Same<typeof texts, string[]>>(true);
new Logger("A").error("b", new Error("c"));
void [Devs.Anybody.name, hostState("fetch") === "yes", findStoreLazy("UserStore"), findByPropsLazy("a", "b").c];
showToast("a", Toasts.Type.SUCCESS);
MessageActions.jumpToMessage({ channelId: "1", messageId: "2", flash: true });
FluxDispatcher.subscribe("MESSAGE_DELETE", event => { is<Same<typeof event.id, string>>(true); });

async function looks() {
    const look = await fetchUserLook("1", { profile: true });
    if (!look) return;
    is<Same<typeof look.profile, UserProfile | undefined>>(true);
    IconUtils.getUserAvatarURL(look.user, true);
    void [<UserAvatar user={look.user} fallback={null} />, <StyledName user={look.user} name="a" />, UserProfileStore.getUserProfile("1")?.pronouns.length];
    // @ts-expect-error a look may have no colours
    void look.displayNameStyles.colors;
}
void looks;

// @ts-expect-error a switch needs its value
void <FormSwitch title="a" onChange={() => { }} />;
// @ts-expect-error there is no such look
void <Button variant="dangerous">a</Button>;
// @ts-expect-error a menu's line has a label
void <Menu.MenuItem id="a" />;
// @ts-expect-error a wrapped component keeps its props
void <Safe />;
// @ts-expect-error a request has an address
RestAPI.get({ query: {} });
// @ts-expect-error no such kind of message
showToast("a", "good");
// @ts-expect-error a window's content comes from a function
openModal(<div />);
// @ts-expect-error Vencord has it, Cinder doesn't
lodash.debounce(() => { });
