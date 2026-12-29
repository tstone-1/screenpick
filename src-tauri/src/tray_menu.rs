//! What the tray menu holds and what a click on it means, without the menu
//! itself (`tray.rs`), so it is tested on every platform.

use serde::Deserialize;
use specta::Type;

/// The capture modes offered in the tray menu, in this order.
pub(crate) const CAPTURE_ITEMS: [(&str, &str); 3] = [
    ("region", "Capture Region"),
    ("window", "Capture Window"),
    ("screen", "Capture Screen"),
];

/// How many recent captures the submenu shows. The list in the window is longer.
pub(crate) const RECENT_LIMIT: usize = 10;

pub(crate) const NO_RECENTS: &str = "No recent captures";

const CAPTURE_PREFIX: &str = "capture:";
const RECENT_PREFIX: &str = "recent:";

// One entry of the Recent list, sent by the page that owns the list.
#[derive(Deserialize, Clone, Debug, PartialEq, Eq, Type)]
pub(crate) struct TrayRecent {
    pub(crate) key: String,
    pub(crate) label: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum TrayAction<'a> {
    Show,
    CheckUpdates,
    Quit,
    Capture(&'a str),
    OpenRecent(&'a str),
}

pub(crate) fn capture_item_id(mode: &str) -> String {
    format!("{CAPTURE_PREFIX}{mode}")
}

/// The id carries the capture's own key, not its place in the list: the list can
/// change while the menu is open.
pub(crate) fn recent_item_id(key: &str) -> String {
    format!("{RECENT_PREFIX}{key}")
}

pub(crate) fn action(id: &str) -> Option<TrayAction<'_>> {
    if let Some(mode) = id.strip_prefix(CAPTURE_PREFIX) {
        return Some(TrayAction::Capture(mode));
    }
    if let Some(key) = id.strip_prefix(RECENT_PREFIX) {
        return Some(TrayAction::OpenRecent(key));
    }
    match id {
        "show" => Some(TrayAction::Show),
        "check-updates" => Some(TrayAction::CheckUpdates),
        "quit" => Some(TrayAction::Quit),
        _ => None,
    }
}

/// A capture title as a menu label. Titles hold window titles, so anything can be
/// in them: a line break would break the entry, an `&` would turn into an
/// underlined letter, and a long one would widen the menu across the screen.
pub(crate) fn menu_label(title: &str) -> String {
    const LONGEST: usize = 70;
    let words = title
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut label: String = words.chars().take(LONGEST).collect();
    if words.chars().count() > LONGEST {
        label.truncate(label.trim_end().len());
        label.push_str("...");
    }
    if label.is_empty() {
        label.push_str("Capture");
    }
    label.replace('&', "&&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_capture_entry_is_a_mode_and_comes_back_as_one() {
        let modes = crate::capture_modes::capture_modes();
        for (mode, _) in CAPTURE_ITEMS {
            assert!(modes.iter().any(|known| known.id == mode), "{mode}");
            assert_eq!(
                action(&capture_item_id(mode)),
                Some(TrayAction::Capture(mode))
            );
        }
        assert_eq!(
            CAPTURE_ITEMS.map(|(mode, _)| mode),
            ["region", "window", "screen"]
        );
    }

    #[test]
    fn a_recent_entry_comes_back_with_its_key() {
        // A key is a document id or, before the document exists, a path.
        for key in ["3f2a-01", "C:/captures/region 1.png", "quit", "capture:x"] {
            assert_eq!(
                action(&recent_item_id(key)),
                Some(TrayAction::OpenRecent(key))
            );
        }
    }

    #[test]
    fn the_other_entries_keep_their_meaning() {
        assert_eq!(action("show"), Some(TrayAction::Show));
        assert_eq!(action("check-updates"), Some(TrayAction::CheckUpdates));
        assert_eq!(action("quit"), Some(TrayAction::Quit));
        assert_eq!(action("no-recents"), None);
    }

    #[test]
    fn a_label_is_one_short_line_without_mnemonics() {
        assert_eq!(menu_label("Region - Display"), "Region - Display");
        assert_eq!(
            menu_label("R&D  notes\n\tpage\u{7} 2 "),
            "R&&D notes page 2"
        );
        assert_eq!(menu_label(" \r\n "), "Capture");
        assert_eq!(menu_label(&"ü".repeat(70)), "ü".repeat(70));
        assert_eq!(
            menu_label(&"ü".repeat(71)),
            format!("{}...", "ü".repeat(70))
        );
        // Escaped after it was cut, so that no half of an `&&` remains.
        assert_eq!(
            menu_label(&"&".repeat(80)),
            format!("{}...", "&".repeat(140))
        );
    }
}
