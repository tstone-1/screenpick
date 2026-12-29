//! Reads the mouse pointer on macOS. Positions and sizes are display points, as
//! everywhere in xcap on this system.

use objc2_app_kit::NSCursor;
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGEvent, CGImage, CGImageAlphaInfo,
};

use crate::cursor::{CursorPixel, CursorShape, CursorSnapshot};

/// Pictures are asked for at this many pixels per point: that of a Retina
/// display. On other displays the pointer is scaled down from it.
const PIXELS_PER_POINT: f64 = 2.0;

/// AppKit objects belong to the main thread, and a capture runs on another one.
/// The main thread is free at that time: captures leave it so that windows can be
/// hidden, see `run_capture_off_ui_thread`.
pub(crate) fn current() -> Option<CursorSnapshot> {
    dispatch2::run_on_main(|_| {
        // Global points with the origin at the top left of the primary display.
        let event = CGEvent::new(None)?;
        let position = CGEvent::location(Some(&event));
        let shape = shape(&*system_cursor()?);
        if shape.is_none() {
            log::warn!("could not draw the mouse pointer");
        }
        Some(CursorSnapshot {
            shape: shape?,
            position: (position.x, position.y),
        })
    })
}

// The pointer of whichever program owns it at the moment. The replacement Apple
// names is a capture API of its own; the captures here do not use it.
#[allow(deprecated)]
fn system_cursor() -> Option<objc2::rc::Retained<NSCursor>> {
    NSCursor::currentSystemCursor()
}

fn shape(cursor: &NSCursor) -> Option<CursorShape> {
    let image = cursor.image();
    let size = image.size();
    let pixels = |points: f64| (points * PIXELS_PER_POINT).round() as usize;
    let (width, height) = (pixels(size.width), pixels(size.height));
    if !(1..=2048).contains(&width) || !(1..=2048).contains(&height) {
        return None;
    }
    let rect = CGRect {
        origin: CGPoint { x: 0.0, y: 0.0 },
        size: CGSize {
            width: width as f64,
            height: height as f64,
        },
    };
    // The proposed size selects the picture with enough pixels.
    let mut proposed = rect;
    // SAFETY: `proposed` is a live rectangle; no hints are passed.
    let picture = unsafe { image.CGImageForProposedRect_context_hints(&mut proposed, None, None) }?;
    let rgba = draw(&picture, rect, width, height)?;
    let hot_spot = cursor.hotSpot();
    Some(CursorShape {
        width: width as u32,
        height: height as u32,
        pixels: rgba
            .as_chunks::<4>()
            .0
            .iter()
            .map(|pixel| CursorPixel::Blend(*pixel))
            .collect(),
        hot_spot: (hot_spot.x * PIXELS_PER_POINT, hot_spot.y * PIXELS_PER_POINT),
        pixel_size: 1.0 / PIXELS_PER_POINT,
    })
}

/// The picture as rows of red, green, blue, alpha, multiplied by the alpha.
fn draw(picture: &CGImage, rect: CGRect, width: usize, height: usize) -> Option<Vec<u8>> {
    let mut rgba = vec![0_u8; width * height * 4];
    let space = CGColorSpace::new_device_rgb()?;
    // SAFETY: the buffer has `height` rows of `width * 4` bytes and outlives the
    // context, which is released before it is read.
    let context = unsafe {
        CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            width,
            height,
            8,
            width * 4,
            Some(&space),
            CGImageAlphaInfo::PremultipliedLast.0,
        )
    }?;
    CGContext::draw_image(Some(&context), rect, Some(picture));
    drop(context);
    Some(rgba)
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::AnyThread;
    use objc2_app_kit::NSImage;
    use objc2_core_graphics::CGBitmapContextCreateImage;

    const RED: [u8; 4] = [255, 0, 0, 255];

    // A cursor of its own: the system's need a connection to the window server,
    // which a test process does not have.
    #[test]
    fn a_cursor_comes_out_upright_with_its_hot_spot_in_pixels() {
        // 8 x 12 pixels for 4 x 6 points; the top row is red, the left column
        // below it a half transparent blue.
        let (width, height) = (8, 12);
        let mut rgba = vec![0_u8; width * height * 4];
        for (i, pixel) in rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            if i < width {
                *pixel = RED;
            } else if i % width == 0 {
                *pixel = [0, 0, 128, 128];
            }
        }
        // SAFETY: as in `draw`.
        let context = unsafe {
            CGBitmapContextCreate(
                rgba.as_mut_ptr().cast(),
                width,
                height,
                8,
                width * 4,
                CGColorSpace::new_device_rgb().as_deref(),
                CGImageAlphaInfo::PremultipliedLast.0,
            )
        }
        .expect("context");
        let picture = CGBitmapContextCreateImage(Some(&context)).expect("picture");
        let size = CGSize {
            width: 4.0,
            height: 6.0,
        };
        let image = NSImage::initWithCGImage_size(NSImage::alloc(), &picture, size);
        let hot_spot = CGPoint { x: 1.0, y: 2.5 };
        let cursor = NSCursor::initWithImage_hotSpot(NSCursor::alloc(), &image, hot_spot);

        let shape = shape(&cursor).expect("shape");
        assert_eq!((shape.width, shape.height), (8, 12));
        assert_eq!(shape.hot_spot, (2.0, 5.0));
        assert_eq!(shape.pixel_size, 0.5);
        for (i, pixel) in shape.pixels.iter().enumerate() {
            let expected = match (i % width, i / width) {
                (_, 0) => RED,
                (0, _) => [0, 0, 128, 128],
                _ => [0; 4],
            };
            let CursorPixel::Blend(found) = *pixel else {
                panic!("a cursor of this system does not invert");
            };
            for (found, expected) in found.into_iter().zip(expected) {
                assert!(found.abs_diff(expected) <= 2, "{i}: {pixel:?}");
            }
        }
    }
}
