// Opens a message, then starts Phoenix's own Reply or Edit on it: for a menu item, which is neither a click
// on the message nor a keybind (those can do it at once). Phoenix loads a message that is far up or in
// another channel first, and Reply on one it doesn't have does nothing. So this waits until its channel is
// open and the message has come with its history, then gives the view a moment to get there.
import { setTimeout, clearTimeout } from "cinder/timers";
import { accountGeneration, MessageStore, SelectedChannelStore } from "cinder/stores";
import { MessageActions } from "@webpack/common";

const C = globalThis.__cinder;
const N = globalThis.__native;
const LOOK_MS = 100, LONGEST_MS = 6000, SETTLE_MS = 500;
let timer = null;

// Whether Reply and Edit can be started at all on this build.
export const canStart = () => N.messageClicksOn?.() === true;

export function cancelJump() {
    clearTimeout(timer);
    timer = null;
}

// cmd: "reply" (mention: whether it pings) or "edit". onFail: it didn't come to that. Only the last call counts, and
// going on to another channel or account ends it without a word.
export function jumpThen(channelId, messageId, { cmd, mention = true, onFail } = {}) {
    cancelJump();
    const owner = C.currentOwner(), account = accountGeneration(), until = N.now() + LONGEST_MS;
    let arrived = false;
    const look = () => {
        timer = null;
        if (account !== accountGeneration()) return;
        const here = String(SelectedChannelStore.getChannelId()) === String(channelId);
        if (arrived && !here) return;
        arrived ||= here;
        const message = here && MessageStore.getMessage(channelId, messageId);
        if (message) {   // (one that was deleted is still in the store)
            if (message.deleted || !C.runAs(owner, () => C.messageCommands([{ cmd, id: messageId, mention }], SETTLE_MS, channelId))) C.runAs(owner, () => onFail?.());
        } else if (N.now() < until) timer = setTimeout(look, LOOK_MS);
        else C.runAs(owner, () => onFail?.());
    };
    MessageActions.jumpToMessage({ channelId, messageId, flash: true });
    timer = setTimeout(look, LOOK_MS);
}
