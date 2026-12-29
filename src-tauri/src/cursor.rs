//! The mouse pointer in a capture. No capture API used here draws it, so it is
//! read from the system and drawn into the finished image.
//!
//! This file holds the geometry and the drawing, without any system call, so all
//! of it is tested on every platform. `cursor_windows.rs` and `cursor_macos.rs`
//! only read the current pointer.

use xcap::image::RgbaImage;

/// What one pixel of a pointer does to the picture below it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CursorPixel {
    /// Red, green, blue, alpha; the colors are already multiplied by the alpha.
    Blend([u8; 4]),
    /// Turns the color below into its opposite, as the text pointer of some
    /// Windows cursor schemes does.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Invert,
}

const CLEAR: CursorPixel = CursorPixel::Blend([0; 4]);

/// The picture of a pointer.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CursorShape {
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) pixels: Vec<CursorPixel>,
    /// The pixel that points, from the top left corner of the picture.
    pub(crate) hot_spot: (f64, f64),
    /// Size of one of these pixels in desktop units: 0.5 for a Retina picture on
    /// macOS, more than 1 where Windows shows a pointer larger than its bitmap.
    pub(crate) pixel_size: f64,
}

/// A pointer as it was at one moment.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct CursorSnapshot {
    pub(crate) shape: CursorShape,
    /// Where it pointed, in the desktop coordinates xcap uses: physical pixels
    /// on Windows, display points on macOS. Negative left of and above the
    /// primary display.
    pub(crate) position: (f64, f64),
}

/// The part of the desktop an image shows, in the same coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct CaptureArea {
    pub(crate) x: f64,
    pub(crate) y: f64,
    /// Image pixels per desktop unit.
    pub(crate) scale: f64,
}

impl CaptureArea {
    /// The area at `(x, y)` that is `width` desktop units wide and gave an image
    /// of `image_width` pixels.
    pub(crate) fn new(x: f64, y: f64, width: f64, image_width: u32) -> Self {
        // Windows counts the desktop in pixels, so the two can differ only by a
        // window that changed its size meanwhile. That must not blur the pointer.
        let scale = if cfg!(target_os = "windows") || width <= 0.0 {
            1.0
        } else {
            f64::from(image_width) / width
        };
        Self { x, y, scale }
    }

    fn contains(&self, point: (f64, f64), image: &RgbaImage) -> bool {
        let x = (point.0 - self.x) * self.scale;
        let y = (point.1 - self.y) * self.scale;
        x >= 0.0 && y >= 0.0 && x < f64::from(image.width()) && y < f64::from(image.height())
    }
}

/// Draw `cursor` where it was. A pointer that pointed outside the area is left
/// out, also if a corner of its picture would reach in.
pub(crate) fn draw_cursor(image: &mut RgbaImage, area: CaptureArea, cursor: &CursorSnapshot) {
    let shape = &cursor.shape;
    let ratio = shape.pixel_size * area.scale;
    if !area.contains(cursor.position, image) || !ratio.is_finite() || ratio <= 0.0 {
        return;
    }
    // Whole pixels, so that a pointer drawn at its own size stays sharp.
    let origin = |position: f64, start: f64, hot: f64| {
        ((position - start) * area.scale - hot * ratio).round() as i64
    };
    let left = origin(cursor.position.0, area.x, shape.hot_spot.0);
    let top = origin(cursor.position.1, area.y, shape.hot_spot.1);
    let size = |pixels: u32| (f64::from(pixels) * ratio).ceil() as i64;

    for row in 0..size(shape.height) {
        for column in 0..size(shape.width) {
            let (Ok(x), Ok(y)) = (u32::try_from(left + column), u32::try_from(top + row)) else {
                continue;
            };
            let Some(pixel) = image.get_pixel_mut_checked(x, y) else {
                continue;
            };
            pixel.0 = drawn(
                pixel.0,
                shape.around(
                    (column as f64 + 0.5) / ratio - 0.5,
                    (row as f64 + 0.5) / ratio - 0.5,
                ),
            );
        }
    }
}

impl CursorShape {
    fn pixel(&self, x: i64, y: i64) -> CursorPixel {
        if x < 0 || y < 0 || x >= i64::from(self.width) || y >= i64::from(self.height) {
            return CLEAR;
        }
        self.pixels
            .get((y * i64::from(self.width) + x) as usize)
            .copied()
            .unwrap_or(CLEAR)
    }

    /// The four pixels around a point between pixel centers, with their weights.
    fn around(&self, x: f64, y: f64) -> [(CursorPixel, f64); 4] {
        let (left, top) = (x.floor(), y.floor());
        let (right_part, bottom_part) = (x - left, y - top);
        let at = |dx: i64, dy: i64| self.pixel(left as i64 + dx, top as i64 + dy);
        [
            (at(0, 0), (1.0 - right_part) * (1.0 - bottom_part)),
            (at(1, 0), right_part * (1.0 - bottom_part)),
            (at(0, 1), (1.0 - right_part) * bottom_part),
            (at(1, 1), right_part * bottom_part),
        ]
    }
}

/// `below` with a weighted mix of pointer pixels over it. Each of them is applied
/// to the picture on its own and the results are mixed: an inverting pixel has no
/// color that could be mixed beforehand.
fn drawn(below: [u8; 4], pixels: [(CursorPixel, f64); 4]) -> [u8; 4] {
    let alpha_below = f64::from(below[3]) / 255.0;
    let mut mixed = [0.0; 4];
    for (pixel, weight) in pixels {
        let (over, below, keep) = match pixel {
            CursorPixel::Blend(over) => (over, below, 1.0 - f64::from(over[3]) / 255.0),
            CursorPixel::Invert => {
                let [r, g, b, a] = below;
                ([0; 4], [255 - r, 255 - g, 255 - b, a], 1.0)
            }
        };
        for (channel, sum) in mixed.iter_mut().enumerate() {
            // The picture's color is not multiplied by its alpha yet.
            let under = match channel {
                3 => f64::from(below[3]),
                _ => f64::from(below[channel]) * alpha_below,
            };
            *sum += weight * (f64::from(over[channel]) + under * keep);
        }
    }
    let alpha = mixed[3];
    if alpha <= 0.0 {
        return below;
    }
    let color = |channel: usize| (mixed[channel] * 255.0 / alpha).round() as u8;
    [color(0), color(1), color(2), alpha.round() as u8]
}

/// Whether the pointer on screen now belongs into a capture: the setting is on
/// and none of our picker overlays is open, whose crosshair it would be.
/// `visible_windows` are the labels of our own windows that are on screen.
pub(crate) fn belongs_in_capture<'a>(
    include_cursor: bool,
    mut visible_windows: impl Iterator<Item = &'a str>,
) -> bool {
    include_cursor && visible_windows.all(|label| label == "main")
}

/// The pointer as it is on screen now, or `None` when it is hidden. On other
/// systems than Windows and macOS there is no pointer to read, and a capture
/// stays without one.
pub(crate) fn current() -> Option<CursorSnapshot> {
    #[cfg(target_os = "windows")]
    return crate::cursor_windows::current();
    #[cfg(target_os = "macos")]
    return crate::cursor_macos::current();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use xcap::image::Rgba;

    const RED: CursorPixel = CursorPixel::Blend([255, 0, 0, 255]);
    const GRAY: [u8; 4] = [100, 100, 100, 255];

    fn picture(width: u32, height: u32) -> RgbaImage {
        RgbaImage::from_pixel(width, height, Rgba(GRAY))
    }

    /// A pointer of `size` x `size` red pixels.
    fn red(size: u32, hot_spot: (f64, f64), position: (f64, f64)) -> CursorSnapshot {
        CursorSnapshot {
            shape: CursorShape {
                width: size,
                height: size,
                pixels: vec![RED; (size * size) as usize],
                hot_spot,
                pixel_size: 1.0,
            },
            position,
        }
    }

    fn area(x: f64, y: f64, scale: f64) -> CaptureArea {
        CaptureArea { x, y, scale }
    }

    /// Left, top, right and bottom of the changed pixels, the last two exclusive.
    fn changed(image: &RgbaImage) -> Option<(u32, u32, u32, u32)> {
        let points: Vec<_> = image
            .enumerate_pixels()
            .filter(|(_, _, pixel)| pixel.0 != GRAY)
            .map(|(x, y, _)| (x, y))
            .collect();
        Some((
            points.iter().map(|p| p.0).min()?,
            points.iter().map(|p| p.1).min()?,
            points.iter().map(|p| p.0).max()? + 1,
            points.iter().map(|p| p.1).max()? + 1,
        ))
    }

    fn drawn_at(area: CaptureArea, cursor: &CursorSnapshot) -> Option<(u32, u32, u32, u32)> {
        let mut image = picture(100, 80);
        draw_cursor(&mut image, area, cursor);
        changed(&image)
    }

    #[test]
    fn the_hot_spot_lies_on_the_position() {
        let cursor = red(8, (3.0, 5.0), (40.0, 30.0));
        assert_eq!(
            drawn_at(area(0.0, 0.0, 1.0), &cursor),
            Some((37, 25, 45, 33))
        );
    }

    #[test]
    fn a_region_and_a_display_left_of_the_primary_one_shift_it() {
        let cursor = red(4, (0.0, 0.0), (-1900.0, -250.0));
        let display = area(-1920.0, -300.0, 1.0);
        assert_eq!(drawn_at(display, &cursor), Some((20, 50, 24, 54)));
        // The same pointer in a region that starts 10, 40 into that display.
        let region = area(-1910.0, -260.0, 1.0);
        assert_eq!(drawn_at(region, &cursor), Some((10, 10, 14, 14)));
        // And on the primary display it is not to be seen.
        assert_eq!(drawn_at(area(0.0, 0.0, 1.0), &cursor), None);
    }

    #[test]
    fn it_is_clipped_at_each_edge() {
        for (position, expected) in [
            ((1.0, 40.0), (0, 37, 6, 45)),
            ((98.0, 40.0), (95, 37, 100, 45)),
            ((50.0, 2.0), (47, 0, 55, 7)),
            ((50.0, 79.0), (47, 76, 55, 80)),
        ] {
            let cursor = red(8, (3.0, 3.0), position);
            assert_eq!(drawn_at(area(0.0, 0.0, 1.0), &cursor), Some(expected));
        }
    }

    #[test]
    fn a_pointer_that_points_outside_is_left_out() {
        for position in [(-1.0, 10.0), (100.0, 10.0), (10.0, -1.0), (10.0, 80.0)] {
            // Large enough to reach into the picture from every side.
            let cursor = red(40, (20.0, 20.0), position);
            assert_eq!(drawn_at(area(0.0, 0.0, 1.0), &cursor), None, "{position:?}");
        }
    }

    #[test]
    fn display_points_and_retina_pictures_scale_it() {
        // A 2x picture (0.5 points per pixel) on a 2x display: its own size.
        let mut cursor = red(16, (8.0, 4.0), (20.0, 10.0));
        cursor.shape.pixel_size = 0.5;
        assert_eq!(
            drawn_at(area(0.0, 0.0, 2.0), &cursor),
            Some((32, 16, 48, 32))
        );
        // The same on a 1x display: half of it, still pointing at 20, 10.
        assert_eq!(
            drawn_at(area(0.0, 0.0, 1.0), &cursor),
            Some((16, 8, 24, 16))
        );
        // A 1x picture on a 2x display: twice its size. Its soft edge adds one
        // pixel at the far sides at most.
        let cursor = red(8, (4.0, 2.0), (20.0, 10.0));
        let (left, top, right, bottom) = drawn_at(area(0.0, 0.0, 2.0), &cursor).unwrap();
        assert_eq!((left, top), (32, 16));
        assert_eq!((right, bottom), (48, 32));
    }

    #[test]
    fn a_pointer_at_its_own_size_is_not_smoothed() {
        let mut cursor = red(3, (1.0, 1.0), (10.4, 10.4));
        cursor.shape.pixels[4] = CursorPixel::Blend([0, 0, 0, 255]);
        let mut image = picture(100, 80);
        draw_cursor(&mut image, area(0.0, 0.0, 1.0), &cursor);
        assert_eq!(image.get_pixel(10, 10).0, [0, 0, 0, 255]);
        assert_eq!(image.get_pixel(9, 9).0, [255, 0, 0, 255]);
        assert_eq!(image.get_pixel(11, 11).0, [255, 0, 0, 255]);
        assert_eq!(changed(&image), Some((9, 9, 12, 12)));
    }

    #[test]
    fn each_kind_of_pixel_does_its_own_thing() {
        let one = |pixel, below: [u8; 4]| {
            let mut cursor = red(1, (0.0, 0.0), (0.0, 0.0));
            cursor.shape.pixels = vec![pixel];
            let mut image = RgbaImage::from_pixel(1, 1, Rgba(below));
            draw_cursor(&mut image, area(0.0, 0.0, 1.0), &cursor);
            image.get_pixel(0, 0).0
        };
        let dark = [10, 200, 30, 255];
        assert_eq!(one(CLEAR, dark), dark);
        assert_eq!(one(RED, dark), [255, 0, 0, 255]);
        assert_eq!(one(CursorPixel::Invert, dark), [245, 55, 225, 255]);
        // A half transparent black shadow.
        let shadow = CursorPixel::Blend([0, 0, 0, 128]);
        assert_eq!(one(shadow, dark), [5, 100, 15, 255]);
        // Over a transparent corner of a window only the pointer remains.
        assert_eq!(one(RED, [0; 4]), [255, 0, 0, 255]);
        assert_eq!(one(shadow, [0; 4]), [0, 0, 0, 128]);
        // Over a half transparent edge both count by their share.
        assert_eq!(one(shadow, [200, 200, 200, 100]), [56, 56, 56, 178]);
        assert_eq!(one(CLEAR, [0; 4]), [0; 4]);
        assert_eq!(one(CursorPixel::Invert, [0; 4]), [0; 4]);
    }

    #[test]
    fn the_crosshair_of_a_picker_is_no_pointer_to_capture() {
        let belongs =
            |wanted, labels: &[&'static str]| belongs_in_capture(wanted, labels.iter().copied());
        assert!(belongs(true, &[]));
        assert!(belongs(true, &["main"]));
        assert!(!belongs(false, &["main"]));
        for overlay in ["region-selector", "window-selector", "screen-overlay-0"] {
            assert!(!belongs(true, &["main", overlay]));
            assert!(!belongs(true, &[overlay]));
        }
    }

    #[test]
    fn an_impossible_scale_draws_nothing() {
        for pixel_size in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            let mut cursor = red(8, (0.0, 0.0), (10.0, 10.0));
            cursor.shape.pixel_size = pixel_size;
            assert_eq!(drawn_at(area(0.0, 0.0, 1.0), &cursor), None);
        }
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn the_image_size_gives_the_scale_of_display_points() {
        assert_eq!(
            CaptureArea::new(5.0, 6.0, 1512.0, 3024),
            area(5.0, 6.0, 2.0)
        );
        assert_eq!(CaptureArea::new(5.0, 6.0, 0.0, 3024), area(5.0, 6.0, 1.0));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn a_resized_window_does_not_scale_the_pointer() {
        assert_eq!(
            CaptureArea::new(5.0, 6.0, 1000.0, 1002),
            area(5.0, 6.0, 1.0)
        );
    }
}
