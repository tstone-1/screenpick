//! Reads the mouse pointer on Windows.
//!
//! GDI draws every kind of cursor (monochrome, inverting, masked, with alpha), so
//! it does the interpretation: the cursor is drawn once on black and once on
//! white, and the two results say what each of its pixels does.

use scopeguard::guard;
use windows::Win32::{
    Foundation::POINT,
    Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetObjectW,
        MonitorFromPoint, SelectObject, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS,
        MONITOR_DEFAULTTONEAREST,
    },
    UI::{
        HiDpi::{GetDpiForMonitor, GetSystemMetricsForDpi, MDT_EFFECTIVE_DPI},
        WindowsAndMessaging::{
            DrawIconEx, GetCursorInfo, GetIconInfo, GetSystemMetrics, CURSORINFO, CURSOR_SHOWING,
            DI_NORMAL, HCURSOR, HICON, ICONINFO, SM_CXCURSOR,
        },
    },
};

use crate::cursor::{CursorPixel, CursorShape, CursorSnapshot};

pub(crate) fn current() -> Option<CursorSnapshot> {
    let mut info = CURSORINFO {
        cbSize: std::mem::size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: `info` is a live CURSORINFO of the size it states.
    unsafe { GetCursorInfo(&mut info) }
        .inspect_err(|err| log::warn!("could not read the mouse pointer: {err}"))
        .ok()?;
    // Hidden by a program, or suppressed because the last input was touch.
    if info.flags != CURSOR_SHOWING {
        return None;
    }
    let mut shape = shape(info.hCursor)
        .inspect_err(|err| log::warn!("could not draw the mouse pointer: {err}"))
        .ok()?;
    shape.pixel_size = display_factor(shape.width, info.ptScreenPos);
    Some(CursorSnapshot {
        shape,
        position: (f64::from(info.ptScreenPos.x), f64::from(info.ptScreenPos.y)),
    })
}

/// How much larger than its bitmap the pointer is shown on the display at `point`.
fn display_factor(bitmap: u32, point: POINT) -> f64 {
    let (mut dpi, mut dpi_y) = (0, 0);
    // SAFETY: plain queries; the out pointers are live u32 values.
    unsafe {
        let monitor = MonitorFromPoint(point, MONITOR_DEFAULTTONEAREST);
        if GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y).is_err() {
            return 1.0;
        }
        scale_factor(
            bitmap,
            GetSystemMetrics(SM_CXCURSOR),
            GetSystemMetricsForDpi(SM_CXCURSOR, dpi),
        )
    }
}

/// Windows shows a pointer of the standard size at the size of the display it is
/// on, while its handle keeps the bitmap for the scaling of the primary display.
/// Any other size was chosen by the program or in the accessibility settings.
fn scale_factor(bitmap: u32, standard: i32, on_this_display: i32) -> f64 {
    if standard <= 0 || on_this_display <= 0 || i64::from(bitmap) != i64::from(standard) {
        return 1.0;
    }
    f64::from(on_this_display) / f64::from(standard)
}

fn shape(cursor: HCURSOR) -> windows::core::Result<CursorShape> {
    let icon = HICON(cursor.0);
    let mut info = ICONINFO::default();
    // SAFETY: a stale handle makes the call fail. The bitmaps it returns are
    // copies owned by this function; the guards free them.
    unsafe { GetIconInfo(icon, &mut info) }?;
    let _mask = guard(info.hbmMask, |bitmap| {
        let _ = unsafe { DeleteObject(bitmap.into()) };
    });
    let _color = guard(info.hbmColor, |bitmap| {
        if !bitmap.is_invalid() {
            let _ = unsafe { DeleteObject(bitmap.into()) };
        }
    });
    // A monochrome cursor has no color bitmap; its mask holds two pictures, one
    // above the other.
    let monochrome = info.hbmColor.is_invalid();
    let mut bitmap = BITMAP::default();
    let read = unsafe {
        GetObjectW(
            if monochrome {
                info.hbmMask
            } else {
                info.hbmColor
            }
            .into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(std::ptr::from_mut(&mut bitmap).cast()),
        )
    };
    let (width, height) = (
        bitmap.bmWidth,
        if monochrome {
            bitmap.bmHeight / 2
        } else {
            bitmap.bmHeight
        },
    );
    if read == 0 || !(1..=1024).contains(&width) || !(1..=1024).contains(&height) {
        return Err(windows::core::Error::new(
            windows::Win32::Foundation::E_INVALIDARG,
            "unexpected cursor bitmap",
        ));
    }

    let on_black = render(icon, width, height, 0)?;
    let on_white = render(icon, width, height, 255)?;
    Ok(CursorShape {
        width: width.unsigned_abs(),
        height: height.unsigned_abs(),
        pixels: on_black
            .as_chunks::<4>()
            .0
            .iter()
            .zip(on_white.as_chunks::<4>().0)
            .map(|(black, white)| cursor_pixel(*black, *white))
            .collect(),
        hot_spot: (f64::from(info.xHotspot), f64::from(info.yHotspot)),
        pixel_size: 1.0,
    })
}

/// The cursor drawn by GDI on one gray, as rows of blue, green, red, unused.
fn render(icon: HICON, width: i32, height: i32, below: u8) -> windows::core::Result<Vec<u8>> {
    let size = width as usize * height as usize * 4;
    let header = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            // Negative: the first row is the top one.
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            ..Default::default()
        },
        ..Default::default()
    };
    // SAFETY: every handle is created here and freed by its guard, the bitmap
    // after it was taken out of the device context. `bits` points to `size` bytes
    // for as long as the bitmap lives, and GdiFlush ends all drawing before the
    // bytes are read.
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return Err(windows::core::Error::from_thread());
        }
        let dc = guard(dc, |dc| {
            let _ = DeleteDC(dc);
        });
        let mut pixels = std::mem::MaybeUninit::uninit();
        let bitmap = CreateDIBSection(
            Some(*dc),
            &header,
            DIB_RGB_COLORS,
            pixels.as_mut_ptr(),
            None,
            0,
        )?;
        let bitmap = guard(bitmap, |bitmap| {
            let _ = DeleteObject(bitmap.into());
        });
        // CreateDIBSection initializes ppvBits on success. The binding checks
        // the handle above. Require a non-null pixel buffer for both accesses.
        let bits = std::ptr::NonNull::new(pixels.assume_init().cast::<u8>()).ok_or_else(|| {
            windows::core::Error::new(
                windows::Win32::Foundation::E_POINTER,
                "missing cursor bitmap pixels",
            )
        })?;
        let previous = SelectObject(*dc, (*bitmap).into());
        let _selected = guard((), |()| {
            SelectObject(*dc, previous);
        });
        bits.write_bytes(below, size);
        DrawIconEx(*dc, 0, 0, icon, width, height, 0, None, DI_NORMAL)?;
        let _ = GdiFlush();
        Ok(std::slice::from_raw_parts(bits.as_ptr(), size).to_vec())
    }
}

/// What a cursor pixel does, from its result on black and on white (blue, green,
/// red). An opaque one gives the same color on both, a transparent one leaves
/// both as they were, and an inverting one swaps them.
fn cursor_pixel(on_black: [u8; 4], on_white: [u8; 4]) -> CursorPixel {
    let [blue, green, red, _] = on_black;
    let let_through = (0..3)
        .map(|c| i16::from(on_white[c]) - i16::from(on_black[c]))
        .max()
        .unwrap_or(0);
    if let_through < -127 {
        return CursorPixel::Invert;
    }
    let alpha = (255 - let_through.max(0)) as u8;
    CursorPixel::Blend([red.min(alpha), green.min(alpha), blue.min(alpha), alpha])
}

// The cursors are loaded or made by the tests. None of them looks at the real
// pointer except the last one, which only reads it.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::cursor::{draw_cursor, CaptureArea};
    use windows::{
        core::PCWSTR,
        Win32::UI::WindowsAndMessaging::{
            CreateCursor, DestroyCursor, LoadCursorW, IDC_ARROW, IDC_CROSS, IDC_HAND, IDC_IBEAM,
            IDC_SIZEALL, IDC_WAIT,
        },
    };
    use xcap::image::{Rgba, RgbaImage};

    fn system(name: PCWSTR) -> HCURSOR {
        unsafe { LoadCursorW(None, name) }.expect("system cursor")
    }

    // 32 x 32: the left quarter opaque black, the next white, the next inverting,
    // the last transparent.
    fn monochrome() -> HCURSOR {
        let row = |bytes: [u8; 4]| bytes.repeat(32);
        let and = row([0x00, 0x00, 0xff, 0xff]);
        let xor = row([0x00, 0xff, 0xff, 0x00]);
        unsafe { CreateCursor(None, 7, 9, 32, 32, and.as_ptr().cast(), xor.as_ptr().cast()) }
            .expect("monochrome cursor")
    }

    /// The largest difference between our drawing on `gray` and that of GDI, and
    /// how many pixels the cursor changed.
    fn compare(cursor: HCURSOR, gray: u8) -> (u8, usize) {
        let shape = shape(cursor).expect("shape");
        let (width, height) = (shape.width, shape.height);
        let direct = render(HICON(cursor.0), width as i32, height as i32, gray).expect("render");
        let mut image = RgbaImage::from_pixel(width, height, Rgba([gray, gray, gray, 255]));
        let position = shape.hot_spot;
        let area = CaptureArea {
            x: 0.0,
            y: 0.0,
            scale: 1.0,
        };
        draw_cursor(&mut image, area, &CursorSnapshot { shape, position });
        let mut worst = 0;
        let mut changed = 0;
        for (ours, gdi) in image.pixels().zip(direct.as_chunks::<4>().0) {
            let [r, g, b, a] = ours.0;
            assert_eq!(a, 255);
            changed += usize::from([r, g, b] != [gray; 3]);
            for (one, other) in [(b, gdi[0]), (g, gdi[1]), (r, gdi[2])] {
                worst = worst.max(one.abs_diff(other));
            }
        }
        (worst, changed)
    }

    #[test]
    fn system_cursors_come_out_as_windows_draws_them() {
        for name in [
            IDC_ARROW,
            IDC_IBEAM,
            IDC_CROSS,
            IDC_HAND,
            IDC_WAIT,
            IDC_SIZEALL,
        ] {
            for gray in [0, 60, 128, 200, 255] {
                let (worst, changed) = compare(system(name), gray);
                assert!(worst <= 2, "off by {worst} on {gray}");
                // A cursor can be all black or all white, so not on 0 and 255.
                assert!(changed > 10 || gray == 0 || gray == 255, "nothing drawn");
            }
        }
    }

    #[test]
    fn a_monochrome_cursor_covers_inverts_and_lets_through() {
        let cursor = monochrome();
        let shape = shape(cursor).expect("shape");
        assert_eq!((shape.width, shape.height), (32, 32));
        assert_eq!(shape.hot_spot, (7.0, 9.0));
        for row in shape.pixels.as_chunks::<32>().0 {
            assert_eq!(row[0], CursorPixel::Blend([0, 0, 0, 255]));
            assert_eq!(row[8], CursorPixel::Blend([255, 255, 255, 255]));
            assert_eq!(row[16], CursorPixel::Invert);
            assert_eq!(row[24], CursorPixel::Blend([0; 4]));
        }
        // GDI itself agrees, the inverted part included.
        let (worst, changed) = compare(cursor, 60);
        assert_eq!(worst, 0);
        assert_eq!(changed, 24 * 32);
        let _ = unsafe { DestroyCursor(cursor) };
    }

    #[test]
    fn the_hot_spot_is_that_of_the_cursor() {
        // The tip of the arrow is its hot spot: something is drawn within two
        // pixels of it. The text pointer has it near its middle.
        let arrow = shape(system(IDC_ARROW)).expect("arrow");
        let (x, y) = arrow.hot_spot;
        assert!(arrow.pixels.iter().enumerate().any(|(i, pixel)| {
            let (px, py) = (i as u32 % arrow.width, i as u32 / arrow.width);
            *pixel != CursorPixel::Blend([0; 4])
                && (f64::from(px) - x).abs() <= 2.0
                && (f64::from(py) - y).abs() <= 2.0
        }));
        let beam = shape(system(IDC_IBEAM)).expect("text pointer");
        assert!(beam.hot_spot.1 > f64::from(beam.height) / 4.0);
        assert!(beam.hot_spot.1 < f64::from(beam.height) * 3.0 / 4.0);
    }

    #[test]
    fn pixels_are_read_from_the_two_drawings() {
        let gray = |v: u8| [v, v, v, 0];
        assert_eq!(cursor_pixel(gray(0), gray(255)), CursorPixel::Blend([0; 4]));
        assert_eq!(
            cursor_pixel([3, 2, 1, 0], [3, 2, 1, 0]),
            CursorPixel::Blend([1, 2, 3, 255])
        );
        assert_eq!(
            cursor_pixel(gray(0), gray(127)),
            CursorPixel::Blend([0, 0, 0, 128])
        );
        assert_eq!(cursor_pixel(gray(255), gray(0)), CursorPixel::Invert);
    }

    #[test]
    fn only_the_standard_size_follows_the_scaling_of_a_display() {
        assert_eq!(scale_factor(32, 32, 32), 1.0);
        assert_eq!(scale_factor(32, 32, 48), 1.5);
        assert_eq!(scale_factor(64, 64, 32), 0.5);
        // Enlarged in the accessibility settings, or an application's own.
        assert_eq!(scale_factor(48, 32, 64), 1.0);
        assert_eq!(scale_factor(32, 0, 32), 1.0);
        assert_eq!(scale_factor(32, 32, 0), 1.0);
    }

    #[test]
    fn a_handle_that_is_no_cursor_is_an_error() {
        assert!(shape(HCURSOR::default()).is_err());
    }

    // A build machine can have no pointer, which is the hidden case.
    #[test]
    fn the_pointer_of_this_session_can_be_read() {
        if let Some(cursor) = current() {
            assert_eq!(
                cursor.shape.pixels.len(),
                (cursor.shape.width * cursor.shape.height) as usize
            );
            assert!(cursor.shape.pixel_size > 0.0);
        }
    }
}
