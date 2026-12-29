//! The text recognition of macOS (Vision). It runs on the computer.

use std::io::Cursor;

use objc2::{rc::autoreleasepool, runtime::AnyClass, sel, AnyThread};
use objc2_foundation::{
    NSArray, NSData, NSDictionary, NSError, NSLocale, NSObjectProtocol, NSRange, NSString,
};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};
use xcap::image::{GrayImage, ImageFormat};

use crate::ocr::{words_of, Line, Plan, Word};

const TOO_OLD: &str = "Reading text needs macOS 10.15 or newer.";
const FAILED: &str = "The text recognition of macOS failed.";

/// Longest side of what Vision gets. It has no limit of its own, but it shrinks
/// the picture: small text reads "torest" for "forest" from 3,400 pixels on, and
/// nothing at all comes back from about 5,000.
const MAX_SIDE: u32 = 3000;

pub(crate) struct Engine {
    languages: Vec<String>,
}

impl Engine {
    pub(crate) fn new() -> Result<Self, String> {
        if AnyClass::get(c"VNRecognizeTextRequest").is_none() {
            return Err(TOO_OLD.to_string());
        }
        Ok(Self {
            languages: autoreleasepool(|_| languages()),
        })
    }

    pub(crate) fn plan(&self, _width: u32, _height: u32) -> Plan {
        Plan {
            max_side: MAX_SIDE,
            max_width: MAX_SIDE,
            scales: &[2],
        }
    }

    pub(crate) fn read(&self, picture: &GrayImage) -> Result<Vec<Line>, String> {
        let mut file = Cursor::new(Vec::new());
        picture
            .write_to(&mut file, ImageFormat::Bmp)
            .map_err(|err| {
                log::error!("could not prepare a picture for the text recognition: {err}");
                FAILED.to_string()
            })?;
        autoreleasepool(|_| {
            self.recognize(file.get_ref(), picture.width(), picture.height())
                .map_err(|err| {
                    log::error!("text recognition failed: {}", err.localizedDescription());
                    FAILED.to_string()
                })
        })
    }

    fn recognize(
        &self,
        picture: &[u8],
        width: u32,
        height: u32,
    ) -> Result<Vec<Line>, objc2::rc::Retained<NSError>> {
        let request = new_request();
        if !self.languages.is_empty() {
            let languages: Vec<_> = self
                .languages
                .iter()
                .map(|tag| NSString::from_str(tag))
                .collect();
            request.setRecognitionLanguages(&NSArray::from_retained_slice(&languages));
        }
        let handler = VNImageRequestHandler::initWithData_options(
            VNImageRequestHandler::alloc(),
            &NSData::with_bytes(picture),
            &NSDictionary::new(),
        );
        let requests: [&VNRequest; 1] = [&request];
        handler.performRequests_error(&NSArray::from_slice(&requests))?;
        let (width, height) = (f64::from(width), f64::from(height));
        let mut lines = Vec::new();
        for found in request.results().iter().flatten() {
            let Some(best) = found.topCandidates(1).firstObject() else {
                continue;
            };
            let text = best.string().to_string();
            let mut line = Vec::new();
            for (word, start, length) in words_of(&text) {
                // SAFETY: the range lies in the string of this same object.
                let place = unsafe { best.boundingBoxForRange_error(NSRange::new(start, length)) };
                // SAFETY: plain getters of objects this request returned.
                let rect = match place {
                    Ok(place) => unsafe { place.boundingBox() },
                    Err(_) => unsafe { found.boundingBox() },
                };
                // Fractions of the picture, counted from its lower left corner.
                line.push(Word {
                    text: word.to_string(),
                    left: (rect.origin.x * width) as f32,
                    top: ((1.0 - rect.origin.y - rect.size.height) * height) as f32,
                    right: ((rect.origin.x + rect.size.width) * width) as f32,
                    bottom: ((1.0 - rect.origin.y) * height) as f32,
                });
            }
            lines.push(line);
        }
        Ok(lines)
    }
}

fn new_request() -> objc2::rc::Retained<VNRecognizeTextRequest> {
    let request = VNRecognizeTextRequest::new();
    request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
    // It guesses words, which spoils codes, paths and numbers more often than it
    // helps prose.
    request.setUsesLanguageCorrection(false);
    request
}

// The languages of the user that Vision knows, in the user's order. Empty means
// Vision's own default, English.
fn languages() -> Vec<String> {
    let request = new_request();
    // Since macOS 12.
    if !request.respondsToSelector(sel!(supportedRecognitionLanguagesAndReturnError:)) {
        return Vec::new();
    }
    // SAFETY: the method exists, checked above.
    let supported = unsafe { request.supportedRecognitionLanguagesAndReturnError() };
    let supported: Vec<String> = match supported {
        Ok(tags) => tags.iter().map(|tag| tag.to_string()).collect(),
        Err(err) => {
            log::warn!(
                "could not list the languages of the text recognition: {}",
                err.localizedDescription()
            );
            return Vec::new();
        }
    };
    let wanted: Vec<String> = NSLocale::preferredLanguages()
        .iter()
        .map(|tag| tag.to_string())
        .collect();
    crate::ocr::known_languages(&wanted, &supported)
}
