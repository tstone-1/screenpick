//! Tells an image ScreenPick put on the clipboard from one another program
//! put there.
//!
//! Copying a selection writes it to the clipboard as well, so without this a
//! paste could not know which of the two the user copied last. Both systems
//! count clipboard changes; the count right after our own write identifies it.
//! On Windows the count is final once the clipboard is closed, and reading the
//! clipboard does not change it (measured).

use std::sync::Mutex;

struct OwnImage(Mutex<Option<i64>>);

impl OwnImage {
    fn record(&self, count: Option<i64>) {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) = count;
    }

    // Without a counter both sides are `None` and the image counts as ours,
    // which keeps a copied selection pasting as it always did.
    fn matches(&self, count: Option<i64>) -> bool {
        *self.0.lock().unwrap_or_else(|p| p.into_inner()) == count
    }
}

static OWN_IMAGE: OwnImage = OwnImage(Mutex::new(None));

/// Call after ScreenPick wrote an image and released the clipboard.
pub(crate) fn record_own_image() {
    OWN_IMAGE.record(change_count());
}

/// Whether the clipboard still holds the image ScreenPick last wrote.
pub(crate) fn holds_own_image() -> bool {
    OWN_IMAGE.matches(change_count())
}

#[cfg(target_os = "windows")]
fn change_count() -> Option<i64> {
    // SAFETY: takes no arguments and only reads a system counter.
    let count = unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() };
    Some(i64::from(count))
}

#[cfg(target_os = "macos")]
fn change_count() -> Option<i64> {
    let count = objc2_app_kit::NSPasteboard::generalPasteboard().changeCount();
    i64::try_from(count).ok()
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn change_count() -> Option<i64> {
    None
}

#[cfg(test)]
mod tests {
    use super::OwnImage;
    use std::sync::Mutex;

    #[test]
    fn only_the_count_right_after_our_write_is_ours() {
        let own = OwnImage(Mutex::new(None));
        // Nothing written yet: whatever is there came from elsewhere.
        assert!(!own.matches(Some(4)));
        own.record(Some(5));
        assert!(own.matches(Some(5)));
        assert!(!own.matches(Some(6)));
    }

    #[test]
    fn a_system_without_a_counter_never_reports_a_foreign_image() {
        assert!(OwnImage(Mutex::new(None)).matches(None));
    }
}
