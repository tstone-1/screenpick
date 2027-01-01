// Match the suffix of the previous viewport to the prefix of the next one.
// Treat complete rows as symbols. The prefix table keeps a page of blank
// rows linear in the number of pixels, without relying on hash equality.
use std::time::{Duration, Instant};
use xcap::image::RgbaImage;

const LIMIT: &str = "Scrolling capture too large. Select a smaller area or stop earlier.";
const NO_MATCH: &str =
    "Could not match the scroll. Scroll down slowly and exclude fixed or moving content.";

// Rows of `next` that `previous` ends with, and how many of those rows would
// still match if the view had moved further (0: no second fit).
fn longest_match(previous: &[u8], next: &[u8], stride: usize) -> (usize, usize) {
    let rows = next.len() / stride;
    let row = |i: usize| &next[i * stride..(i + 1) * stride];
    let mut prefix = vec![0; rows];
    let extend = |mut matched: usize, pixels: &[u8], table: &[usize]| {
        while matched > 0 && row(matched) != pixels {
            matched = table[matched - 1];
        }
        matched + usize::from(row(matched) == pixels)
    };
    for i in 1..rows {
        prefix[i] = extend(prefix[i - 1], row(i), &prefix);
    }
    let mut matched = 0;
    for pixels in previous.chunks_exact(stride) {
        matched = extend(matched, pixels, &prefix);
    }
    (matched, matched.checked_sub(1).map_or(0, |i| prefix[i]))
}

fn overlap(previous: &[u8], next: &[u8], stride: usize) -> Result<usize, String> {
    let rows = next.len() / stride;
    if previous == next {
        return Ok(rows);
    }
    let (matched, second) = longest_match(previous, next, stride);
    // Require at least half the viewport. The longest proper border also
    // gives the shortest period (matched - border). Two or more repeats
    // cannot establish distance, even when only one fit clears the cutoff.
    if matched < rows.div_ceil(2) || second >= matched.div_ceil(2) {
        return Err(NO_MATCH.into());
    }
    Ok(matched)
}

fn check_size(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height < 32 {
        return Err("Select a scrolling region at least 32 pixels high.".into());
    }
    if width > 16384 || height > 16384 || width * height > 16_777_216 {
        return Err(LIMIT.into());
    }
    Ok(())
}

struct Strip {
    width: u32,
    viewport: u32,
    height: u32,
    pixels: Vec<u8>,
    // An unchanged frame came from content that repeats, such as identical
    // cards. It was a pause or a scroll by whole repeats, and the pixels
    // cannot say which, so nothing may be joined after it.
    unsure: bool,
}

impl Strip {
    fn new(frame: RgbaImage) -> Result<Self, String> {
        let (width, height) = frame.dimensions();
        check_size(width, height)?;
        Ok(Self {
            width,
            viewport: height,
            height,
            pixels: frame.into_raw(),
            unsure: false,
        })
    }

    fn append(&mut self, frame: &RgbaImage) -> Result<bool, String> {
        if frame.dimensions() != (self.width, self.viewport) {
            return Err("Display size changed during scrolling capture.".into());
        }
        let stride = self.width as usize * 4;
        let previous = &self.pixels[self.pixels.len() - frame.len()..];
        let shared = overlap(previous, frame.as_raw(), stride)?;
        if shared == self.viewport as usize {
            if !self.unsure {
                let (_, second) = longest_match(previous, previous, stride);
                self.unsure = second >= shared.div_ceil(2);
            }
            return Ok(false);
        }
        if self.unsure {
            return Err(NO_MATCH.into());
        }
        let height = self.height + self.viewport - shared as u32;
        check_size(self.width, height)?;
        self.pixels
            .extend_from_slice(&frame.as_raw()[shared * stride..]);
        self.height = height;
        Ok(true)
    }

    fn finish(self) -> Result<RgbaImage, String> {
        if self.height == self.viewport {
            return Err("No scrolling detected. Scroll down after selecting the region.".into());
        }
        RgbaImage::from_raw(self.width, self.height, self.pixels).ok_or_else(|| LIMIT.into())
    }
}

pub(crate) fn record(
    mut capture: impl FnMut() -> Result<RgbaImage, String>,
    stopped: impl Fn() -> bool,
) -> Result<RgbaImage, String> {
    let mut strip = Strip::new(capture()?)?;
    let start = Instant::now();
    let mut changed = start;
    let mut idle = Duration::from_secs(5);
    while changed.elapsed() < idle && !stopped() {
        if start.elapsed() >= Duration::from_secs(30) {
            return Err("Scrolling capture exceeded 30 seconds. Try a shorter section.".into());
        }
        std::thread::sleep(Duration::from_millis(100));
        if stopped() {
            break;
        }
        if strip.append(&capture()?)? {
            changed = Instant::now();
            idle = Duration::from_secs(2);
        }
    }
    strip.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use xcap::image::Rgba;

    fn view(y: u32) -> RgbaImage {
        RgbaImage::from_fn(11, 64, |x, row| Rgba([x as u8, (row + y) as u8, 0, 255]))
    }

    #[test]
    fn exact_pixels_across_pauses_and_variable_steps() {
        let mut strip = Strip::new(view(0)).unwrap();
        assert!(!strip.append(&view(0)).unwrap());
        for y in [1, 21, 53, 56, 83] {
            assert!(strip.append(&view(y)).unwrap());
        }
        let result = strip.finish().unwrap();
        assert_eq!(result.dimensions(), (11, 147));
        for (x, y, pixel) in result.enumerate_pixels() {
            assert_eq!(pixel.0, [x as u8, y as u8, 0, 255]);
        }
    }

    #[test]
    fn rejects_jumps_reverse_motion_resize_and_changed_overlap() {
        let mut strip = Strip::new(view(10)).unwrap();
        let mut changed = view(12);
        changed.put_pixel(9, 23, Rgba([88; 4]));
        for frame in [view(43), view(9), RgbaImage::new(12, 64), changed] {
            assert!(strip.append(&frame).is_err());
        }
        assert!(strip.finish().is_err());
    }

    #[test]
    fn refuses_ambiguous_repeated_rows_and_limits_size() {
        let mut first = RgbaImage::new(4, 64);
        first.put_pixel(0, 0, Rgba([1; 4]));
        let mut strip = Strip::new(first).unwrap();
        assert!(strip.append(&RgbaImage::new(4, 64)).is_err());
        assert!(check_size(10, 31).is_err());
        assert!(check_size(1024, 16384).is_ok());
        assert!(check_size(1025, 16384).is_err());
        assert!(check_size(10, 16385).is_err());
    }

    #[test]
    fn a_blank_or_repeated_half_view_cannot_establish_the_scroll_distance() {
        for period in [1, 2, 16] {
            let mut first = view(0);
            let mut next = view(128);
            for row in 0..32 {
                for x in 0..first.width() {
                    let stripe = Rgba([(row % period) as u8, 0, 0, 255]);
                    first.put_pixel(x, row + 32, stripe);
                    next.put_pixel(x, row, stripe);
                }
            }
            let mut strip = Strip::new(first).unwrap();
            assert!(strip.append(&next).is_err(), "period {period}");
            assert!(strip.finish().is_err());
        }
    }

    // Rows 64..264 repeat every 30 rows, like identical cards. A 64-row view
    // inside them looks the same again 30 rows further down.
    fn cards(y: u32) -> RgbaImage {
        RgbaImage::from_fn(11, 64, |x, row| {
            let row = y + row;
            if (64..264).contains(&row) {
                Rgba([x as u8, (row % 30) as u8, 255, 255])
            } else {
                Rgba([x as u8, (row % 256) as u8, (row / 256) as u8, 255])
            }
        })
    }

    #[test]
    fn identical_cards_stitch_while_each_frame_differs() {
        let mut strip = Strip::new(cards(0)).unwrap();
        for y in (10..=300).step_by(10) {
            assert!(strip.append(&cards(y)).unwrap(), "{y}");
        }
        assert_eq!(strip.finish().unwrap().height(), 364);
    }

    #[test]
    fn movement_hidden_by_identical_cards_is_refused() {
        let mut strip = Strip::new(cards(0)).unwrap();
        for y in (10..=70).step_by(10) {
            strip.append(&cards(y)).unwrap();
        }
        // Moved one card down, same pixels: a pause or 30 lost rows.
        assert!(!strip.append(&cards(100)).unwrap());
        assert!(strip.append(&cards(110)).is_err());
        // Stopping there is fine: every row in the image is in its place.
        assert_eq!(strip.finish().unwrap().height(), 134);
    }

    #[test]
    fn stop_returns_only_the_frames_already_matched() {
        let calls = std::cell::Cell::new(0);
        let result = record(
            || {
                let frame = view(calls.get() * 8);
                calls.set(calls.get() + 1);
                Ok(frame)
            },
            || calls.get() == 2,
        )
        .unwrap();
        assert_eq!(result.height(), 72);
        assert_eq!(calls.get(), 2);
    }
}
