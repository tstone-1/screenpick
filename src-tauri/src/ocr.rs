//! Reading the text in a picture: what is given to the engine of the system, and
//! how its answers become one text.
//!
//! Pure except for the engine behind `read_pieces`, so it is tested on every
//! platform. The engines are `ocr_windows.rs` and `ocr_macos.rs`, the commands
//! are in `ocr_read.rs`.

use xcap::image::{
    imageops::{self, FilterType},
    DynamicImage, GrayImage, Luma, RgbaImage,
};

/// How a picture is cut and enlarged for one engine. Measured per system, see
/// "Reading text: what the two engines need" in docs/lessons.md.
pub(crate) struct Plan {
    /// Longest side of what the engine gets.
    pub(crate) max_side: u32,
    /// Widest piece of the picture, before enlarging it.
    pub(crate) max_width: u32,
    /// One pass over the picture per factor. The first one decides; the others
    /// only add what it did not see.
    pub(crate) scales: &'static [u32],
}

/// Two neighbouring pieces share this many pixels, so a word or a line cut by
/// the border of one is whole in the other. Enough for letters 300 pixels high.
const OVERLAP: u32 = 600;

/// White around the text. Letters that touch the border are read badly.
const PADDING: u32 = 16;

/// Two parts of one row belong together up to this gap, in line heights. The
/// spaces of a code line are below it, the gutter between two columns above.
const ROW_GAP: f32 = 2.5;

/// A recognized word (or a whole line, if the engine gives no words) and where
/// it is, in pixels of the picture.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Word {
    pub(crate) text: String,
    pub(crate) left: f32,
    pub(crate) top: f32,
    pub(crate) right: f32,
    pub(crate) bottom: f32,
}

pub(crate) type Line = Vec<Word>;

impl Word {
    fn height(&self) -> f32 {
        self.bottom - self.top
    }

    fn area(&self) -> f32 {
        (self.right - self.left).max(0.0) * self.height().max(0.0)
    }

    // Two readings of the same letters. Neighbours in a line never share half
    // of the smaller one.
    fn covers_same_place(&self, other: &Word) -> bool {
        let width = self.right.min(other.right) - self.left.max(other.left);
        let height = self.bottom.min(other.bottom) - self.top.max(other.top);
        width > 0.0 && height > 0.0 && width * height > 0.5 * self.area().min(other.area())
    }

    fn in_row_with(&self, other: &Word) -> bool {
        let shared = self.bottom.min(other.bottom) - self.top.max(other.top);
        let gap = self.left.max(other.left) - self.right.min(other.right);
        shared > 0.5 * self.height().min(other.height())
            && gap <= ROW_GAP * self.height().max(other.height())
    }
}

/// One dimension of the picture, cut into pieces of at most `piece` pixels that
/// overlap. A picture that fits is one piece.
fn spans(length: u32, piece: u32) -> Vec<(u32, u32)> {
    if length <= piece {
        return vec![(0, length)];
    }
    let step = piece.saturating_sub(OVERLAP).max(piece / 2).max(1);
    let count = (length - piece).div_ceil(step) + 1;
    (0..count)
        .map(|index| {
            // The last piece ends at the border and shares more instead of
            // being a narrow rest.
            let start = (index * step).min(length - piece);
            (start, piece)
        })
        .collect()
}

/// Read `image` with `recognize`, which gets one gray picture at a time and
/// answers in the pixels of that picture.
pub(crate) fn read_text<E>(
    image: &RgbaImage,
    plan: &Plan,
    mut recognize: impl FnMut(&GrayImage) -> Result<Vec<Line>, E>,
) -> Result<String, E> {
    let gray = on_white(image);
    let (width, height) = gray.dimensions();
    let mut text: Vec<Line> = Vec::new();
    let mut cut: Vec<Vec<Line>> = Vec::new();
    for &scale in plan.scales {
        let piece = (plan.max_side / scale).saturating_sub(2 * PADDING).max(1);
        for (top, rows) in spans(height, piece) {
            for (left, columns) in spans(width, piece.min(plan.max_width)) {
                let picture = picture_for(&gray, (left, top, columns, rows), scale);
                let mut lines = recognize(&picture)?;
                for word in lines.iter_mut().flatten() {
                    to_image(word, scale, left, top);
                }
                cut.push(take_cut_words(
                    &mut lines,
                    (left, top, columns, rows),
                    (width, height),
                ));
                add_reading(&mut text, lines);
            }
        }
    }
    // Part of a word that no piece had as a whole is better than nothing.
    for part in cut {
        add_reading(&mut text, part);
    }
    Ok(assemble(join_rows(text)))
}

// What is transparent has no color a reader sees, whatever the file still says
// below it. An erased area must not be read.
fn on_white(image: &RgbaImage) -> GrayImage {
    let mut opaque = image.clone();
    for pixel in opaque.pixels_mut() {
        let alpha = u32::from(pixel[3]);
        for channel in 0..3 {
            pixel[channel] =
                ((u32::from(pixel[channel]) * alpha + 255 * (255 - alpha)) / 255) as u8;
        }
        pixel[3] = 255;
    }
    DynamicImage::ImageRgba8(opaque).into_luma8()
}

fn picture_for(gray: &GrayImage, piece: (u32, u32, u32, u32), scale: u32) -> GrayImage {
    let (left, top, width, height) = piece;
    let part = imageops::crop_imm(gray, left, top, width, height);
    // The border takes the color of the first corner: white around a dark
    // picture would itself look like something to read. Vision reads a very flat
    // strip upside down, so a strip gets more below it.
    let mut padded = GrayImage::from_pixel(
        width + 2 * PADDING,
        (height + 2 * PADDING).max(width / 4),
        Luma([gray.get_pixel(left, top)[0]]),
    );
    imageops::replace(&mut padded, &*part, PADDING.into(), PADDING.into());
    if scale == 1 {
        return padded;
    }
    imageops::resize(
        &padded,
        padded.width() * scale,
        padded.height() * scale,
        FilterType::CatmullRom,
    )
}

fn to_image(word: &mut Word, scale: u32, left: u32, top: u32) {
    let scale = scale as f32;
    let (dx, dy) = (left as f32 - PADDING as f32, top as f32 - PADDING as f32);
    word.left = word.left / scale + dx;
    word.right = word.right / scale + dx;
    word.top = word.top / scale + dy;
    word.bottom = word.bottom / scale + dy;
}

// A word next to a border where the picture goes on may be only a part of it.
// Another piece should have the whole one, and this part must not come before it.
fn take_cut_words(
    lines: &mut Vec<Line>,
    piece: (u32, u32, u32, u32),
    image: (u32, u32),
) -> Vec<Line> {
    let (left, top, width, height) = piece;
    let (right, bottom) = (left + width, top + height);
    let is_cut = |word: &mut Word| {
        let near = (word.height() / 2.0).max(4.0);
        (left > 0 && word.left - (left as f32) < near)
            || (top > 0 && word.top - (top as f32) < near)
            || (right < image.0 && right as f32 - word.right < near)
            || (bottom < image.1 && bottom as f32 - word.bottom < near)
    };
    let cut = lines
        .iter_mut()
        .map(|line| line.extract_if(.., is_cut).collect::<Line>())
        .filter(|line| !line.is_empty())
        .collect();
    lines.retain(|line| !line.is_empty());
    cut
}

// Merge one more reading into the text. A line both have keeps the words of the
// text and takes the missing ones; a new line goes behind the line it follows in
// the reading, which keeps the order of the engine across pieces and passes.
fn add_reading(text: &mut Vec<Line>, reading: Vec<Line>) {
    let mut waiting: Vec<Line> = Vec::new();
    let mut next = None;
    for line in reading {
        let known = text.iter().position(|have| {
            line.iter()
                .any(|word| have.iter().any(|other| other.covers_same_place(word)))
        });
        match (known, next) {
            (Some(at), _) => {
                let count = waiting.len();
                text.splice(at..at, waiting.drain(..));
                let at = at + count;
                add_words(text, at, line);
                next = Some(at + 1);
            }
            (None, Some(at)) => {
                text.insert(at, line);
                next = Some(at + 1);
            }
            (None, None) => waiting.push(line),
        }
    }
    text.append(&mut waiting);
}

fn add_words(text: &mut [Line], at: usize, line: Line) {
    for word in line {
        let read = text
            .iter()
            .flatten()
            .any(|other| other.covers_same_place(&word));
        if !read {
            text[at].push(word);
        }
    }
    sort_words(&mut text[at]);
}

// Along the row. Not in the order the words came in: they can be from two pieces.
fn sort_words(line: &mut Line) {
    let leftwards = 2 * line
        .iter()
        .filter(|word| runs_leftwards(&word.text))
        .count()
        > line.len();
    line.sort_by(|a, b| {
        let order = a.left.total_cmp(&b.left);
        if leftwards {
            order.reverse()
        } else {
            order
        }
    });
}

// Hebrew, Arabic and their presentation forms.
fn runs_leftwards(word: &str) -> bool {
    word.chars().any(
        |c| matches!(c, '\u{590}'..='\u{8ff}' | '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{feff}'),
    )
}

// The engine sometimes reads one row in two parts, the later part first.
fn join_rows(mut text: Vec<Line>) -> Vec<Line> {
    let mut at = 0;
    while at < text.len() {
        let next = (at + 1..text.len()).find(|&other| {
            text[at]
                .iter()
                .any(|word| text[other].iter().any(|with| word.in_row_with(with)))
        });
        match next {
            Some(other) => {
                let part = text.remove(other);
                text[at].extend(part);
                sort_words(&mut text[at]);
            }
            None => at += 1,
        }
    }
    text
}

fn assemble(text: Vec<Line>) -> String {
    let mut lines = Vec::with_capacity(text.len());
    for words in text {
        let mut line = String::new();
        for word in words {
            let word = word.text.trim();
            if word.is_empty() {
                continue;
            }
            let spaced = !line.ends_with(written_without_spaces)
                || !word.starts_with(written_without_spaces);
            if !line.is_empty() && spaced {
                line.push(' ');
            }
            // Nothing in a picture is a control character.
            line.extend(word.chars().filter(|c| !c.is_control()));
        }
        if !line.is_empty() {
            lines.push(line);
        }
    }
    lines.join("\n")
}

/// The entries of `supported` for the languages in `wanted`, in that order. The
/// user's list says "de-AT", the engine's "de-DE"; for Chinese the script decides.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn known_languages(wanted: &[String], supported: &[String]) -> Vec<String> {
    let language = |tag: &str| {
        let mut parts = tag.split('-');
        let first = parts.next().unwrap_or_default().to_ascii_lowercase();
        match parts.next() {
            Some(script) if first == "zh" => format!("zh-{script}"),
            _ => first,
        }
    };
    let mut known: Vec<String> = Vec::new();
    for tag in wanted {
        let found = supported.iter().find(|have| *have == tag).or_else(|| {
            supported
                .iter()
                .find(|have| language(have) == language(tag))
        });
        if let Some(found) = found.filter(|found| !known.contains(found)) {
            known.push(found.clone());
        }
    }
    known
}

/// The words of a line and where each starts and how long it is in UTF-16 units,
/// for an engine that answers with whole lines and is asked for places by range.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn words_of(line: &str) -> Vec<(&str, usize, usize)> {
    let mut words = Vec::new();
    let mut units = 0;
    let mut start: Option<(usize, usize)> = None;
    for (at, c) in line.char_indices() {
        let alone = written_without_spaces(c);
        if alone || c.is_whitespace() {
            if let Some((from, unit)) = start.take() {
                words.push((&line[from..at], unit, units - unit));
            }
        }
        if alone {
            words.push((&line[at..at + c.len_utf8()], units, c.len_utf16()));
        } else if !c.is_whitespace() && start.is_none() {
            start = Some((at, units));
        }
        units += c.len_utf16();
    }
    if let Some((from, unit)) = start {
        words.push((&line[from..], unit, units - unit));
    }
    words
}

// Chinese and Japanese. The Windows engine answers with one word per character.
fn written_without_spaces(c: char) -> bool {
    matches!(c, '\u{3000}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ff00}'..='\u{ffef}')
}

#[cfg(test)]
mod tests {
    use super::{
        assemble, join_rows, known_languages, picture_for, read_text, words_of, Line, Plan, Word,
        PADDING,
    };
    use std::cell::Cell;
    use xcap::image::{GrayImage, Luma, Rgba, RgbaImage};

    const PLAIN: Plan = Plan {
        max_side: 10_000,
        max_width: 10_000,
        scales: &[1],
    };

    // A picture of words for an engine that can read it: every word is a block
    // of a gray of its own, from 10 on.
    struct Page {
        image: RgbaImage,
        words: Vec<(u32, u32, u32, u32)>,
    }

    impl Page {
        fn new(width: u32, height: u32) -> Self {
            Self {
                image: RgbaImage::from_pixel(width, height, Rgba([255; 4])),
                words: Vec::new(),
            }
        }

        fn word(&mut self, left: u32, top: u32, width: u32, height: u32) {
            let gray = 10 + self.words.len() as u8;
            assert!(gray < 210);
            for y in top..top + height {
                for x in left..left + width {
                    self.image.put_pixel(x, y, Rgba([gray, gray, gray, 255]));
                }
            }
            self.words.push((left, top, width, height));
        }

        // What an engine makes of `picture`: words of one height are one line. A
        // word that is only partly in it is read, but as something else.
        fn recognize(&self, picture: &GrayImage, scale: u32) -> Vec<Line> {
            let mut seen: Vec<Option<(u32, u32, u32, u32)>> = vec![None; self.words.len()];
            for (x, y, pixel) in picture.enumerate_pixels() {
                // Enlarging blends the borders of a block into other grays, so
                // only a pixel whose neighbours have the same one counts.
                let same = |x: u32, y: u32| picture.get_pixel_checked(x, y) == Some(pixel);
                if x == 0
                    || y == 0
                    || !(same(x - 1, y) && same(x + 1, y) && same(x, y - 1) && same(x, y + 1))
                {
                    continue;
                }
                let Some(word) = usize::from(pixel[0])
                    .checked_sub(10)
                    .and_then(|index| seen.get_mut(index))
                else {
                    continue;
                };
                let (left, top, right, bottom) = word.unwrap_or((x, y, x, y));
                *word = Some((left.min(x), top.min(y), right.max(x), bottom.max(y)));
            }
            let mut lines: Vec<Line> = Vec::new();
            for (index, found) in seen.iter().enumerate() {
                let Some((left, top, right, bottom)) = *found else {
                    continue;
                };
                let (width, height) = (right + 1 - left, bottom + 1 - top);
                let (_, _, full_width, full_height) = self.words[index];
                let border = 2 + 4 * scale;
                let whole =
                    width + border > full_width * scale && height + border > full_height * scale;
                let word = Word {
                    text: format!("w{index}{}", if whole { "" } else { "-cut" }),
                    left: left as f32,
                    top: top as f32,
                    right: (left + width) as f32,
                    bottom: (top + height) as f32,
                };
                match lines
                    .iter_mut()
                    .find(|line| (line[0].top - word.top).abs() < 3.0)
                {
                    Some(line) => line.push(word),
                    None => lines.push(vec![word]),
                }
            }
            lines
        }
    }

    fn word(text: &str, left: f32, top: f32, width: f32) -> Word {
        Word {
            text: text.to_string(),
            left,
            top,
            right: left + width,
            bottom: top + 20.0,
        }
    }

    fn numbered(count: usize) -> String {
        (0..count)
            .map(|index| format!("w{index}"))
            .collect::<Vec<_>>()
            .join("\n")
    }

    #[test]
    fn a_picture_over_the_limit_is_read_in_pieces_without_losing_or_doubling_a_line() {
        let mut page = Page::new(110, 6_000);
        for line in 0..199 {
            page.word(20, 10 + line * 30, 70, 20);
        }
        for (scale, scales) in [(1, &[1]), (2, &[2])] {
            let calls = Cell::new(0);
            let plan = Plan {
                max_side: 1_900,
                max_width: 1_900,
                scales,
            };
            let text = read_text(&page.image, &plan, |picture| {
                calls.set(calls.get() + 1);
                assert!(picture.width().max(picture.height()) <= 1_900);
                Ok::<_, ()>(page.recognize(picture, scale))
            })
            .unwrap();
            assert_eq!(text, numbered(199), "scale {scale}");
            assert!(calls.get() > 3, "scale {scale}: {} calls", calls.get());
        }
    }

    #[test]
    fn a_line_across_several_pieces_stays_one_line() {
        let mut page = Page::new(6_000, 200);
        for column in 0..59 {
            page.word(60 + column * 100, 80, 80, 24);
        }
        let plan = Plan {
            max_width: 1_500,
            ..PLAIN
        };
        let text = read_text(&page.image, &plan, |picture| {
            Ok::<_, ()>(page.recognize(picture, 1))
        });
        assert_eq!(text.unwrap(), numbered(59).replace('\n', " "));
    }

    #[test]
    fn a_word_that_no_piece_has_as_a_whole_is_there_in_parts_none_twice() {
        // Longer than what two pieces share.
        let mut page = Page::new(3_000, 100);
        page.word(700, 40, 1_700, 20);
        let plan = Plan {
            max_width: 1_500,
            ..PLAIN
        };
        let text = read_text(&page.image, &plan, |picture| {
            Ok::<_, ()>(page.recognize(picture, 1))
        });
        assert_eq!(text.unwrap(), "w0-cut w0-cut");
    }

    // The engine misses a word now and then. Of four pieces, two by two, the first
    // two miss it, and what comes next has only a part of it.
    #[test]
    fn a_part_of_a_word_does_not_take_the_place_of_the_whole_one() {
        for (left, top, width, height) in [(300, 1_000, 200, 40), (1_000, 300, 40, 200)] {
            let mut page = Page::new(1_900, 1_900);
            page.word(left, top, width, height);
            let calls = Cell::new(0);
            let plan = Plan {
                max_side: 1_532,
                max_width: 1_532,
                scales: &[1, 1],
            };
            let text = read_text(&page.image, &plan, |picture| {
                calls.set(calls.get() + 1);
                let lines = page.recognize(picture, 1);
                let whole = lines.iter().flatten().any(|word| word.text == "w0");
                Ok::<_, ()>(if whole && calls.get() < 3 {
                    vec![]
                } else {
                    lines
                })
            });
            assert_eq!(calls.get(), 8);
            assert_eq!(text.unwrap(), "w0", "{left}, {top}");
        }
    }

    #[test]
    fn a_second_pass_adds_what_the_first_one_missed_where_it_belongs() {
        let mut page = Page::new(600, 400);
        for line in 0..5 {
            page.word(20, 20 + line * 60, 100, 20);
            page.word(140, 20 + line * 60, 100, 20);
        }
        let passes = Cell::new(0);
        let plan = Plan {
            scales: &[1, 3],
            ..PLAIN
        };
        let text = read_text(&page.image, &plan, |picture| {
            passes.set(passes.get() + 1);
            let mut lines = page.recognize(picture, if passes.get() == 1 { 1 } else { 3 });
            if passes.get() == 1 {
                // Lines 1 and 3 and the last word of line 4 are missing.
                lines.remove(3);
                lines.remove(1);
                lines[2].pop();
            } else {
                // What both read is taken from the first pass.
                lines[0][0].text = "worse".to_string();
            }
            Ok::<_, ()>(lines)
        });
        assert_eq!(text.unwrap(), "w0 w1\nw2 w3\nw4 w5\nw6 w7\nw8 w9");
    }

    #[test]
    fn two_columns_stay_in_the_order_the_engine_read_them() {
        let text = join_rows(vec![
            vec![word("left", 0.0, 0.0, 60.0), word("one", 70.0, 0.0, 40.0)],
            vec![word("left", 0.0, 30.0, 60.0), word("two", 70.0, 30.0, 40.0)],
            vec![word("right", 200.0, 0.0, 60.0)],
            vec![word("right", 200.0, 30.0, 60.0)],
        ]);
        assert_eq!(assemble(text), "left one\nleft two\nright\nright");
    }

    #[test]
    fn a_row_read_in_two_parts_becomes_one_line() {
        let text = join_rows(vec![
            vec![word("= 5;", 90.0, 2.0, 40.0)],
            vec![word("let", 0.0, 0.0, 30.0), word("x", 40.0, 1.0, 10.0)],
            vec![word("next", 0.0, 30.0, 40.0)],
        ]);
        assert_eq!(assemble(text), "let x = 5;\nnext");
        // Hebrew runs the other way.
        let text = join_rows(vec![
            vec![word("\u{5d1}", 40.0, 0.0, 40.0)],
            vec![word("\u{5d0}", 90.0, 0.0, 40.0)],
        ]);
        assert_eq!(assemble(text), "\u{5d0} \u{5d1}");
    }

    #[test]
    fn what_is_transparent_is_not_given_to_the_engine() {
        let mut page = Page::new(400, 100);
        page.word(20, 40, 100, 20);
        page.word(140, 40, 100, 20);
        // Erased, but the color is still in the file.
        for pixel in page.image.pixels_mut().filter(|pixel| pixel[0] == 11) {
            pixel[3] = 0;
        }
        let text = read_text(&page.image, &PLAIN, |picture| {
            Ok::<_, ()>(page.recognize(picture, 1))
        });
        assert_eq!(text.unwrap(), "w0");
    }

    #[test]
    fn an_error_of_the_engine_ends_the_reading() {
        let image = RgbaImage::from_pixel(50, 50, Rgba([255; 4]));
        let calls = Cell::new(0);
        let plan = Plan {
            scales: &[1, 3],
            ..PLAIN
        };
        let text = read_text(&image, &plan, |_| {
            calls.set(calls.get() + 1);
            Err::<Vec<Line>, _>("broken")
        });
        assert_eq!((text, calls.get()), (Err("broken"), 1));
    }

    #[test]
    fn a_flat_strip_gets_room_in_the_color_of_its_background() {
        let strip = GrayImage::from_pixel(2_000, 30, Luma([20]));
        let picture = picture_for(&strip, (0, 0, 2_000, 30), 1);
        assert_eq!(picture.dimensions(), (2_000 + 2 * PADDING, 500));
        assert!(picture.pixels().all(|pixel| pixel[0] == 20));
    }

    #[test]
    fn a_text_has_no_empty_line_no_control_character_and_no_space_between_ideographs() {
        let text = assemble(vec![
            vec![
                word("a\u{1b}[0m\n", 0.0, 0.0, 9.0),
                word(" ", 9.0, 0.0, 9.0),
            ],
            vec![word("\u{0}", 0.0, 0.0, 9.0)],
            vec![
                word("\u{6587}", 0.0, 0.0, 9.0),
                word("\u{5b57}", 9.0, 0.0, 9.0),
                word("OCR", 18.0, 0.0, 9.0),
            ],
        ]);
        assert_eq!(text, "a[0m\n\u{6587}\u{5b57} OCR");
    }

    #[test]
    fn the_languages_of_the_user_are_matched_to_what_the_engine_has() {
        let list = |tags: &[&str]| tags.iter().map(|tag| tag.to_string()).collect::<Vec<_>>();
        let supported = list(&["en-US", "de-DE", "en-GB", "zh-Hans", "zh-Hant"]);
        let known = |wanted: &[&str]| known_languages(&list(wanted), &supported);
        assert_eq!(known(&["de-AT", "en-GB", "de-CH"]), ["de-DE", "en-GB"]);
        assert_eq!(known(&["zh-Hant-TW", "xx-YY"]), ["zh-Hant"]);
        assert!(known(&["xx"]).is_empty());
    }

    #[test]
    fn words_are_found_with_their_place_in_utf16() {
        assert_eq!(
            words_of(" \u{1f600} für  Öl\u{6587}\u{5b57}x"),
            [
                ("\u{1f600}", 1, 2),
                ("für", 4, 3),
                ("Öl", 9, 2),
                ("\u{6587}", 11, 1),
                ("\u{5b57}", 12, 1),
                ("x", 13, 1),
            ]
        );
    }
}

// The engine of this system on two small pictures: German and English, two
// columns, light and dark. Ignored because it needs a language pack on Windows,
// which a build machine may not have. Run it after a change here or in an engine:
// `cargo test --locked real_engine -- --ignored`.
#[cfg(all(test, any(target_os = "windows", target_os = "macos")))]
mod engine_tests {
    #[cfg(target_os = "macos")]
    use crate::ocr_macos::Engine;
    #[cfg(target_os = "windows")]
    use crate::ocr_windows::Engine;

    const TEXT: &str = "Größe übernehmen\nStraße und Öl prüfen\nÄnderung speichern\n\
        Open the saved file\nRotate the picture\nClose this window";

    #[test]
    #[ignore = "needs the text recognition of the system"]
    fn the_real_engine_reads_both_samples() {
        let engine = Engine::new().unwrap();
        for (name, file) in [
            ("light", include_bytes!("ocr_samples/light.png").as_slice()),
            ("dark", include_bytes!("ocr_samples/dark.png").as_slice()),
        ] {
            let image = crate::image_decode::decode_image(file)
                .unwrap()
                .into_rgba8();
            let plan = engine.plan(image.width(), image.height());
            let text = super::read_text(&image, &plan, |picture| engine.read(picture)).unwrap();
            assert_eq!(text, TEXT, "{name}");
        }
    }

    #[test]
    #[ignore = "needs the text recognition of the system"]
    fn the_real_engine_reads_nothing_in_an_empty_picture() {
        let engine = Engine::new().unwrap();
        for (width, height) in [(1, 1), (300, 200)] {
            let image =
                xcap::image::RgbaImage::from_pixel(width, height, xcap::image::Rgba([90; 4]));
            let plan = engine.plan(width, height);
            let text = super::read_text(&image, &plan, |picture| engine.read(picture));
            assert_eq!(text.as_deref(), Ok(""));
        }
    }
}
