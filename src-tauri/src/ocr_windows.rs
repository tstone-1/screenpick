//! The text recognition of Windows (`Windows.Media.Ocr`). It runs on the
//! computer, with the language packs that are installed there.

use windows::{
    core::Result,
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::DataWriter,
};
use xcap::image::GrayImage;

use crate::ocr::{Line, Plan, Word};

const NO_LANGUAGE: &str = "Windows has no text recognition for your languages. Add one in Windows \
     Settings, Time & language, Language & region: the options of a language offer it.";
const FAILED: &str = "The text recognition of Windows failed.";

/// In a line of text wider than this the engine drops most words, at every
/// enlargement (measured: 3,200 pixels were still good, 4,000 were not).
const MAX_PIECE_WIDTH: u32 = 2600;

/// Up to this size the second pass enlarges by 3 instead of 2. It finds more
/// short words, such as menu entries, and takes about twice as long.
const SMALL_PICTURE: u32 = 4_000_000;

pub(crate) struct Engine {
    engine: OcrEngine,
    max_side: u32,
}

impl Engine {
    /// The engine takes one language: the first of the user's list that has a
    /// language pack.
    pub(crate) fn new() -> std::result::Result<Self, String> {
        // Null, which the bindings report as an error, means no such language.
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|err| {
            log::warn!("no text recognition for the languages of the user: {err}");
            NO_LANGUAGE.to_string()
        })?;
        let max_side = OcrEngine::MaxImageDimension().map_err(failed)?;
        Ok(Self { engine, max_side })
    }

    pub(crate) fn plan(&self, width: u32, height: u32) -> Plan {
        Plan {
            max_side: self.max_side,
            max_width: MAX_PIECE_WIDTH,
            scales: if width.saturating_mul(height) <= SMALL_PICTURE {
                &[1, 3]
            } else {
                &[1, 2]
            },
        }
    }

    pub(crate) fn read(&self, picture: &GrayImage) -> std::result::Result<Vec<Line>, String> {
        self.recognize(picture).map_err(failed)
    }

    fn recognize(&self, picture: &GrayImage) -> Result<Vec<Line>> {
        let writer = DataWriter::new()?;
        writer.WriteBytes(picture.as_raw())?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &writer.DetachBuffer()?,
            BitmapPixelFormat::Gray8,
            picture.width() as i32,
            picture.height() as i32,
        )?;
        let result = self.engine.RecognizeAsync(&bitmap)?.join()?;
        // Null when the engine saw no slope.
        let slope = result
            .TextAngle()
            .and_then(|angle| angle.Value())
            .unwrap_or(0.0) as f32;
        let center = (picture.width() as f32 / 2.0, picture.height() as f32 / 2.0);
        let mut lines = Vec::new();
        for line in result.Lines()? {
            let mut words = Vec::new();
            for word in line.Words()? {
                let rect = word.BoundingRect()?;
                let mut word = Word {
                    text: word.Text()?.to_string_lossy(),
                    left: rect.X,
                    top: rect.Y,
                    right: rect.X + rect.Width,
                    bottom: rect.Y + rect.Height,
                };
                undo_slope(&mut word, slope, center);
                words.push(word);
            }
            lines.push(words);
        }
        Ok(lines)
    }
}

/// The engine turns a sloping text upright first and gives the places in the
/// turned picture. It also sees a slope of one or two degrees in a level list of
/// short words, which moves a word by its own height and more.
fn undo_slope(word: &mut Word, degrees: f32, center: (f32, f32)) {
    let (sin, cos) = degrees.to_radians().sin_cos();
    let x = (word.left + word.right) / 2.0 - center.0;
    let y = (word.top + word.bottom) / 2.0 - center.1;
    let dx = x * cos - y * sin - x;
    let dy = x * sin + y * cos - y;
    word.left += dx;
    word.right += dx;
    word.top += dy;
    word.bottom += dy;
}

fn failed(err: windows::core::Error) -> String {
    log::error!("text recognition failed: {err}");
    FAILED.to_string()
}
