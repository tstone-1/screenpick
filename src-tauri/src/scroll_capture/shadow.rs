// Replay experiment only. A refusal due to repetition is final, even when
// the repeated content contains something resembling a page shadow.
use super::*;
use xcap::image::Rgba;

const NOISE: u8 = 8;

fn close(a: &[u8], b: &[u8], limit: u8) -> bool {
    a.iter().zip(b).all(|(x, y)| x.abs_diff(*y) <= limit)
}

// Look for noise of both signs spread across the width, not just a small
// changed glyph. These are hypotheses to check on native frames.
fn shadow_row(a: &[u8], b: &[u8]) -> bool {
    let width = a.len() / 4;
    let mut lighter = 0;
    let mut darker = 0;
    for (x, (p, q)) in a
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .enumerate()
    {
        let gray = |c: &[u8]| c[0] == c[1] && c[1] == c[2] && c[3] == 255;
        if !gray(p) || !gray(q) {
            return false;
        }
        let bit = 1 << (4 * x / width);
        if p[0].saturating_sub(q[0]) > COLOR_STEPS {
            darker |= bit;
        }
        if q[0].saturating_sub(p[0]) > COLOR_STEPS {
            lighter |= bit;
        }
    }
    lighter == 15 && darker == 15
}

fn candidate(previous: &[u8], next: &[u8], stride: usize, shift: usize) -> bool {
    let from = shift * stride;
    let shared = &next[..next.len() - from];
    let mut band = 0..0;
    for (i, (a, b)) in previous[from..]
        .chunks_exact(stride)
        .zip(shared.chunks_exact(stride))
        .enumerate()
    {
        if !close(a, b, COLOR_STEPS) {
            if band.is_empty() {
                band.start = i * stride;
            }
            band.end = (i + 1) * stride;
            if band.len() > 12 * stride || !shadow_row(a, b) {
                return false;
            }
        }
    }
    // Both sides must independently locate the same offset. Include every
    // other placement of that entire anchor, even outside the allowed shifts.
    let unique = |part: std::ops::Range<usize>| {
        part.len() >= 16 * stride
            && (0..=previous.len() - part.len())
                .step_by(stride)
                .all(|pos| {
                    pos == from + part.start
                        || !close(
                            &previous[pos..pos + part.len()],
                            &shared[part.clone()],
                            NOISE,
                        )
                })
    };
    !band.is_empty()
        && unique(0..band.start)
        && unique(band.end..shared.len())
        && (1..=shared.len() / stride / 2)
            .all(|period| !close(&shared[period * stride..], shared, 2 * NOISE))
}

fn experimental(previous: &[u8], next: &[u8], stride: usize) -> Result<(usize, bool), String> {
    let original = overlap(previous, next, stride);
    let rows = next.len() / stride;
    // An ambiguous exact or near fit will also appear in possible.
    // It either vetoes another shift or fails the nonempty band test.
    if original.is_ok() {
        return original;
    }
    // A second plausible shift (even a pause) vetoes the join, regardless
    // of whether its differences also look like shadows.
    let mut possible = (0..=rows / 2).filter(|&s| close(&previous[s * stride..], next, NOISE));
    let shift = possible.next().ok_or(NO_MATCH)?;
    if possible.next().is_some() || !candidate(previous, next, stride, shift) {
        return Err(NO_MATCH.into());
    }
    Ok((rows - shift, false))
}

// Encode the absolute row number in ten blocks. Every row outside the
// page gaps can be identified without consulting the matcher.
fn document(top: u32, height: u32) -> RgbaImage {
    RgbaImage::from_fn(80, height, |x, y| {
        let row = top + y;
        if (88..94).contains(&(row % 96)) {
            return Rgba([160, 160, 160, 255]);
        }
        let bit = row >> (x / 8) & 1;
        Rgba([20 + 200 * bit as u8, 40, 80, 255])
    })
}

fn page(top: u32) -> RgbaImage {
    document(top, 128)
}

fn noise(frame: &mut RgbaImage, rows: std::ops::Range<u32>, delta: u8) {
    for y in rows {
        for x in 0..frame.width() {
            let v = if x % 2 == 0 { 160 + delta } else { 160 - delta };
            frame.put_pixel(x, y, Rgba([v, v, v, 255]));
        }
    }
}

#[test]
fn two_gaps_and_a_pause_preserve_every_row() {
    let mut strip = Strip::new(page(0)).unwrap();
    for top in [48, 48, 96, 144, 192] {
        let mut frame = page(top);
        if top % 96 == 48 {
            noise(&mut frame, 40..46, 8);
            assert!(strip.append(&frame).is_err());
        }
        let old = strip.height;
        let moved = strip.append_with(&frame, experimental).unwrap();
        assert_eq!(moved, top + 128 > old);
        assert_eq!(strip.height, top + 128);
    }
    let result = strip.finish().unwrap();
    assert_eq!(result, document(0, 320));
}

#[test]
fn rejects_cursor_and_excess_noise() {
    let reject = |frame: &RgbaImage| {
        assert!(Strip::new(page(0))
            .unwrap()
            .append_with(frame, experimental)
            .is_err());
    };
    let mut frame = page(48);
    noise(&mut frame, 40..46, 9);
    reject(&frame);

    noise(&mut frame, 40..46, 8);
    for y in 10..24 {
        frame.put_pixel(4, y, Rgba([0, 0, 0, 255]));
    }
    reject(&frame);
}

#[test]
fn the_band_limit_counts_the_space_between_noisy_rows() {
    for span in [12, 13] {
        let mut a = page(0);
        let mut b = page(48);
        for y in [36, 36 + span - 1] {
            noise(&mut a, y + 48..y + 49, 0);
            noise(&mut b, y..y + 1, 8);
        }
        let mut strip = Strip::new(a).unwrap();
        assert_eq!(
            strip.append_with(&b, experimental),
            if span == 12 {
                Ok(true)
            } else {
                Err(NO_MATCH.into())
            }
        );
    }
}

#[test]
fn refuses_a_gap_near_either_edge_or_without_two_distinct_anchors() {
    for (top, shift) in [(36, 48), (0, 48)] {
        let mut frame = page(top + shift);
        let mut first = page(top);
        let y = if top == 0 { 72 } else { 88 - top - shift };
        noise(&mut first, y + shift..y + shift + 6, 0);
        noise(&mut frame, y..y + 6, 8);
        assert!(Strip::new(first)
            .unwrap()
            .append_with(&frame, experimental)
            .is_err());
    }
    for rows in [0..40, 46..80] {
        let mut a = page(0);
        let mut b = page(48);
        noise(&mut b, 40..46, 8);
        // A second copy of either anchor in the discarded prefix.
        for row in rows.clone() {
            for x in 0..80 {
                a.put_pixel(x, row - rows.start, *b.get_pixel(x, row));
            }
        }
        assert!(Strip::new(a)
            .unwrap()
            .append_with(&b, experimental)
            .is_err());
    }
}

#[test]
fn rejects_a_faint_digit_change_between_unique_anchors() {
    let mut a = page(0);
    let mut b = page(48);
    for (dy, bits) in [7, 5, 7, 5, 7].into_iter().enumerate() {
        for x in 0..3 {
            if bits & (4 >> x) != 0 {
                let ink = Rgba([153, 153, 153, 255]);
                a.put_pixel(20 + x, 88 + dy as u32, ink);
                // Removing the lower left stroke changes 8 to 9.
                if (dy, x) != (3, 0) {
                    b.put_pixel(20 + x, 40 + dy as u32, ink);
                }
            }
        }
    }
    assert!(Strip::new(a)
        .unwrap()
        .append_with(&b, experimental)
        .is_err());
}

#[test]
fn a_repeating_table_or_a_blank_page_cannot_be_located_by_its_shadow() {
    for period in [1, 8] {
        let mut a = page(0);
        for (x, y, p) in a.enumerate_pixels_mut() {
            *p = if period == 1 {
                Rgba([255; 4])
            } else {
                Rgba([((y % period) * 30) as u8, x as u8, 80, 255])
            };
        }
        let mut b = a.clone();
        noise(&mut a, 88..94, 0);
        noise(&mut b, 40..46, 8);
        assert!(Strip::new(a)
            .unwrap()
            .append_with(&b, experimental)
            .is_err());
    }
}

// SCROLL_FRAMES=/path cargo test replay_recording -- --ignored --nocapture
// frame0.png ... frameN.png in order, full.png from an independent renderer.
#[test]
#[ignore = "requires recorded frames and the full reference"]
fn replay_recording() {
    let dir = std::path::PathBuf::from(std::env::var_os("SCROLL_FRAMES").unwrap());
    let read = |name: &str| xcap::image::open(dir.join(name)).unwrap().into_rgba8();
    let count = dir
        .read_dir()
        .unwrap()
        .map(Result::unwrap)
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with("frame") && name.ends_with(".png")
        })
        .count();
    assert!(count >= 2);
    let mut strip = Strip::new(read("frame0.png")).unwrap();
    let mut fallbacks = 0;
    for i in 1..count {
        let frame = read(&format!("frame{i}.png"));
        if strip.append(&frame).is_err() {
            strip
                .append_with(&frame, experimental)
                .unwrap_or_else(|e| panic!("frame {i}: {e}"));
            fallbacks += 1;
        }
    }
    let result = strip.finish().unwrap();
    let reference = read("full.png");
    assert_eq!(result.dimensions(), reference.dimensions());
    assert_eq!(
        result
            .pixels()
            .zip(reference.pixels())
            .filter(|(a, b)| a != b)
            .count(),
        0
    );
    println!("{count} frames, {fallbacks} fallback matches");
}
