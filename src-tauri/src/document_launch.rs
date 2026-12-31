//! Paths supplied by the OS, never by a webview. A launch can precede the
//! editor's event listener, so a notification alone cannot carry the request.
use std::collections::VecDeque;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::export_validation::is_document_path;
use crate::image_decode::MAX_IMPORT_BYTES;

#[derive(Default)]
pub(crate) struct PendingDocuments(Mutex<Queue>);

#[derive(Default)]
struct Queue {
    paths: VecDeque<PathBuf>,
    listening: bool,
}

impl PendingDocuments {
    // Finder can deliver Opened before setup mounts the event registry.
    // Return true only when the editor has already collected its startup queue.
    pub(crate) fn push(&self, paths: impl IntoIterator<Item = PathBuf>) -> bool {
        let mut pending = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let before = pending.paths.len();
        pending.paths.extend(
            paths
                .into_iter()
                .filter(|p| p.to_str().is_some_and(is_document_path)),
        );
        pending.listening && pending.paths.len() != before
    }

    pub(crate) fn take(&self, restore: impl FnOnce()) -> Option<PathBuf> {
        let mut pending = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let startup = !pending.listening;
        pending.listening = true;
        let path = pending.paths.pop_front()?;
        drop(pending);
        // A request before the first take could not wake a hidden login launch.
        // Later requests already restore the window in request_documents.
        if startup {
            restore();
        }
        Some(path)
    }
}

pub(crate) fn read_file(path: &Path) -> Result<Vec<u8>, String> {
    let unreadable = "the file could not be read";
    let metadata = path.metadata().map_err(|_| unreadable)?;
    if !metadata.is_file() {
        return Err(unreadable.into());
    }
    let too_large = "the file is larger than 256 MB";
    if metadata.len() > MAX_IMPORT_BYTES as u64 {
        return Err(too_large.into());
    }
    // Bound the read too, in case the file grew after the metadata check.
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| {
            file.take(MAX_IMPORT_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
        })
        .map_err(|_| unreadable)?;
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(too_large.into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn no_restore() {
        panic!("unexpected restore");
    }

    #[test]
    fn a_later_launch_cannot_overwrite_a_pending_document() {
        let queue = PendingDocuments::default();
        assert!(!queue.push(["wrong.png".into()]));
        assert!(!queue.push(["one.screenpick".into()]));
        assert!(!queue.push(["bad.screenpick.zip".into(), "two #2.SCREENPICK".into()]));
        let mut restored = false;
        assert_eq!(
            queue.take(|| restored = true),
            Some("one.screenpick".into())
        );
        assert!(restored);
        assert_eq!(queue.take(no_restore), Some("two #2.SCREENPICK".into()));
        assert_eq!(queue.take(no_restore), None);
        assert!(!queue.push(["wrong.png".into()]));
        assert!(queue.push(["later.screenpick".into()]));
        assert_eq!(queue.take(no_restore), Some("later.screenpick".into()));
    }

    #[test]
    fn login_without_a_document_stays_hidden_until_a_request_arrives() {
        let queue = PendingDocuments::default();
        assert!(!queue.push(["wrong.png".into()]));
        assert_eq!(queue.take(no_restore), None);
        assert!(queue.push(["later.screenpick".into()]));
        assert_eq!(queue.take(no_restore), Some("later.screenpick".into()));
    }

    #[test]
    fn only_regular_files_within_the_import_limit_are_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.screenpick");
        assert!(read_file(dir.path()).is_err());
        assert!(read_file(&path).is_err());
        std::fs::write(&path, b"example").unwrap();
        assert_eq!(read_file(&path).unwrap(), b"example");
        std::fs::File::create(&path)
            .unwrap()
            .set_len(MAX_IMPORT_BYTES as u64 + 1)
            .unwrap();
        assert!(read_file(&path).unwrap_err().contains("256 MB"));
    }
}
