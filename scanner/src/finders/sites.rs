//! `_ui_site` (phxpatch.py): plugin element sites (runtime/ui/ui_inject.cpp), each the one
//! function with both a panic Location in its source file(s) and one of its own strings.
use super::util::{Miss, Scan, R};
use crate::miss;

/// `_UI_SITES`: name -> ([(crate, path)], string). The Linux scan leaves ui_site_account_panel out.
pub const UI_SITES: &[(&str, &[(&str, &str)], &str)] = &[
    ("ui_site_rail_item", &[("discord-desktop-guild-rail", "rail.rs"), ("discord-desktop-guild-rail", "rail/items.rs"),
                            ("discord-desktop-guild-rail", "rail/pending.rs")], "rail-home"),
    ("ui_site_account_panel", &[("discord-desktop", "ui/user_panel.rs")], "panelthread"),
    ("ui_site_typing", &[("discord-desktop-chat", "chat/typing.rs")], "TypingUsers"),
    ("ui_site_chatbar_gift", &[("discord-desktop-premium", "composer_gift_button.rs")], "gift-button.wrap"),
    ("ui_site_chatbar_gif", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "gif-button-pulse-"),
    ("ui_site_chatbar_emoji", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "default-emojis-popover"),
    ("ui_site_chatbar_sticker", &[("discord-desktop-expressions", "chat/composer_buttons.rs")], "Open sticker picker"),
    ("ui_site_chatbar_apps", &[("discord-desktop-apps", "chat/composer_apps_button.rs")], "apps-button"),
    ("ui_site_chatbar_send", &[("discord-desktop-chat", "chat/composer_buttons.rs")], "SEND_MESSAGE"),
    ("ui_site_settings_footer", &[("discord-desktop", "nav/settings/user/footer.rs")], "settings-footer-version"),
];

pub fn symbol(s: &Scan, name: &str) -> R<u64> {
    let r = s.memo(&format!("_ui_site/{name}"), || {
        let Some(&(_, locs, text)) = UI_SITES.iter().find(|u| u.0 == name) else {
            return Err(Miss::Error(format!("no UI site {name}")));
        };
        let mut hits = s.string_funcs(text);
        for (krate, path) in locs {
            let l = s.crate_location_funcs(krate, path);
            hits = &hits & &l;
        }
        if hits.len() != 1 { miss!("{name}: {} functions with its locations and '{text}'", hits.len()); }
        Ok(hits.into_iter().next().unwrap())
    })?;
    Ok(*r)
}
