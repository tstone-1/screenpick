//! The parts of the delayed capture that need no window: which delays exist and
//! where the countdown badge goes. The capture itself is in `screen_picker.rs`.

/// The delays offered, in seconds.
pub(crate) const CAPTURE_DELAYS: [u32; 3] = [3, 5, 10];
pub(crate) const DEFAULT_CAPTURE_DELAY: u32 = 5;

/// `seconds` if it is offered, otherwise the default: a hand-edited settings
/// file must not start an hour-long countdown.
pub(crate) fn offered_delay(seconds: u32) -> u32 {
    if CAPTURE_DELAYS.contains(&seconds) {
        seconds
    } else {
        DEFAULT_CAPTURE_DELAY
    }
}

/// Position and size of the badge on a display given as `(x, y, width)`, all in
/// the unit `scale` converts logical pixels to.
///
/// Top right, below the height of a menu bar or a title bar, so that it covers
/// neither the clock nor the close button of a maximized window.
pub(crate) fn badge_rect(display: (i32, i32, u32), scale: f64) -> ((i32, i32), (u32, u32)) {
    const WIDTH: f64 = 176.0;
    const HEIGHT: f64 = 64.0;
    const RIGHT_MARGIN: f64 = 24.0;
    const TOP_MARGIN: f64 = 48.0;

    let px = |logical: f64| (logical * scale).round() as i32;
    let (x, y, width) = display;
    let right = x.saturating_add_unsigned(width);
    // A display narrower than the badge keeps the badge's left edge visible.
    let left = (right - px(WIDTH + RIGHT_MARGIN)).max(x);
    (
        (left, y + px(TOP_MARGIN)),
        (px(WIDTH).unsigned_abs(), px(HEIGHT).unsigned_abs()),
    )
}

#[cfg(test)]
mod tests {
    use super::{badge_rect, offered_delay, CAPTURE_DELAYS, DEFAULT_CAPTURE_DELAY};

    #[test]
    fn only_the_offered_delays_pass() {
        for seconds in CAPTURE_DELAYS {
            assert_eq!(offered_delay(seconds), seconds);
        }
        for seconds in [0, 1, 4, 3600, u32::MAX] {
            assert_eq!(offered_delay(seconds), DEFAULT_CAPTURE_DELAY);
        }
        assert!(CAPTURE_DELAYS.contains(&DEFAULT_CAPTURE_DELAY));
    }

    #[test]
    fn the_badge_sits_in_the_top_right_corner_of_its_display() {
        assert_eq!(badge_rect((0, 0, 1920), 1.0), ((1720, 48), (176, 64)));
        // A display to the left of and above the primary one, at 150 %.
        assert_eq!(
            badge_rect((-2560, -300, 2560), 1.5),
            ((-300, -228), (264, 96))
        );
    }

    #[test]
    fn a_very_narrow_display_still_shows_the_badge() {
        assert_eq!(badge_rect((50, 0, 100), 1.0).0 .0, 50);
    }
}
