//! The pixels for the loupe of the region overlay.
//!
//! The overlay is a transparent window over the live screen, and a webview cannot
//! read what is behind it. So one picture of the display is taken before the
//! overlay is shown, kept in memory while the selection is open, and the page asks
//! for the pixels around the pointer. The capture itself is still taken from the
//! live screen after the overlay is gone.

use serde::Serialize;
use specta::Type;
use xcap::image::RgbaImage;

/// More than this many pixels to each side are never needed: 8 for a display at
/// 100 %, 24 at 300 %.
const LARGEST_RADIUS: u32 = 32;

// A square of the display around the pointer.
#[derive(Serialize, Clone, Debug, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LoupePixels {
    // The pixel in the middle, counted from the display's top left corner.
    x: u32,
    y: u32,
    // Rows of red, green, blue, alpha. Pixels beyond the display are transparent.
    rgba: Vec<u8>,
}

/// One picture of the display and what is needed to find a point of the page in
/// it. The page counts in CSS pixels, a selection is rounded to desktop units
/// (physical pixels on Windows, points on macOS), and the picture has one or more
/// pixels for each of those.
pub(crate) struct LoupeSnapshot {
    pub(crate) image: RgbaImage,
    pub(crate) css_to_desktop: f64,
    pub(crate) desktop_size: (u32, u32),
}

impl LoupeSnapshot {
    /// The pixels around the point `(x, y)` of the page, which is the one a
    /// selection that starts there has in its corner.
    pub(crate) fn around(&self, x: f64, y: f64, radius: u32) -> Option<LoupePixels> {
        let (width, height) = self.image.dimensions();
        let (columns, rows) = self.desktop_size;
        if !x.is_finite() || !y.is_finite() || columns == 0 || rows == 0 || radius > LARGEST_RADIUS
        {
            return None;
        }
        let x = self.image_pixel(x, columns, width)?;
        let y = self.image_pixel(y, rows, height)?;

        let radius = i64::from(radius);
        let mut rgba = Vec::with_capacity(((2 * radius + 1).pow(2) * 4) as usize);
        for row in i64::from(y) - radius..=i64::from(y) + radius {
            for column in i64::from(x) - radius..=i64::from(x) + radius {
                let pixel = u32::try_from(column)
                    .ok()
                    .zip(u32::try_from(row).ok())
                    .and_then(|(column, row)| self.image.get_pixel_checked(column, row));
                rgba.extend(pixel.map_or([0; 4], |pixel| pixel.0));
            }
        }
        Some(LoupePixels { x, y, rgba })
    }

    // The same rounding as `clipped_axis` in region.rs.
    fn image_pixel(&self, css: f64, units: u32, pixels: u32) -> Option<u32> {
        let unit = (css * self.css_to_desktop)
            .round()
            .clamp(0.0, f64::from(units - 1));
        let pixel = (unit * f64::from(pixels) / f64::from(units)).floor() as u32;
        Some(pixel.min(pixels.checked_sub(1)?))
    }
}

/// Holds the snapshot of the current selection. It is taken on another thread
/// while the page loads, and it must be in before the overlay is shown: one taken
/// later would show the overlay itself.
pub(crate) struct SnapshotSlot<T>(Slot<T>);

enum Slot<T> {
    Empty,
    Awaited(u32),
    Filled(u32, T),
}

impl<T> Default for SnapshotSlot<T> {
    fn default() -> Self {
        Self(Slot::Empty)
    }
}

impl<T> SnapshotSlot<T> {
    /// A new selection, with a snapshot on its way.
    pub(crate) fn expect(&mut self, id: u32) {
        self.0 = Slot::Awaited(id);
    }

    pub(crate) fn is_awaited(&self, id: u32) -> bool {
        matches!(self.0, Slot::Awaited(awaited) if awaited == id)
    }

    /// `None` says that it could not be taken. Anything for another selection, or
    /// after `stop_waiting`, is dropped.
    pub(crate) fn fill(&mut self, id: u32, snapshot: Option<T>) {
        if self.is_awaited(id) {
            self.0 = snapshot.map_or(Slot::Empty, |snapshot| Slot::Filled(id, snapshot));
        }
    }

    /// The overlay is about to be shown.
    pub(crate) fn stop_waiting(&mut self, id: u32) {
        if self.is_awaited(id) {
            self.0 = Slot::Empty;
        }
    }

    pub(crate) fn clear(&mut self) {
        self.0 = Slot::Empty;
    }

    pub(crate) fn get(&self, id: u32) -> Option<&T> {
        match &self.0 {
            Slot::Filled(filled, snapshot) if *filled == id => Some(snapshot),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xcap::image::Rgba;

    /// A picture whose pixels say where they are.
    fn snapshot(size: (u32, u32), css_to_desktop: f64, desktop_size: (u32, u32)) -> LoupeSnapshot {
        LoupeSnapshot {
            image: RgbaImage::from_fn(size.0, size.1, |x, y| Rgba([x as u8, y as u8, 7, 255])),
            css_to_desktop,
            desktop_size,
        }
    }

    fn at(pixels: &LoupePixels, radius: usize, column: usize, row: usize) -> [u8; 4] {
        let start = (row * (2 * radius + 1) + column) * 4;
        pixels.rgba[start..start + 4].try_into().unwrap()
    }

    #[test]
    fn the_middle_is_the_pixel_under_the_pointer() {
        let pixels = snapshot((200, 100), 1.0, (200, 100))
            .around(40.0, 30.0, 8)
            .unwrap();
        assert_eq!((pixels.x, pixels.y), (40, 30));
        assert_eq!(pixels.rgba.len(), 17 * 17 * 4);
        assert_eq!(at(&pixels, 8, 8, 8), [40, 30, 7, 255]);
        assert_eq!(at(&pixels, 8, 0, 0), [32, 22, 7, 255]);
        assert_eq!(at(&pixels, 8, 16, 0), [48, 22, 7, 255]);
        assert_eq!(at(&pixels, 8, 0, 16), [32, 38, 7, 255]);
    }

    #[test]
    fn a_scaled_display_is_read_in_its_own_pixels() {
        // Windows at 150 %: the page is smaller than the picture.
        let pixels = snapshot((240, 150), 1.5, (240, 150))
            .around(33.0, 21.0, 2)
            .unwrap();
        assert_eq!((pixels.x, pixels.y), (50, 32));
        assert_eq!(at(&pixels, 2, 2, 2), [50, 32, 7, 255]);
        // macOS on Retina: the page counts points, two pixels each.
        let pixels = snapshot((240, 150), 1.0, (120, 75))
            .around(33.4, 21.0, 2)
            .unwrap();
        assert_eq!((pixels.x, pixels.y), (66, 42));
        // Its right and bottom edge belong to the last point.
        let pixels = snapshot((240, 150), 1.0, (120, 75))
            .around(120.0, 75.0, 2)
            .unwrap();
        assert_eq!((pixels.x, pixels.y), (238, 148));
    }

    #[test]
    fn beyond_the_display_it_is_transparent() {
        let display = snapshot((200, 100), 1.0, (200, 100));
        let corner = display.around(0.0, 0.0, 3).unwrap();
        assert_eq!(at(&corner, 3, 3, 3), [0, 0, 7, 255]);
        assert_eq!(at(&corner, 3, 2, 3), [0; 4]);
        assert_eq!(at(&corner, 3, 3, 2), [0; 4]);
        // The page's right and bottom edge are one step past the last pixel.
        let corner = display.around(200.0, 100.0, 3).unwrap();
        assert_eq!((corner.x, corner.y), (199, 99));
        assert_eq!(at(&corner, 3, 3, 3), [199, 99, 7, 255]);
        assert_eq!(at(&corner, 3, 4, 3), [0; 4]);
        assert_eq!(at(&corner, 3, 3, 4), [0; 4]);
    }

    #[test]
    fn a_senseless_question_has_no_answer() {
        let display = snapshot((200, 100), 1.0, (200, 100));
        assert!(display.around(f64::NAN, 1.0, 3).is_none());
        assert!(display.around(1.0, f64::INFINITY, 3).is_none());
        assert!(display.around(1.0, 1.0, LARGEST_RADIUS + 1).is_none());
        assert!(snapshot((0, 0), 1.0, (0, 0)).around(1.0, 1.0, 3).is_none());
    }

    #[test]
    fn a_snapshot_in_time_is_kept_for_its_selection_only() {
        let mut slot = SnapshotSlot::default();
        slot.expect(1);
        assert!(slot.is_awaited(1));
        slot.fill(1, Some("picture"));
        slot.stop_waiting(1);
        assert_eq!(slot.get(1), Some(&"picture"));
        assert_eq!(slot.get(2), None);
        slot.clear();
        assert_eq!(slot.get(1), None);
    }

    #[test]
    fn a_late_snapshot_would_show_the_overlay_and_is_dropped() {
        let mut slot = SnapshotSlot::default();
        slot.expect(1);
        slot.stop_waiting(1);
        slot.fill(1, Some("picture"));
        assert_eq!(slot.get(1), None);
    }

    #[test]
    fn a_snapshot_of_an_earlier_selection_is_dropped() {
        let mut slot = SnapshotSlot::default();
        slot.expect(1);
        slot.expect(2);
        slot.fill(1, Some("old"));
        assert!(slot.is_awaited(2));
        slot.fill(2, None);
        assert!(!slot.is_awaited(2));
        assert_eq!(slot.get(2), None);
    }
}
