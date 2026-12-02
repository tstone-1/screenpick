//! The app's one atomic-write primitive. Pure (no `AppHandle`), so it sits in
//! the ungated module group and is unit-tested on Windows like its siblings.
//! The document store, the settings store, the PNG export and the command-line
//! capture all write through it.

#[cfg(any(not(windows), test))]
use std::fs;
use std::{io::Write, path::Path};

/// Write a unique sibling, flush it, and publish it by rename. The old file
/// remains intact on write failure. On POSIX, also flush the containing directory
/// after the rename. Directory-sync failures are logged separately.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = parent_or_dot(path);
    let mut builder = tempfile::Builder::new();
    builder.prefix(".screenpick.tmp-");
    #[cfg(unix)]
    let original_mode = {
        use std::os::unix::fs::PermissionsExt;
        match fs::symlink_metadata(path) {
            Ok(metadata) if metadata.is_file() => Some(metadata.permissions().mode() & 0o777),
            Ok(_) => None,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // A new export uses the normal creation mode, filtered by umask.
                builder.permissions(fs::Permissions::from_mode(0o666));
                None
            }
            Err(err) => return Err(err.to_string()),
        }
    };
    let mut tmp = builder.tempfile_in(parent).map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    if let Some(mode) = original_mode {
        use std::os::unix::fs::PermissionsExt;
        // The temporary file starts owner-only when replacing an existing
        // target. Restore its access bits before the rename publishes it.
        tmp.as_file()
            .set_permissions(fs::Permissions::from_mode(mode))
            .map_err(|e| e.to_string())?;
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path).map_err(|e| e.to_string())?;
    sync_parent_dir(parent);
    Ok(())
}

/// The directory `path` lives in. `Path::parent` returns an empty path, not
/// `None`, for a bare file name such as `shot.png`, and an empty path cannot be
/// opened for the directory sync, so both cases mean the current directory.
fn parent_or_dot(path: &Path) -> &Path {
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    }
}

/// Flush the directory entry the rename in `write_atomic` just created.
///
/// On POSIX filesystems the file's own `sync_all` makes its CONTENT durable,
/// but the rename that publishes it under the target name is a change to the
/// *directory*, and that is not on disk until the directory itself is synced.
/// Without this, a power loss immediately after a save can come back with the
/// previous file content — never a torn file, but a silently rolled-back one,
/// under a call that had already reported success.
///
/// Best-effort and non-fatal, matching how `document_store` treats secondary
/// failures (`prune_stale_base_files`, `backup_corrupt_file`): the
/// rename has already landed, so returning an error here would tell the caller
/// nothing was written when the new content is in fact in place — and on the
/// save path that error reaches the user as "could not save".
#[cfg(not(windows))]
fn sync_parent_dir(parent: &Path) {
    match fs::File::open(parent) {
        Ok(dir) => {
            if let Err(err) = dir.sync_all() {
                log::warn!(
                    "could not flush directory {} after an atomic write: {err}",
                    parent.display()
                );
            }
        }
        Err(err) => log::warn!(
            "could not open directory {} to flush it after an atomic write: {err}",
            parent.display()
        ),
    }
}

/// No-op on Windows: a directory can't be opened as a file to be synced this
/// way, and NTFS metadata ordering is not the POSIX rename problem above.
#[cfg(windows)]
fn sync_parent_dir(_parent: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir_for(label: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "screenpick-atomic-write-test-{}-{}-{}",
            label,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        path
    }

    // `fs::rename` replaces an existing destination on Windows
    // (MOVEFILE_REPLACE_EXISTING) as well as on Unix, so an overwrite needs no
    // remove-and-retry: the second write wins and no tmp file is left.
    #[test]
    fn write_atomic_roundtrips_and_overwrites() {
        let dir = temp_dir_for("write-atomic-roundtrip");
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("payload.bin");

        write_atomic(&target, b"first").expect("first write");
        assert_eq!(fs::read(&target).unwrap(), b"first");

        write_atomic(&target, b"second-longer-payload").expect("overwrite");
        assert_eq!(fs::read(&target).unwrap(), b"second-longer-payload");

        // No leftover tmp files after successful writes.
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty(), "expected no leftover tmp files");

        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn overwriting_preserves_private_and_shared_access_modes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("capture.png");
        fs::write(&target, b"old").unwrap();
        for mode in [0o600, 0o640] {
            fs::set_permissions(&target, fs::Permissions::from_mode(mode)).unwrap();
            write_atomic(&target, b"new").unwrap();
            assert_eq!(
                fs::metadata(&target).unwrap().permissions().mode() & 0o777,
                mode
            );
        }
    }

    // The export and the CLI rely on this: the old file is replaced by a
    // rename, never opened and truncated, so a write that fails halfway cannot
    // damage it. A second hard link to the old file tells the two apart: a
    // write through the file would change what the link reads, a rename only
    // moves the name.
    #[test]
    fn an_overwrite_replaces_the_file_and_never_writes_into_it() {
        let dir = temp_dir_for("write-atomic-replaces");
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("shot.png");
        let other_link = dir.join("other-link.png");
        fs::write(&target, b"old").unwrap();
        fs::hard_link(&target, &other_link).unwrap();

        write_atomic(&target, b"new").unwrap();

        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert_eq!(fs::read(&other_link).unwrap(), b"old");

        fs::remove_dir_all(&dir).ok();
    }

    // `screenpick capture screen -o shot.png` passes a bare name. The temp file
    // and the directory sync must both use the current directory then, not an
    // empty path. Tested on the helper so no test changes the working directory
    // of the shared test process.
    #[test]
    fn a_bare_file_name_lives_in_the_current_directory() {
        assert_eq!(parent_or_dot(Path::new("shot.png")), Path::new("."));
        assert_eq!(parent_or_dot(Path::new("")), Path::new("."));
        assert_eq!(
            parent_or_dot(Path::new("out").join("shot.png").as_path()),
            Path::new("out")
        );
    }

    #[test]
    fn write_atomic_cleans_up_tmp_on_failed_rename() {
        let dir = temp_dir_for("write-atomic-failure");
        fs::create_dir_all(&dir).unwrap();
        // A target that is itself an existing directory makes the final rename
        // fail (a file can't be renamed onto a directory) after the tmp file has
        // already been written — exercising the cleanup path.
        let target = dir.join("target-is-a-dir");
        fs::create_dir_all(&target).unwrap();

        let result = write_atomic(&target, b"data");
        assert!(result.is_err(), "expected rename onto a directory to fail");

        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "expected the tmp file to be cleaned up after a failed rename, found {leftovers:?}"
        );

        fs::remove_dir_all(&dir).ok();
    }
}
