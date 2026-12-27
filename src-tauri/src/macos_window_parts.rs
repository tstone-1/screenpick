// A full-screen window on macOS can be several windows. Microsoft Edge in a
// full-screen space is a titled page window plus untitled strips in front of it
// (tabs, toolbar, and a transparent-bottomed one over both), all with the same
// left edge and width. The frontmost piece large enough to be a capture target
// is a strip, so a window capture must first find the page behind it and then
// draw all the pieces into one image.
use std::ffi::c_void;

use objc2_core_foundation::{CFArray, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGDataProvider, CGImage, CGWindowImageOption};
use xcap::{image::RgbaImage, Window};

#[derive(Clone, Debug, PartialEq)]
struct Part {
    id: u32,
    titled: bool,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

impl Part {
    fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.height)
    }

    fn same_column(&self, other: &Part) -> bool {
        self.x == other.x && self.width == other.width
    }
}

#[derive(Debug, PartialEq)]
pub(crate) struct WindowParts {
    pub(crate) main_id: u32,
    ids: Vec<u32>,
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

/// `windows` are the on-screen windows of one process, front to back. `None`
/// means that the selected window stands alone.
fn join_parts(windows: &[Part], selected: u32) -> Option<WindowParts> {
    let selected = windows.iter().position(|part| part.id == selected)?;
    let column = &windows[selected];
    let main = selected
        + windows[selected..]
            .iter()
            .position(|part| part.titled && part.same_column(column))?;

    // Strips lie in front of their page. Another titled window in the same
    // column is a page of its own, and what is in front of it belongs to it.
    let mut strips: Vec<&Part> = windows[..main]
        .iter()
        .rev()
        .filter(|part| part.same_column(column))
        .take_while(|part| !part.titled)
        .collect();

    // Keep only strips that touch the page, directly or through another strip.
    let mut joined = vec![&windows[main]];
    let mut top = i64::from(windows[main].y);
    let mut bottom = windows[main].bottom();
    while let Some(index) = strips
        .iter()
        .position(|part| i64::from(part.y) <= bottom && part.bottom() >= top)
    {
        let part = strips.remove(index);
        top = top.min(i64::from(part.y));
        bottom = bottom.max(part.bottom());
        joined.push(part);
    }
    if joined.len() == 1 || !joined.iter().any(|part| part.id == column.id) {
        return None;
    }

    Some(WindowParts {
        main_id: windows[main].id,
        ids: joined.iter().map(|part| part.id).collect(),
        x: column.x,
        y: i32::try_from(top).ok()?,
        width: column.width,
        height: u32::try_from(bottom - top).ok()?,
    })
}

/// The pieces of the full-screen window that `window` belongs to, if any.
pub(crate) fn window_parts(window: &Window) -> Option<WindowParts> {
    let pid = window.pid().ok()?;
    let parts: Vec<Part> = Window::all()
        .ok()?
        .iter()
        .filter(|other| other.pid().ok() == Some(pid))
        .filter_map(|other| {
            Some(Part {
                id: other.id().ok()?,
                titled: !other.title().ok()?.is_empty(),
                x: other.x().ok()?,
                y: other.y().ok()?,
                width: other.width().ok()?,
                height: other.height().ok()?,
            })
        })
        .collect();
    join_parts(&parts, window.id().ok()?)
}

/// The window that carries the title: the page behind a selected strip, or
/// `window` itself.
pub(crate) fn main_window(window: Window) -> Window {
    let Some(parts) = window_parts(&window) else {
        return window;
    };
    Window::all()
        .ok()
        .and_then(|windows| {
            windows
                .into_iter()
                .find(|other| other.id().ok() == Some(parts.main_id))
        })
        .unwrap_or(window)
}

// The whole CGWindowList capture API is deprecated in favour of ScreenCaptureKit;
// xcap uses its single-window sibling for every other window capture.
#[allow(deprecated)]
pub(crate) fn parts_image(parts: &WindowParts) -> Result<RgbaImage, String> {
    use objc2_core_graphics::CGWindowListCreateImageFromArray;

    let bounds = CGRect::new(
        CGPoint::new(f64::from(parts.x), f64::from(parts.y)),
        CGSize::new(f64::from(parts.width), f64::from(parts.height)),
    );
    // The array holds window ids in place of pointers, so it must have no
    // callbacks: retaining an id would dereference it.
    let mut ids: Vec<*const c_void> = parts
        .ids
        .iter()
        .map(|id| std::ptr::without_provenance(*id as usize))
        .collect();
    let count = isize::try_from(ids.len()).map_err(|err| err.to_string())?;
    let image = unsafe {
        let array = CFArray::new(None, ids.as_mut_ptr(), count, std::ptr::null())
            .ok_or("Could not list the parts of the window.")?;
        CGWindowListCreateImageFromArray(bounds, &array, CGWindowImageOption::Default)
    }
    .ok_or("macOS returned no image for the window.")?;

    let width = CGImage::width(Some(&image));
    let height = CGImage::height(Some(&image));
    let bytes_per_row = CGImage::bytes_per_row(Some(&image));
    let provider = CGImage::data_provider(Some(&image));
    let data = CGDataProvider::data(provider.as_deref())
        .ok_or("Could not read the window image.")?
        .to_vec();
    rgba_from_bgra_rows(&data, width, height, bytes_per_row)
}

fn rgba_from_bgra_rows(
    data: &[u8],
    width: usize,
    height: usize,
    bytes_per_row: usize,
) -> Result<RgbaImage, String> {
    let row_bytes = width * 4;
    if width == 0 || height == 0 || bytes_per_row < row_bytes {
        return Err("macOS returned an empty window image.".to_string());
    }
    let mut pixels = Vec::with_capacity(row_bytes * height);
    // A row can carry padding after its last pixel.
    for row in data.chunks(bytes_per_row).take(height) {
        pixels.extend_from_slice(row.get(..row_bytes).ok_or("The window image is cut off.")?);
    }
    for pixel in pixels.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
    RgbaImage::from_raw(
        u32::try_from(width).map_err(|err| err.to_string())?,
        u32::try_from(height).map_err(|err| err.to_string())?,
        pixels,
    )
    .ok_or_else(|| "The window image is cut off.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(id: u32, titled: bool, x: i32, y: i32, width: u32, height: u32) -> Part {
        Part {
            id,
            titled,
            x,
            y,
            width,
            height,
        }
    }

    // Measured on 2026-12-27: Edge in full screen on a 1920 x 1080 display.
    fn edge_full_screen() -> Vec<Part> {
        vec![
            part(20488, false, 0, 0, 1920, 41),
            part(20487, false, 0, 41, 1920, 73),
            part(21794, false, 0, 0, 1920, 150),
            part(20486, true, 0, 114, 1920, 966),
        ]
    }

    #[test]
    fn every_piece_of_a_full_screen_window_selects_the_whole() {
        for selected in [20488, 20487, 21794, 20486] {
            let parts = join_parts(&edge_full_screen(), selected).expect("pieces should join");
            assert_eq!(parts.main_id, 20486);
            assert_eq!(
                (parts.x, parts.y, parts.width, parts.height),
                (0, 0, 1920, 1080)
            );
            let mut ids = parts.ids;
            ids.sort_unstable();
            assert_eq!(ids, [20486, 20487, 20488, 21794]);
        }
    }

    #[test]
    fn a_strip_over_a_page_of_full_height_joins_it() {
        let windows = [
            part(1, false, -1920, 0, 1920, 130),
            part(2, true, -1920, 0, 1920, 1080),
        ];
        let parts = join_parts(&windows, 1).expect("pieces should join");
        assert_eq!((parts.main_id, parts.y, parts.height), (2, 0, 1080));
    }

    #[test]
    fn a_strip_that_touches_only_another_strip_joins() {
        let windows = [
            part(1, false, 0, 0, 800, 40),
            part(2, false, 0, 40, 800, 60),
            part(3, true, 0, 100, 800, 500),
        ];
        let parts = join_parts(&windows, 3).expect("pieces should join");
        assert_eq!((parts.ids.len(), parts.y, parts.height), (3, 0, 600));
    }

    #[test]
    fn ordinary_windows_stay_alone() {
        // Two tiled windows of one app, and an untitled panel of another width.
        let windows = [
            part(1, false, 10, 40, 300, 200),
            part(2, true, 0, 30, 1920, 525),
            part(3, true, 0, 555, 1920, 525),
        ];
        for selected in [1, 2, 3, 99] {
            assert_eq!(join_parts(&windows, selected), None);
        }
    }

    #[test]
    fn a_strip_away_from_the_page_stays_alone() {
        let windows = [
            part(1, false, 0, 0, 800, 150),
            part(2, true, 0, 300, 800, 500),
        ];
        assert_eq!(join_parts(&windows, 1), None);
        assert_eq!(join_parts(&windows, 2), None);
    }

    #[test]
    fn a_page_does_not_take_the_strips_of_the_page_in_front() {
        let windows = [
            part(1, false, 0, 0, 800, 100),
            part(2, true, 0, 100, 800, 500),
            part(3, true, 0, 50, 800, 700),
        ];
        assert_eq!(join_parts(&windows, 3), None);
        let front = join_parts(&windows, 1).expect("pieces should join");
        assert_eq!((front.main_id, front.height), (2, 600));
    }

    #[test]
    fn rows_lose_their_padding_and_become_rgba() {
        let data = [3, 2, 1, 255, 9, 9, 6, 5, 4, 255, 9, 9];
        let image = rgba_from_bgra_rows(&data, 1, 2, 6).expect("rows should convert");
        assert_eq!(image.into_raw(), [1, 2, 3, 255, 4, 5, 6, 255]);
        assert!(rgba_from_bgra_rows(&data[..6], 1, 2, 6).is_err());
        assert!(rgba_from_bgra_rows(&data, 0, 2, 6).is_err());
    }

    // Against a real full-screen window. Needs Screen Recording for the terminal:
    // PARTS_APP="Microsoft Edge" PARTS_OUT=/some/folder cargo test live_window_parts -- --ignored
    // Bring the app to the front within the five seconds the test waits.
    #[test]
    #[ignore = "captures a window of a running app"]
    fn live_window_parts() {
        let app = std::env::var("PARTS_APP").expect("PARTS_APP names the app");
        let out = std::env::var("PARTS_OUT").expect("PARTS_OUT names the folder");
        std::thread::sleep(std::time::Duration::from_secs(5));
        let strip = Window::all()
            .expect("windows should list")
            .into_iter()
            .find(|window| {
                window.app_name().is_ok_and(|name| name == app)
                    && window.height().is_ok_and(|height| height >= 120)
            })
            .expect("the app should be on screen");
        let parts = window_parts(&strip);
        println!("selected {:?} parts {parts:?}", strip.id());
        let window = main_window(strip);
        assert!(window.title().is_ok_and(|title| !title.is_empty()));
        crate::capture_backend::window_image(&window)
            .expect("the window should capture")
            .save(std::path::Path::new(&out).join("parts.png"))
            .expect("the image should save");
    }
}
