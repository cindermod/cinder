// Copyright (c) 2026 Cinder contributors
// SPDX-License-Identifier: GPL-3.0-or-later

// What the user's own plugins get for "@webpack/common" (core/user_plugins.h for_plugins()): the module of that name, and what
// only plugins ask for. Cinder's own plugins don't use that, and compiling it takes a few milliseconds of every start, so it is
// only loaded when one of the user's imports it.
import * as components from "cinder/commonComponents";
import * as helpers from "cinder/commonHelpers";
import * as stores from "cinder/moreStores";
import { ConfirmModal } from "@components/ConfirmModal";

export * from "@webpack/common";
export { Flux, GuildChannelStore, LocaleStore, PrivateChannelSortStore, SortedGuildStore, ThemeStore } from "cinder/moreStores";
export { ApplicationAssetUtils, ChannelActionCreators, ChannelRouter, ComponentDispatch, Constants, DateUtils, lodash } from "cinder/commonHelpers";
export { Alerts, Avatar, Clickable, MaskedLink, ScrollerAuto, ScrollerNone, ScrollerThin } from "cinder/commonComponents";
export { ConfirmModal };

globalThis.__cinder.commonForPlugins = { ...stores, ...helpers, ...components, ConfirmModal };   // for the finders of @webpack
