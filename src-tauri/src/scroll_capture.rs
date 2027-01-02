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

// Steps of 255 a color may differ while it still counts as the same. On a
// wide-gamut Mac display a browser window changes by one step when scrolling
// starts and ends, and the edges of Finder's text by up to three at every scroll.
const COLOR_STEPS: u8 = 4;

// The same fit for colors that may be that far off. Returns the rows and whether
// they also fit onto themselves.
fn near_match(previous: &[u8], next: &[u8], stride: usize) -> Option<(usize, bool)> {
    let rows = next.len() / stride;
    let sums = |pixels: &[u8]| -> Vec<usize> {
        let sum = |row: &[u8]| row.iter().map(|&v| usize::from(v)).sum();
        pixels.chunks_exact(stride).map(sum).collect()
    };
    let (before, after) = (sums(previous), sums(next));
    // The row sums rule out most shifts without reading the pixels. Of the rest, the
    // row whose sums differ most is read first: in a mostly blank view, reading from
    // the top took seconds.
    let near = |a: &[u8], a_sums: &[usize], b: &[u8], b_sums: &[usize], steps: u8| {
        let same = |x: &[u8], y: &[u8]| x.iter().zip(y).all(|(x, y)| x.abs_diff(*y) <= steps);
        let differences = a_sums.iter().zip(b_sums).map(|(x, y)| x.abs_diff(*y));
        let (most, row) = differences.zip(0..).max().unwrap_or((0, 0));
        let worst = row * stride..(row + 1) * stride;
        most <= stride * usize::from(steps) && same(&a[worst.clone()], &b[worst]) && same(a, b)
    };
    let shift = (0..=rows / 2).find(|&shift| {
        let from = shift * stride;
        near(
            &previous[from..],
            &before[shift..],
            next,
            &after,
            COLOR_STEPS,
        )
    })?;
    let matched = rows - shift;
    let strip = &next[..matched * stride];
    // Two shifts that both fit the previous frame can be twice as far apart.
    let repeats = (1..=matched / 2).any(|period| {
        let from = period * stride;
        near(
            &strip[from..],
            &after[period..matched],
            strip,
            &after,
            2 * COLOR_STEPS,
        )
    });
    Some((matched, repeats))
}

// Rows the two frames share, and whether that content repeats. Repeating content
// only comes back for an unchanged frame; otherwise it cannot give the distance.
fn overlap(previous: &[u8], next: &[u8], stride: usize) -> Result<(usize, bool), String> {
    let rows = next.len() / stride;
    let (mut matched, second) = longest_match(previous, next, stride);
    // The longest proper border gives the shortest period (matched - border).
    // Two or more repeats cannot establish distance, even when only one fit
    // clears the cutoff.
    let mut repeats = second >= matched.div_ceil(2);
    // Require at least half the viewport.
    if matched < rows.div_ceil(2) {
        (matched, repeats) = near_match(previous, next, stride).ok_or(NO_MATCH)?;
    }
    if repeats && matched < rows {
        return Err(NO_MATCH.into());
    }
    Ok((matched, repeats))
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
        self.append_with(frame, overlap)
    }

    fn append_with(
        &mut self,
        frame: &RgbaImage,
        compare: impl FnOnce(&[u8], &[u8], usize) -> Result<(usize, bool), String>,
    ) -> Result<bool, String> {
        if frame.dimensions() != (self.width, self.viewport) {
            return Err("Display size changed during scrolling capture.".into());
        }
        let stride = self.width as usize * 4;
        let previous = &self.pixels[self.pixels.len() - frame.len()..];
        let (shared, repeats) = compare(previous, frame.as_raw(), stride)?;
        if shared == self.viewport as usize {
            self.unsure |= repeats;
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
mod shadow;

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
        for frame in [view(43), view(5), RgbaImage::new(12, 64), changed] {
            assert!(strip.append(&frame).is_err());
        }
        // One row back in this gradient is one color step: not joined, and
        // nothing is joined after it.
        assert!(!strip.append(&view(9)).unwrap());
        assert!(strip.append(&view(12)).is_err());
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

    // Rows that differ clearly, as text does. `shade` is a color change of the
    // kind a wide-gamut Mac display adds while a window scrolls.
    fn lines(y: u32, shade: u8) -> RgbaImage {
        RgbaImage::from_fn(11, 64, |x, row| {
            let row = y + row;
            let ink = (row * 37 % 101) as u8 * 2;
            Rgba([x as u8 + shade, ink + shade, (row % 7) as u8 * 20, 255])
        })
    }

    #[test]
    fn a_small_color_change_is_the_same_content() {
        let mut strip = Strip::new(lines(0, 0)).unwrap();
        for (y, shade, moved) in [(9, 4, true), (30, 1, true), (30, 0, false), (45, 0, true)] {
            assert_eq!(strip.append(&lines(y, shade)).unwrap(), moved, "{y}");
        }
        let result = strip.finish().unwrap();
        assert_eq!(result.height(), 109);
        for y in 0..=45 {
            let part = xcap::image::imageops::crop_imm(&result, 0, y, 11, 64).to_image();
            let want = lines(y, 0);
            let worst = part
                .iter()
                .zip(want.iter())
                .map(|(a, b)| a.abs_diff(*b))
                .max();
            assert!(worst <= Some(4), "{y}");
        }
    }

    #[test]
    fn a_larger_color_change_is_not_the_same_content() {
        let mut strip = Strip::new(lines(0, 0)).unwrap();
        assert!(strip.append(&lines(9, 5)).is_err());
        assert!(strip.append(&lines(0, 5)).is_err());
    }

    #[test]
    fn a_fine_gradient_with_a_color_step_is_refused() {
        // view() changes by one step per row, so a neighbouring shift fits too.
        let shaded = |y| {
            let mut frame = view(y);
            frame.pixels_mut().for_each(|p| p.0[2] = 1);
            frame
        };
        let mut strip = Strip::new(view(0)).unwrap();
        assert!(strip.append(&shaded(9)).is_err());
        // Looks unchanged within one step, but may have moved.
        assert!(!strip.append(&shaded(0)).unwrap());
        assert!(strip.append(&view(9)).is_err());
    }

    #[test]
    fn a_color_change_cannot_make_the_neighbouring_row_win() {
        // Each row is 6 steps from the next, in one channel after the other. A
        // change of 3 puts the true row and its neighbour both 3 steps away.
        let ramp = |y: u32, shade: u8| {
            RgbaImage::from_fn(11, 64, |_, row| {
                let at = |start: u32| ((y + row).saturating_sub(start).min(40) * 6) as u8;
                Rgba([at(0) + shade, at(40) + shade, at(80) + shade, 255])
            })
        };
        let mut strip = Strip::new(ramp(0, 3)).unwrap();
        assert!(strip.append(&ramp(9, 3)).unwrap());
        assert!(strip.append(&ramp(18, 0)).is_err());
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
