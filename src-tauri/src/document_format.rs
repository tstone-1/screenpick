//! The `.screenpick` file: one document, saved to open and edit it again.
//!
//! A zip archive with three entries, all of them stored without compression:
//!
//! - `document.json`: `{"format":"screenpick-document","version":1,"title":"..."}`
//! - `annotations.json`: the annotation layer as the editor wrote it, an array
//! - `image.png`: the image below the annotations, before any blur or pixelate
//!
//! Pure, so it is tested on Windows too; the commands are in `document_files.rs`.
//! A file can come from anybody. Nothing in it is used as a path, every length is
//! checked before memory is reserved for it, and one doubtful entry refuses the
//! whole file: opening a document without one of its redactions would be worse
//! than not opening it.

use std::io::{Cursor, Read, Write};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use xcap::image::{DynamicImage, ImageFormat, ImageReader};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use crate::document_store::{annotations_within_limit, clamp_title};
use crate::image_decode::{decode_image, ensure_pixels_fit, MAX_IMPORT_BYTES};

const FORMAT: &str = "screenpick-document";
const VERSION: u64 = 1;

const HEADER: &str = "document.json";
const ANNOTATIONS: &str = "annotations.json";
const IMAGE: &str = "image.png";

const MAX_HEADER_BYTES: u64 = 64 * 1024;
const MAX_ANNOTATIONS_BYTES: u64 = 8 * 1024 * 1024;

/// Read before the version is known, so with room for a newer format. An entry in
/// it takes 46 bytes or more, which limits their number too.
const MAX_DIRECTORY_BYTES: u32 = 64 * 1024;

const NOT_OURS: &str = "it is not a ScreenPick document";
const DAMAGED: &str = "the document is damaged or incomplete";
const NEWER: &str = "it was saved by a newer version of ScreenPick; update ScreenPick to open it";

#[derive(Serialize, Deserialize)]
struct Header {
    format: String,
    version: u64,
    title: String,
}

#[derive(Debug)]
pub(crate) struct Document {
    pub(crate) title: String,
    /// Checked here for size and for what the images in it decode to. What the
    /// annotations mean is checked by the page.
    pub(crate) annotations: String,
    pub(crate) image: DynamicImage,
}

/// The bytes of the file. `image` is the PNG as it is on disk.
pub(crate) fn pack(title: &str, annotations: &str, image: &[u8]) -> Result<Vec<u8>, String> {
    let header = serde_json::to_vec(&Header {
        format: FORMAT.to_string(),
        version: VERSION,
        title: clamp_title(title.to_string()),
    })
    .map_err(|err| err.to_string())?;
    // The time stays at the fixed default of the format: when somebody saved is
    // not asked for, so it is not given away.
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .last_modified_time(zip::DateTime::default());
    let mut file = ZipWriter::new(Cursor::new(Vec::with_capacity(
        image.len() + annotations.len() + 1024,
    )));
    for (name, content) in [
        (HEADER, header.as_slice()),
        (ANNOTATIONS, annotations.as_bytes()),
        (IMAGE, image),
    ] {
        file.start_file(name, options)
            .map_err(|err| err.to_string())?;
        file.write_all(content).map_err(|err| err.to_string())?;
    }
    let bytes = file.finish().map_err(|err| err.to_string())?.into_inner();
    // What cannot be opened again must not be saved: the user would find out when
    // the capture is long gone.
    unpack(&bytes).map(|_| bytes)
}

/// Read a file somebody opened. The error completes the sentence
/// "<name> was not opened: ...".
pub(crate) fn unpack(bytes: &[u8]) -> Result<Document, String> {
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err("the file is larger than 256 MB".to_string());
    }
    if !bytes.starts_with(b"PK\x03\x04") {
        return Err(NOT_OURS.to_string());
    }
    let entries = directory_entries(bytes).ok_or(DAMAGED)?;
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| DAMAGED)?;

    // The version comes first: what else must be in the file depends on it.
    if archive.index_for_name(HEADER).is_none() {
        return Err(NOT_OURS.to_string());
    }
    let header = read_entry(&mut archive, HEADER, MAX_HEADER_BYTES)?;
    let header: serde_json::Value = serde_json::from_slice(&header).map_err(|_| DAMAGED)?;
    if header.get("format").and_then(|format| format.as_str()) != Some(FORMAT) {
        return Err(NOT_OURS.to_string());
    }
    match header.get("version").and_then(|version| version.as_u64()) {
        Some(VERSION) => {}
        Some(version) if version > VERSION => return Err(NEWER.to_string()),
        _ => return Err(DAMAGED.to_string()),
    }
    let header: Header = serde_json::from_value(header).map_err(|_| DAMAGED)?;

    // Two entries of one name count once in the archive.
    if entries != 3 || archive.len() != 3 {
        return Err(DAMAGED.to_string());
    }
    let annotations = read_entry(&mut archive, ANNOTATIONS, MAX_ANNOTATIONS_BYTES)?;
    let annotations = String::from_utf8(annotations).map_err(|_| DAMAGED)?;
    check_annotations(&annotations)?;
    let image = read_entry(&mut archive, IMAGE, MAX_IMPORT_BYTES as u64)?;
    let image = decode_png(&image)?;
    Ok(Document {
        title: clamp_title(header.title),
        annotations,
        image,
    })
}

/// The number of entries, from the record at the very end of the file. The zip
/// library reserves memory by this number and by the size next to it, and an offset
/// or a number of all ones sends it to a second record with 64-bit numbers. So the
/// directory has to be small and to end where this record starts, as it does in
/// every file we write.
fn directory_entries(bytes: &[u8]) -> Option<u16> {
    let end = bytes.last_chunk::<22>()?;
    let long = |at: usize| u32::from_le_bytes([end[at], end[at + 1], end[at + 2], end[at + 3]]);
    let (size, offset) = (long(12), long(16));
    let entries = u16::from_le_bytes([end[10], end[11]]);
    (end.starts_with(b"PK\x05\x06")
        && size <= MAX_DIRECTORY_BYTES
        && u64::from(offset) + u64::from(size) == (bytes.len() - end.len()) as u64
        && entries != u16::MAX)
        .then_some(entries)
}

fn read_entry(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    name: &str,
    limit: u64,
) -> Result<Vec<u8>, String> {
    let entry = archive.by_name(name).map_err(|_| DAMAGED)?;
    // Only stored entries, so no entry can unpack to more than the file is. Our zip
    // library is built without any decompression, but another crate could turn it on.
    if entry.compression() != CompressionMethod::Stored || entry.encrypted() || !entry.is_file() {
        return Err(DAMAGED.to_string());
    }
    if entry.size() > limit {
        return Err(format!("{name} in it is too large"));
    }
    let mut content = Vec::new();
    // The end of the entry is where its checksum is compared.
    entry
        .take(limit + 1)
        .read_to_end(&mut content)
        .map_err(|_| DAMAGED)?;
    Ok(content)
}

fn decode_png(bytes: &[u8]) -> Result<DynamicImage, String> {
    if !is_png(bytes) {
        return Err(DAMAGED.to_string());
    }
    decode_image(bytes)
}

fn is_png(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x89PNG\r\n\x1a\n")
}

/// Pasted sections are images inside the annotations. The page hands them to the
/// webview as they are, so they get the limits of any opened image here, and all
/// of them together may not be larger than one image.
fn check_annotations(annotations: &str) -> Result<(), String> {
    if !annotations_within_limit(annotations) {
        return Err(format!("{ANNOTATIONS} in it is too large"));
    }
    let layer: Vec<serde_json::Value> =
        serde_json::from_str(annotations).map_err(|_| DAMAGED.to_string())?;
    let mut pixels: u64 = 0;
    for entry in &layer {
        let Some(url) = entry.get("dataUrl").filter(|url| !url.is_null()) else {
            continue;
        };
        let section = url
            .as_str()
            .and_then(|url| url.strip_prefix("data:image/png;base64,"))
            .and_then(|data| STANDARD.decode(data).ok())
            .filter(|bytes| is_png(bytes))
            .ok_or(DAMAGED)?;
        let (width, height) =
            ImageReader::with_format(Cursor::new(section.as_slice()), ImageFormat::Png)
                .into_dimensions()
                .map_err(|_| DAMAGED)?;
        ensure_pixels_fit(width, height)?;
        pixels += u64::from(width) * u64::from(height);
        if pixels * 4 > MAX_IMPORT_BYTES as u64 {
            return Err("the pasted sections in it are too large".to_string());
        }
        decode_image(&section)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        pack, unpack, ANNOTATIONS, DAMAGED, HEADER, IMAGE, MAX_ANNOTATIONS_BYTES, NEWER, NOT_OURS,
    };
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::{Cursor, Write};
    use xcap::image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

    const NEWER_HEAD: &str = r#"{"format":"screenpick-document","version":2,"pages":[]}"#;
    const HEAD: &str = r#"{"format":"screenpick-document","version":1,"title":"t"}"#;

    fn png(width: u32, height: u32) -> Vec<u8> {
        // Every pixel its own color, some of them transparent with a color below.
        let image = RgbaImage::from_fn(width, height, |x, y| {
            Rgba([
                x as u8,
                y as u8,
                (x * y) as u8,
                if x % 5 == 0 { 0 } else { 255 },
            ])
        });
        let mut bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image)
            .write_to(&mut bytes, ImageFormat::Png)
            .unwrap();
        bytes.into_inner()
    }

    // The pixels of a 1 x 1 PNG behind a header that claims 8193 x 8192.
    fn huge_png() -> Vec<u8> {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        png.extend_from_slice(&[
            0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 32, 1, 0, 0, 32, 0, 8, 2, 0, 0, 0, 18, 10, 54, 48,
            0, 0, 0, 12, 73, 68, 65, 84, 120, 156, 99, 96, 96, 96, 0, 0, 0, 4, 0, 1, 246, 23, 56,
            85, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
        ]);
        png
    }

    fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut file = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, content) in entries {
            file.start_file(*name, options).unwrap();
            file.write_all(content).unwrap();
        }
        file.finish().unwrap().into_inner()
    }

    fn with(header: &str, annotations: &str, image: &[u8]) -> Vec<u8> {
        zip_of(&[
            (HEADER, header.as_bytes()),
            (ANNOTATIONS, annotations.as_bytes()),
            (IMAGE, image),
        ])
    }

    fn section(bytes: &[u8]) -> String {
        format!(
            r#"{{"kind":"image","id":1,"dataUrl":"data:image/png;base64,{}"}}"#,
            STANDARD.encode(bytes)
        )
    }

    fn refusal(bytes: &[u8]) -> String {
        unpack(bytes).unwrap_err()
    }

    #[test]
    fn what_was_saved_comes_back_the_same() {
        // Numbers and text exactly as written, not read and written again.
        let layer = r#"[{"x":0.1000000000000000055,"text":"\u00e4 \"q\" / <b>"}]"#;
        let image = png(48, 32);
        let bytes = pack("Größe / Ä.png", layer, &image).unwrap();
        let document = unpack(&bytes).unwrap();
        assert_eq!(document.title, "Größe / Ä.png");
        assert_eq!(document.annotations, layer);
        let before = xcap::image::load_from_memory(&image).unwrap().into_rgba8();
        assert_eq!(document.image.into_rgba8(), before);
        // The image is in the file as it was, for anybody who unpacks it.
        assert!(bytes.windows(image.len()).any(|part| part == image));
    }

    #[test]
    fn nothing_is_saved_that_would_not_open_again() {
        let image = png(8, 8);
        assert_eq!(pack("t", "not json", &image).unwrap_err(), DAMAGED);
        assert!(pack("t", "[]", &image[..40])
            .unwrap_err()
            .contains("damaged"));
        assert!(pack("t", "[]", &huge_png())
            .unwrap_err()
            .starts_with("8193 x 8192"));
        assert!(pack("t", "[]", &image).is_ok());
    }

    #[test]
    fn a_file_of_a_newer_version_says_so_whatever_else_is_in_it() {
        assert_eq!(
            refusal(&zip_of(&[
                (HEADER, NEWER_HEAD.as_bytes()),
                ("pages/1.bin", b"x")
            ])),
            NEWER
        );
        for (version, reason) in [("0", DAMAGED), ("-1", DAMAGED), ("\"1\"", DAMAGED)] {
            let header = HEAD.replace(":1,", &format!(":{version},"));
            assert_eq!(refusal(&with(&header, "[]", &png(2, 2))), reason);
        }
    }

    #[test]
    fn something_else_is_not_called_a_damaged_document() {
        assert_eq!(refusal(b""), NOT_OURS);
        assert_eq!(refusal(&png(2, 2)), NOT_OURS);
        assert_eq!(refusal(&zip_of(&[("word/document.xml", b"x")])), NOT_OURS);
        let other = HEAD.replace("screenpick-document", "other");
        assert_eq!(refusal(&with(&other, "[]", &png(2, 2))), NOT_OURS);
    }

    #[test]
    fn a_truncated_file_is_refused_at_every_length() {
        let bytes = pack("t", "[]", &png(6, 6)).unwrap();
        for length in 0..bytes.len() {
            assert!(unpack(&bytes[..length]).is_err(), "{length}");
        }
        assert!(unpack(&bytes).is_ok());
    }

    #[test]
    fn a_changed_byte_never_panics_and_never_changes_the_content_unseen() {
        let bytes = pack("title", "[{\"id\":1}]", &png(6, 6)).unwrap();
        let good = unpack(&bytes).unwrap();
        let mut refused = 0;
        for at in 0..bytes.len() {
            for flip in [0x01, 0x80, 0xff] {
                let mut broken = bytes.clone();
                broken[at] ^= flip;
                match unpack(&broken) {
                    Err(_) => refused += 1,
                    Ok(document) => {
                        assert_eq!(document.title, good.title, "{at}");
                        assert_eq!(document.annotations, good.annotations, "{at}");
                        assert_eq!(document.image, good.image, "{at}");
                    }
                }
            }
        }
        assert!(refused > bytes.len());
    }

    // 16 MB of zeros as deflate data. The library of this app writes none, but the
    // inside of a PNG is the same thing between two bytes and a checksum.
    fn deflated_zeros() -> Vec<u8> {
        let mut png = Cursor::new(Vec::new());
        DynamicImage::new_luma8(4_000, 4_000)
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        let png = png.into_inner();
        let mut data = Vec::new();
        let mut at = 8;
        while at < png.len() {
            let length = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
            if &png[at + 4..at + 8] == b"IDAT" {
                data.extend_from_slice(&png[at + 8..at + 8 + length]);
            }
            at += length + 12;
        }
        data[2..data.len() - 4].to_vec()
    }

    #[test]
    fn a_decompression_bomb_is_refused_before_anything_is_unpacked() {
        let zeros = deflated_zeros();
        assert!(zeros.len() < 200_000, "{}", zeros.len());
        let head = HEAD.as_bytes();
        for (index, entries) in [
            [
                (HEADER, zeros.as_slice()),
                (ANNOTATIONS, b"[]"),
                (IMAGE, b""),
            ],
            [(HEADER, head), (ANNOTATIONS, &zeros), (IMAGE, b"")],
            [(HEADER, head), (ANNOTATIONS, b"[]"), (IMAGE, &zeros)],
        ]
        .into_iter()
        .enumerate()
        {
            let mut bytes = zip_of(&entries);
            // Say "deflate" and a small size in both headers of that entry.
            for (signature, method, size) in [(b"PK\x03\x04", 8, 22), (b"PK\x01\x02", 10, 24)] {
                let at = bytes
                    .windows(4)
                    .enumerate()
                    .filter(|(_, part)| part == signature)
                    .nth(index)
                    .unwrap()
                    .0;
                bytes[at + method] = 8;
                bytes[at + size..at + size + 4].copy_from_slice(&1_000_u32.to_le_bytes());
            }
            assert_eq!(refusal(&bytes), DAMAGED, "{index}");
        }
    }

    #[test]
    fn sizes_a_file_claims_are_checked_before_reading() {
        // The central directory claims 4 GB for the annotations.
        let mut bytes = with(HEAD, "[]", &png(2, 2));
        let at = bytes
            .windows(4)
            .enumerate()
            .filter(|(_, part)| part == b"PK\x01\x02")
            .nth(1)
            .unwrap()
            .0;
        bytes[at + 24..at + 28].copy_from_slice(&0xffff_fff0_u32.to_le_bytes());
        assert!(refusal(&bytes).contains("too large"));

        let layer = format!("[\"{}\"]", " ".repeat(MAX_ANNOTATIONS_BYTES as usize));
        assert!(refusal(&with(HEAD, &layer, &png(2, 2))).contains("too large"));
        let header = format!("{}{HEAD}", " ".repeat(70_000));
        assert!(refusal(&with(&header, "[]", &png(2, 2))).contains("too large"));
    }

    #[test]
    fn a_directory_that_claims_too_much_is_refused_by_the_end_record() {
        let good = with(HEAD, "[]", &png(2, 2));
        let end = good.len() - 22;
        for (at, value) in [(8, 65), (10, 65), (15, 1), (16, 1), (20, 1)] {
            let mut bytes = good.clone();
            bytes[end + at] = value;
            assert_eq!(refusal(&bytes), DAMAGED, "{at}");
        }
        // A larger directory than the limit, with everything else in order.
        let names: Vec<String> = (0..1_400).map(|index| format!("{index:04}")).collect();
        let mut entries = vec![(HEADER, NEWER_HEAD.as_bytes())];
        entries.extend(names.iter().map(|name| (name.as_str(), b"".as_slice())));
        assert_eq!(refusal(&zip_of(&entries)), DAMAGED);
        assert_eq!(refusal(&zip_of(&entries[..1_000])), NEWER);
        // A comment behind it would make the library search the whole file.
        let mut bytes = good.clone();
        bytes[end + 20] = 4;
        bytes.extend_from_slice(b"note");
        assert_eq!(refusal(&bytes), DAMAGED);
    }

    // The end record of a zip can hand over to a second one with 64-bit numbers, for
    // which the limits above would not count.
    #[test]
    fn a_second_end_record_is_not_followed() {
        let good = zip_of(&[(HEADER, NEWER_HEAD.as_bytes())]);
        let end = good.len() - 22;
        let start = u32::from_le_bytes(good[end + 16..end + 20].try_into().unwrap());
        let mut bytes = good[..end].to_vec();
        bytes.extend_from_slice(b"PK\x06\x06");
        bytes.extend_from_slice(&44_u64.to_le_bytes());
        bytes.extend_from_slice(&[45, 0, 45, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        let size = end as u64 - u64::from(start);
        for number in [1, 1, size, u64::from(start)] {
            bytes.extend_from_slice(&number.to_le_bytes());
        }
        bytes.extend_from_slice(b"PK\x06\x07\0\0\0\0");
        bytes.extend_from_slice(&(end as u64).to_le_bytes());
        bytes.extend_from_slice(&1_u32.to_le_bytes());
        // Control: the library takes the file. The size covers both records, so that
        // the directory seems to end where the last record starts.
        let covering = (bytes.len() as u32 - start).to_le_bytes();
        for at in [8, 16] {
            let mut last = good[end..].to_vec();
            last[12..16].copy_from_slice(&covering);
            last[at..at + 4].fill(0xff);
            let file = [bytes.clone(), last].concat();
            assert_eq!(ZipArchive::new(Cursor::new(&file)).unwrap().len(), 1);
            assert_eq!(refusal(&file), DAMAGED, "{at}");
        }
    }

    #[test]
    fn only_the_three_known_entries_are_accepted() {
        let image = png(2, 2);
        let head = HEAD.as_bytes();
        for entries in [
            vec![(HEADER, head), (ANNOTATIONS, b"[]".as_slice())],
            vec![(HEADER, head), (IMAGE, &image)],
            vec![
                (HEADER, head),
                (ANNOTATIONS, b"[]"),
                (IMAGE, &image),
                ("../../evil.txt", b"x"),
            ],
            vec![
                (HEADER, head),
                (ANNOTATIONS, b"[]"),
                ("sub/image.png", &image),
            ],
        ] {
            assert_eq!(refusal(&zip_of(&entries)), DAMAGED);
        }
        assert_eq!(refusal(&with(HEAD, "[]", b"GIF89a")), DAMAGED);
        assert_eq!(refusal(&with(HEAD, r#"{"a":1}"#, &image)), DAMAGED);
    }

    #[test]
    fn an_image_that_claims_huge_dimensions_is_refused_by_its_header() {
        assert!(refusal(&with(HEAD, "[]", &huge_png())).starts_with("8193 x 8192 pixels"));
        // The same as a pasted section.
        let layer = format!("[{}]", section(&huge_png()));
        assert!(refusal(&with(HEAD, &layer, &png(2, 2))).starts_with("8193 x 8192 pixels"));
    }

    #[test]
    fn pasted_sections_must_be_whole_images_and_small_together() {
        let image = png(2, 2);
        let layer = |sections: &[String]| format!("[{}]", sections.join(","));
        assert!(unpack(&with(HEAD, &layer(&[section(&image)]), &image)).is_ok());
        let cover = r#"{"kind":"image","id":1,"dataUrl":null}"#.to_string();
        assert!(unpack(&with(HEAD, &layer(&[cover]), &image)).is_ok());
        for bad in [
            section(&image[..50]),
            section(b"<svg onload=alert(1)>"),
            r#"{"dataUrl":"https://example.com/a.png"}"#.to_string(),
            r#"{"dataUrl":7}"#.to_string(),
            section(&image).replace("image/png", "image/svg+xml"),
        ] {
            assert!(refusal(&with(HEAD, &layer(&[bad]), &image)).contains("damaged"));
        }
        // Each fits, both together do not. One color, so the file stays small.
        let mut large = Cursor::new(Vec::new());
        DynamicImage::new_luma8(8_000, 5_000)
            .write_to(&mut large, ImageFormat::Png)
            .unwrap();
        let large = section(large.get_ref());
        let error = refusal(&with(HEAD, &layer(&[large.clone(), large]), &image));
        assert!(error.contains("too large"), "{error}");
    }

    #[test]
    fn a_title_is_cut_to_the_length_the_list_takes() {
        // Longer than the limit of the whole entry.
        let title = "ä".repeat(40_000);
        let document = unpack(&pack(&title, "[]", &png(2, 2)).unwrap()).unwrap();
        assert!(document.title.chars().count() < 40_000);
        assert!(title.starts_with(&document.title));
    }
}
