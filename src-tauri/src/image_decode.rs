//! Decoding of images the user brings in (a dropped file, the clipboard).
//!
//! Pure, so it is tested on Windows too; the commands are in `image_import.rs`.
//! The bytes are not ours: the format is read from the content, never from the
//! file name, and the size is checked before any pixel is decoded.

use std::io::Cursor;

use xcap::image::{metadata::Orientation, DynamicImage, ImageDecoder, ImageFormat, ImageReader};

/// Ceiling for the file and for its decoded RGBA pixels (about 67 megapixels).
/// The clipboard, export and document limits are the same size, so an image
/// that can be opened can also be copied, saved and exported.
pub(crate) const MAX_IMPORT_BYTES: usize = 256 * 1024 * 1024;

const UNSUPPORTED: &str =
    "it is not an image ScreenPick can open (PNG, JPEG, GIF, WebP, BMP or TIFF)";
const DAMAGED: &str = "the image is damaged or incomplete";

/// Decode `bytes` to upright RGBA. An animated file gives its first frame.
/// The error completes the sentence "<name> was not opened: ...".
pub(crate) fn decode_image(bytes: &[u8]) -> Result<DynamicImage, String> {
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err("the file is larger than 256 MB".to_string());
    }
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| DAMAGED.to_string())?;
    // The `image` build also knows formats nobody drops on a screenshot tool.
    // This list is what the README names.
    if !matches!(
        reader.format(),
        Some(
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::Gif
                | ImageFormat::WebP
                | ImageFormat::Bmp
                | ImageFormat::Tiff
        )
    ) {
        return Err(UNSUPPORTED.to_string());
    }
    let mut decoder = reader.into_decoder().map_err(|_| DAMAGED.to_string())?;
    let (width, height) = decoder.dimensions();
    ensure_pixels_fit(width, height)?;
    // 16 and 32 bits per channel take more than the RGBA copy made below.
    if decoder.total_bytes() > MAX_IMPORT_BYTES as u64 {
        return Err(too_many_pixels(width, height));
    }
    // A phone photo is stored sideways with a note saying so.
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| DAMAGED.to_string())?;
    image.apply_orientation(orientation);
    Ok(DynamicImage::ImageRgba8(image.into_rgba8()))
}

pub(crate) fn ensure_pixels_fit(width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err(DAMAGED.to_string());
    }
    let rgba_bytes = (u64::from(width) * u64::from(height)).saturating_mul(4);
    if rgba_bytes > MAX_IMPORT_BYTES as u64 {
        return Err(too_many_pixels(width, height));
    }
    Ok(())
}

fn too_many_pixels(width: u32, height: u32) -> String {
    format!("{width} x {height} pixels is too large (the limit is about 67 megapixels)")
}

#[cfg(test)]
mod tests {
    use super::{decode_image, ensure_pixels_fit, DAMAGED, MAX_IMPORT_BYTES, UNSUPPORTED};
    use std::io::Cursor;
    use xcap::image::{DynamicImage, ImageFormat, Rgb, RgbImage};

    // 48 x 32, left half red, right half blue, so a rotation is visible.
    fn sample() -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(48, 32, |x, _| {
            Rgb(if x < 24 { [250, 0, 0] } else { [0, 0, 250] })
        }))
    }

    fn encoded(format: ImageFormat) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        sample().write_to(&mut bytes, format).unwrap();
        bytes.into_inner()
    }

    #[test]
    fn every_format_the_message_names_opens() {
        for format in [
            ImageFormat::Png,
            ImageFormat::Jpeg,
            ImageFormat::Gif,
            ImageFormat::WebP,
            ImageFormat::Bmp,
            ImageFormat::Tiff,
        ] {
            let image =
                decode_image(&encoded(format)).unwrap_or_else(|err| panic!("{format:?}: {err}"));
            assert_eq!((image.width(), image.height()), (48, 32), "{format:?}");
            let left = image.to_rgba8().get_pixel(4, 4).0;
            assert!(left[0] > 200 && left[2] < 60, "{format:?}: {left:?}");
        }
    }

    #[test]
    fn other_content_is_refused_with_the_list_of_what_opens() {
        for bytes in [
            b"just some text".to_vec(),
            b"%PDF-1.7 not an image".to_vec(),
            Vec::new(),
            // The library decodes it, but it is not on the list.
            encoded(ImageFormat::Qoi),
        ] {
            assert_eq!(decode_image(&bytes).unwrap_err(), UNSUPPORTED);
        }
    }

    #[test]
    fn a_truncated_file_is_reported_as_damaged() {
        for format in [
            ImageFormat::Png,
            ImageFormat::Gif,
            ImageFormat::WebP,
            ImageFormat::Bmp,
        ] {
            let bytes = encoded(format);
            let half = &bytes[..bytes.len() / 2];
            assert_eq!(decode_image(half).unwrap_err(), DAMAGED, "{format:?}");
        }
    }

    #[test]
    fn a_file_over_the_byte_limit_is_refused() {
        let mut bytes = vec![0_u8; MAX_IMPORT_BYTES + 1];
        bytes[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        assert!(decode_image(&bytes).unwrap_err().contains("256 MB"));
    }

    #[test]
    fn a_small_file_that_claims_huge_dimensions_is_refused_by_its_header() {
        // The pixels of a 1 x 1 PNG behind a header (with a matching checksum)
        // that claims 8193 x 8192. Decoding it would report damage, so the
        // size message proves the check comes first.
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&[
            0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 32, 1, 0, 0, 32, 0, 8, 2, 0, 0, 0, 18, 10, 54, 48,
            0, 0, 0, 12, 73, 68, 65, 84, 120, 156, 99, 96, 96, 96, 0, 0, 0, 4, 0, 1, 246, 23, 56,
            85, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ]);
        let error = decode_image(&png).unwrap_err();
        assert!(error.starts_with("8193 x 8192 pixels"), "{error}");
    }

    #[test]
    fn the_pixel_limit_is_exact_and_cannot_overflow() {
        assert!(ensure_pixels_fit(8192, 8192).is_ok());
        assert!(ensure_pixels_fit(8193, 8192).is_err());
        assert!(ensure_pixels_fit(u32::MAX, u32::MAX).is_err());
        assert!(ensure_pixels_fit(0, 10).is_err());
    }

    #[test]
    fn a_photo_stored_sideways_opens_upright() {
        let jpeg = encoded(ImageFormat::Jpeg);
        // An Exif block with orientation 6 (turn 90 degrees clockwise), placed
        // right after the two-byte start-of-image marker.
        let mut exif = b"Exif\0\0MM\0\x2a\0\0\0\x08".to_vec();
        exif.extend_from_slice(&[0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
        let length = u16::try_from(exif.len() + 2).unwrap().to_be_bytes();
        let photo = [&jpeg[..2], &[0xff, 0xe1], &length, &exif, &jpeg[2..]].concat();

        let image = decode_image(&photo).unwrap();
        assert_eq!((image.width(), image.height()), (32, 48));
        // The red left half is on top after the turn.
        let top = image.to_rgba8().get_pixel(4, 4).0;
        assert!(top[0] > 200 && top[2] < 60, "{top:?}");
    }
}
