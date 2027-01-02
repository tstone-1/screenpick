//! Only explicit PNG exports. Keep recompression out of capture, autosave and clipboard paths.
use crate::export_validation::{validate_png_export, verify_export_destination};
use std::{
    fs,
    io::Cursor,
    path::{Path, PathBuf},
};
use xcap::image::{ImageFormat, ImageReader, RgbaImage};

pub(crate) enum Destination {
    Replace,
    New,
}

// The payload limit alone does not bound the decoded pixels. Skip optimization
// for oversized images instead of turning a previously valid save into an error.
fn optimize(bytes: Vec<u8>) -> Vec<u8> {
    let reader = ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Png);
    let Ok((width, height)) = reader.into_dimensions() else {
        return bytes;
    };
    if crate::image_decode::ensure_pixels_fit(width, height).is_err() {
        return bytes;
    }
    let options = oxipng::Options {
        max_decompressed_size: Some(crate::image_decode::MAX_IMPORT_BYTES),
        ..oxipng::Options::from_preset(0)
    };
    match oxipng::optimize_from_memory(&bytes, &options) {
        Ok(smaller) if smaller.len() < bytes.len() => smaller,
        _ => bytes,
    }
}

// CLI --output has its own path policy. Release the capture before decoding again.
pub(crate) fn save_capture(path: &Path, image: RgbaImage) -> Result<(), String> {
    let mut encoded = Cursor::new(Vec::new());
    image
        .write_to(&mut encoded, ImageFormat::Png)
        .map_err(|err| err.to_string())?;
    drop(image);
    crate::atomic_write::write_atomic(path, &optimize(encoded.into_inner()))
}

// Return false only for a batch name collision. The frontend retries with a suffix.
pub(crate) fn save(
    dest_path: &str,
    roots: &[PathBuf],
    bytes: Vec<u8>,
    destination: Destination,
) -> Result<bool, String> {
    validate_png_export(dest_path, &bytes)?;
    verify_export_destination(dest_path, roots)?;
    let path = Path::new(dest_path);
    // Avoid recompressing on every retry. Only create_new decides whether we can write.
    if matches!(destination, Destination::New) && path.is_file() {
        return Ok(false);
    }
    let bytes = optimize(bytes);
    // Recheck the parent and symlink policy immediately before opening the file.
    verify_export_destination(dest_path, roots)?;
    if matches!(destination, Destination::Replace) {
        return crate::atomic_write::write_atomic(path, &bytes)
            .map(|()| true)
            .map_err(|err| {
                log::error!("failed to write export to {dest_path}: {err}");
                "Failed to write export file.".to_string()
            });
    }
    write_new(dest_path, &bytes)
}

// A different writer can claim the name while compression is in progress.
fn write_new(dest_path: &str, bytes: &[u8]) -> Result<bool, String> {
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest_path)
    {
        Ok(mut file) => {
            use std::io::Write;
            if let Err(err) = file.write_all(bytes) {
                log::error!("failed to write export to {dest_path}: {err}");
                // This call created the file, so a partial write is only ours
                // to clean up. Close the handle first: Windows refuses to
                // remove a file that is still open.
                drop(file);
                if let Err(remove_err) = fs::remove_file(dest_path) {
                    log::warn!("could not remove partial export {dest_path}: {remove_err}");
                }
                return Err("Failed to write export file.".to_string());
            }
            Ok(true)
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(err) => {
            log::error!("failed to create export file {dest_path}: {err}");
            Err("Failed to write export file.".to_string())
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use xcap::image::{
        self,
        codecs::png::{CompressionType, FilterType, PngEncoder},
        ImageDecoder, ImageEncoder, Rgba,
    };

    const EXIF: &[u8] = b"II*\0\x08\0\0\0\0\0\0\0\0\0";

    fn sample() -> RgbaImage {
        RgbaImage::from_fn(256, 128, |x, y| {
            let alpha = [0, 127, 255][(x / 90) as usize];
            Rgba([17, (y % 4) as u8 * 50, 222, alpha])
        })
    }

    fn png() -> Vec<u8> {
        let mut bytes = vec![];
        let mut encoder = PngEncoder::new_with_quality(
            &mut bytes,
            CompressionType::Uncompressed,
            FilterType::NoFilter,
        );
        encoder.set_exif_metadata(EXIF.to_vec()).unwrap();
        encoder
            .write_image(&sample(), 256, 128, image::ExtendedColorType::Rgba8)
            .unwrap();
        bytes
    }

    #[test]
    fn both_export_modes_shrink_and_keep_rgba_and_exif() {
        let dir = tempfile::tempdir().unwrap();
        let roots = [dir.path().to_owned()];
        let path = dir.path().join("export.png");
        let bytes = png();
        for mode in [Destination::New, Destination::Replace] {
            if matches!(mode, Destination::Replace) {
                fs::write(&path, b"old").unwrap();
            }
            assert!(save(path.to_str().unwrap(), &roots, bytes.clone(), mode).unwrap());
            let saved = fs::read(&path).unwrap();
            assert!(saved.len() < bytes.len());
            assert_eq!(
                image::load_from_memory(&saved).unwrap().into_rgba8(),
                sample()
            );
            let mut decoder = image::codecs::png::PngDecoder::new(Cursor::new(saved)).unwrap();
            assert_eq!(decoder.exif_metadata().unwrap().unwrap(), EXIF);
        }
    }

    #[test]
    fn batch_collisions_and_invalid_requests_leave_the_file_alone() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let roots = [dir.path().to_owned()];
        let path = dir.path().join("taken.png");
        let dest = path.to_str().unwrap();
        fs::write(dest, b"original").unwrap();
        assert!(!save(dest, &roots, png(), Destination::New).unwrap());
        // Also exercise a collision after the fast path has been passed.
        assert!(!write_new(dest, &png()).unwrap());
        assert!(save(dest, &roots, vec![1, 2], Destination::Replace).is_err());
        assert!(save(
            dest,
            &[other.path().to_owned()],
            png(),
            Destination::Replace
        )
        .is_err());
        assert_eq!(fs::read(dest).unwrap(), b"original");
    }

    #[test]
    fn command_line_output_is_smaller_than_the_capture_encoder_output() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shot.png");
        let mut raw = Cursor::new(Vec::new());
        sample().write_to(&mut raw, ImageFormat::Png).unwrap();
        save_capture(&path, sample()).unwrap();
        let saved = fs::read(path).unwrap();
        assert!(saved.len() < raw.into_inner().len());
        assert_eq!(
            image::load_from_memory(&saved).unwrap().into_rgba8(),
            sample()
        );
    }

    #[test]
    fn optimizer_failure_keeps_the_input() {
        let mut bytes = png();
        // Keep the header readable but truncate the image data.
        bytes.truncate(bytes.len() / 2);
        assert!(
            ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Png)
                .into_dimensions()
                .is_ok()
        );
        assert!(oxipng::optimize_from_memory(&bytes, &oxipng::Options::from_preset(0)).is_err());
        assert_eq!(optimize(bytes.clone()), bytes);
    }
}
