//! Capture-trust policy: which filesystem paths a webview-supplied argument is
//! allowed to name. Every command that takes a path from the frontend
//! (clipboard copy, reveal, crop, cut, document create/re-base) is gated by it.
//!
//! Pure and parameter-driven — the trust roots arrive as arguments, no
//! `AppHandle` — so it sits in the ungated pure-logic module group (alongside
//! `capture_modes` / `export_validation` / `monitor_pairing` / `path_utils` /
//! `shortcut_config` / `document_store`) and is unit-tested on Windows, where
//! development happens and where the `AppHandle`-bound modules are excluded
//! from `cargo test` (see `lib.rs`). Resolving *where* the roots are on this
//! machine is the job of `capture_trust_roots`; deciding what they mean is the
//! job of this file. Keep new checks on this side of that line, or no Windows
//! test run can see them. The rule for re-creating a missing save folder only
//! inside the user profile (`configured_capture_dir`) lives here for the same
//! reason.

use std::path::{Path, PathBuf};

/// Resolve a webview-supplied path before any trust comparison. Part of the
/// policy rather than a convenience: the containment checks below are path
/// prefix comparisons, so `..` segments and symlinks have to be resolved first
/// or a path outside every trusted root could spell itself as one inside. A
/// path that does not resolve (no such file, unreadable parent) is rejected
/// with the OS error rather than the trust message — the caller never learns
/// anything about trust for a path that does not exist.
pub(crate) fn canonicalize_capture_source(source_path: &str) -> Result<PathBuf, String> {
    Path::new(source_path)
        .canonicalize()
        .map_err(|error| error.to_string())
}

/// Compose the trust roots into the accept/reject decision for one already
/// canonicalized source path.
///
/// Three roots, each supplied by whichever module owns it:
/// - `trusted_files` — individual files this session created, canonicalized at registration. They stay trusted
///   after the save directory changes, which is why they are a set of files
///   and not a root.
/// - `cache_root` — the ephemeral capture cache (`$APPCACHE/captures`).
/// - `documents_root` — the persistent document store
///   (`$APPLOCALDATA/documents`). It lives outside the capture cache, but its
///   base.png / current.png are app-managed ScreenPick images that copy-path,
///   reveal, and re-crop legitimately act on, so trust them too. Canonicalized
///   by the caller so `..` / symlinks can't smuggle in an outside path.
///
/// With no trusted files and neither root resolvable, every source is rejected:
/// this gate fails closed. Nothing here falls back to allowing the path (unlike
/// `export_validation::verify_export_destination`, which deliberately does) —
/// the roots being unresolvable means no capture could have been written in the
/// first place.
pub(crate) fn ensure_capture_source_trusted(
    canonical_source: &Path,
    trusted_files: &[PathBuf],
    cache_root: Option<&Path>,
    documents_root: Option<&Path>,
) -> Result<(), String> {
    let trusted_in_documents =
        documents_root.is_some_and(|root| canonical_source.starts_with(root));

    if !trusted_in_documents
        && !is_capture_source_trusted(canonical_source, trusted_files, cache_root)
    {
        return Err("Source must be a ScreenPick capture.".to_string());
    }
    Ok(())
}

pub(crate) fn is_capture_source_trusted(
    canonical_source: &Path,
    trusted_files: &[PathBuf],
    default_root: Option<&Path>,
) -> bool {
    let trusted_file = trusted_files.iter().any(|file| canonical_source == file);
    let trusted_default_root = default_root.is_some_and(|root| canonical_source.starts_with(root));
    trusted_file || trusted_default_root
}

/// The configured save folder, ready to write into. A folder that has gone
/// missing since it was chosen (deleted, renamed back later, a fresh profile)
/// is created again rather than failing every capture: validation resolves the
/// path and so can only pass for a folder that exists, which is why the
/// creation comes first.
///
/// Nothing is created outside the user profile. `validate` still has the last
/// word on the folder afterwards, whether it was just created or was there.
pub(crate) fn configured_capture_dir(
    dir: &str,
    home: &Path,
    validate: impl FnOnce(&str) -> Result<(), String>,
) -> Result<PathBuf, String> {
    let path = PathBuf::from(dir);
    if !path.is_dir() {
        let create_err = if missing_dir_is_inside(&path, home) {
            std::fs::create_dir_all(&path).err()
        } else {
            None
        };
        if !path.is_dir() {
            return Err(match create_err {
                Some(err) => format!("Configured save directory is not available: {dir} ({err})"),
                None => format!("Configured save directory is not available: {dir}"),
            });
        }
    }
    validate(dir)?;
    Ok(path)
}

/// Whether creating the missing `path` would put it strictly inside `home`.
/// The part of `path` that exists is resolved, so a symlink on the way cannot
/// lead outside; the part that does not exist yet must be plain names.
fn missing_dir_is_inside(path: &Path, home: &Path) -> bool {
    use std::path::Component;

    if !path.is_absolute() {
        return false;
    }
    let Ok(home) = home.canonicalize() else {
        return false;
    };
    let Some(existing) = path.ancestors().find(|ancestor| ancestor.exists()) else {
        return false;
    };
    let Ok(missing) = path.strip_prefix(existing) else {
        return false;
    };
    if !missing
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return false;
    }
    existing
        .canonicalize()
        .is_ok_and(|existing| existing.starts_with(&home))
}

#[cfg(test)]
mod tests {
    use super::{
        canonicalize_capture_source, ensure_capture_source_trusted, is_capture_source_trusted,
    };
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    const REJECTION: &str = "Source must be a ScreenPick capture.";

    fn temp_dir_for(label: &str) -> PathBuf {
        let mut path = std::env::temp_dir();
        path.push(format!(
            "screenpick-capture-trust-test-{}-{}-{}",
            label,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        path
    }

    // The composition works on canonical paths, so the roots a test hands it
    // have to be canonicalized exactly as the caller does — on Windows that
    // also normalizes them to the `\\?\` verbatim form both sides must share.
    fn canonical(path: &Path) -> PathBuf {
        path.canonicalize().unwrap()
    }

    fn make_file(dir: &Path, name: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let path = dir.join(name);
        fs::write(&path, b"not-really-a-png").unwrap();
        path
    }

    #[test]
    fn rejects_non_capture_path() {
        let tmp = std::env::temp_dir();
        let source = tmp.join("not-a-capture.png");
        let root = tmp.join("captures");

        assert!(!is_capture_source_trusted(&source, &[], Some(&root)));
    }

    #[test]
    fn accepts_default_root() {
        let root = PathBuf::from("/tmp/captures");
        let source = root.join("screenpick-screen-42-1.png");

        assert!(is_capture_source_trusted(&source, &[], Some(&root)));
    }

    #[test]
    fn accepts_session_trusted_files() {
        let source = PathBuf::from("/somewhere/capture.png");
        let trusted = vec![source.clone()];

        assert!(is_capture_source_trusted(&source, &trusted, None));
    }

    #[test]
    fn accepts_session_trusted_file_after_save_dir_change() {
        let old_dir = PathBuf::from("/tmp/old-captures");
        let new_dir = PathBuf::from("/tmp/new-captures");
        let source = old_dir.join("screenpick-screen-100-2.png");
        let trusted = vec![source.clone()];

        assert!(is_capture_source_trusted(&source, &trusted, Some(&new_dir)));
    }

    #[test]
    fn rejects_untrusted_file_inside_configured_save_dir() {
        let configured_dir = PathBuf::from("/tmp/my-pictures");
        let source = configured_dir.join("not-created-by-screenpick.png");

        assert!(!is_capture_source_trusted(&source, &[], None));
    }

    #[test]
    fn rejects_partial_path_match() {
        let root = PathBuf::from("/tmp/captures");
        let source = PathBuf::from("/tmp/captures-malicious/shot.png");

        assert!(!is_capture_source_trusted(&source, &[], Some(&root)));
    }

    #[test]
    fn rejects_root_file() {
        let source = PathBuf::from("/");
        let root = PathBuf::from("/tmp/captures");

        assert!(!is_capture_source_trusted(&source, &[], Some(&root)));
    }

    #[test]
    fn ensure_accepts_file_inside_documents_root() {
        let root = temp_dir_for("documents-root");
        let source = make_file(&root.join("doc-1-1"), "base.png");
        let documents_root = canonical(&root);

        assert_eq!(
            ensure_capture_source_trusted(&canonical(&source), &[], None, Some(&documents_root)),
            Ok(())
        );

        fs::remove_dir_all(&root).ok();
    }

    // Containment is by path component, not by string prefix: a sibling folder
    // whose name merely starts with the root's name is outside it.
    #[test]
    fn ensure_rejects_a_sibling_whose_name_starts_with_the_documents_root() {
        let dir = temp_dir_for("documents-sibling");
        let root = make_dir_only(&dir.join("documents"));
        let source = make_file(&dir.join("documents-evil"), "x.png");
        let documents_root = canonical(&root);

        assert_eq!(
            ensure_capture_source_trusted(&canonical(&source), &[], None, Some(&documents_root)),
            Err(REJECTION.to_string())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ensure_rejects_a_sibling_whose_name_starts_with_the_cache_root() {
        let dir = temp_dir_for("cache-sibling");
        let root = make_dir_only(&dir.join("captures"));
        let source = make_file(&dir.join("captures-evil"), "x.png");
        let cache_root = canonical(&root);

        assert_eq!(
            ensure_capture_source_trusted(&canonical(&source), &[], Some(&cache_root), None),
            Err(REJECTION.to_string())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ensure_accepts_file_inside_cache_root() {
        let root = temp_dir_for("cache-root");
        let source = make_file(&root, "screenpick-screen-42-1.png");
        let cache_root = canonical(&root);

        assert_eq!(
            ensure_capture_source_trusted(&canonical(&source), &[], Some(&cache_root), None),
            Ok(())
        );

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn ensure_accepts_trusted_file_outside_every_root() {
        // The session trust set is what keeps a capture usable after the save
        // directory moves out from under it, so it must win with no root at all.
        let dir = temp_dir_for("trusted-file");
        let source = make_file(&dir, "screenpick-region-7-3.png");
        let trusted = vec![canonical(&source)];

        assert_eq!(
            ensure_capture_source_trusted(&canonical(&source), &trusted, None, None),
            Ok(())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn trust_decisions_use_the_path_granted_at_registration() {
        let dir = temp_dir_for("registered-path");
        let source = make_file(&dir.join("nested"), "shot.png");
        let recorded = canonical(&source);
        // A grant is a snapshot. Decisions must compare the original identity
        // without consulting the filesystem again.
        fs::remove_file(&source).unwrap();
        assert_eq!(
            ensure_capture_source_trusted(&recorded, std::slice::from_ref(&recorded), None, None),
            Ok(())
        );
        let other = make_file(&dir, "other.png");
        assert_eq!(
            ensure_capture_source_trusted(&canonical(&other), &[recorded], None, None),
            Err(REJECTION.to_string())
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ensure_rejects_file_outside_every_root() {
        let dir = temp_dir_for("outside-roots");
        let source = make_file(&dir, "someone-elses.png");
        let cache_root = canonical(&make_dir_only(&dir.join("captures")));
        let documents_root = canonical(&make_dir_only(&dir.join("documents")));

        assert_eq!(
            ensure_capture_source_trusted(
                &canonical(&source),
                &[],
                Some(&cache_root),
                Some(&documents_root),
            ),
            Err(REJECTION.to_string())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ensure_rejects_traversal_out_of_the_documents_root() {
        // The whole reason canonicalization is part of the policy: spelled as a
        // path under the documents root, resolving to one above it.
        let dir = temp_dir_for("documents-traversal");
        let outside = make_file(&dir, "outside.png");
        let documents_root = canonical(&make_dir_only(&dir.join("documents")));
        let doc_dir = make_dir_only(&documents_root.join("doc-1-1"));
        let spelled = doc_dir.join("..").join("..").join("outside.png");

        let canonical_source = canonicalize_capture_source(&spelled.to_string_lossy()).unwrap();
        assert_eq!(canonical_source, canonical(&outside));
        assert_eq!(
            ensure_capture_source_trusted(&canonical_source, &[], None, Some(&documents_root)),
            Err(REJECTION.to_string())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ensure_rejects_everything_when_no_root_resolves() {
        // Fail closed: a host where neither root could be resolved and nothing
        // was captured this session trusts no path at all.
        let dir = temp_dir_for("no-roots");
        let source = make_file(&dir, "screenpick-screen-1-1.png");

        assert_eq!(
            ensure_capture_source_trusted(&canonical(&source), &[], None, None),
            Err(REJECTION.to_string())
        );

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn canonicalize_rejects_a_path_that_does_not_exist() {
        let missing = temp_dir_for("missing").join("nothing-here.png");

        let error = canonicalize_capture_source(&missing.to_string_lossy())
            .expect_err("a nonexistent path cannot be canonicalized");
        // The OS error passes through rather than the trust message: nothing
        // about the trust roots is revealed for a path that does not exist.
        assert_ne!(error, REJECTION);
    }

    fn make_dir_only(dir: &Path) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        dir.to_path_buf()
    }

    // The policy above is only worth something if every command that takes a
    // source path from the webview goes through it. Those commands need an
    // `AppHandle`, so no test here can call them; what can be checked is their
    // source text. For each `#[tauri::command]` in the modules that has a
    // `...path: String` parameter, the parameter must be handed to
    // `verify_capture_source` and used nowhere else in the body, so the command
    // can only read the canonical path the gate returned.
    //
    // `dest_path` is a destination, gated by `export_validation` instead.
    struct Command {
        name: String,
        path_params: Vec<String>,
        body: String,
    }

    fn commands_taking_a_source_path(source: &str) -> Vec<Command> {
        source
            .split("#[tauri::command]")
            .skip(1)
            .filter_map(|after_attribute| {
                let from_fn = &after_attribute[after_attribute.find("fn ")? + 3..];
                let name = from_fn[..from_fn.find('(')?].to_string();
                // rustfmt puts the body's opening brace at the end of the
                // signature and the function's closing brace alone in column 0.
                let signature_end = from_fn.find("{\n")?;
                let signature = &from_fn[..signature_end];
                let rest = &from_fn[signature_end + 2..];
                let body = rest[..rest.find("\n}\n")?].to_string();
                let path_params: Vec<String> = signature
                    .split(|c: char| !(c.is_alphanumeric() || c == '_' || c == ':' || c == ' '))
                    .filter_map(|param| param.trim().strip_suffix(": String"))
                    .filter(|param| param.ends_with("path") && *param != "dest_path")
                    .map(str::to_string)
                    .collect();
                (!path_params.is_empty()).then_some(Command {
                    name,
                    path_params,
                    body,
                })
            })
            .collect()
    }

    fn count_identifier(text: &str, identifier: &str) -> usize {
        let is_word = |c: char| c.is_alphanumeric() || c == '_';
        text.match_indices(identifier)
            .filter(|(start, _)| {
                let before = text[..*start].chars().next_back();
                let after = text[start + identifier.len()..].chars().next();
                !before.is_some_and(is_word) && !after.is_some_and(is_word)
            })
            .count()
    }

    #[test]
    fn every_command_taking_a_source_path_goes_through_the_gate() {
        let commands: Vec<Command> = [
            include_str!("capture.rs"),
            include_str!("documents.rs"),
            include_str!("qr_scan.rs"),
        ]
        .into_iter()
        .flat_map(commands_taking_a_source_path)
        .collect();

        // Control: the scan found the commands. A scan that silently finds
        // none would pass everything below.
        let names: Vec<&str> = commands.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "copy_image_to_clipboard",
                "reveal_in_dir",
                "crop_capture",
                "cutout_capture",
                "create_document",
                "replace_document_base",
                "decode_qr_in_capture",
            ],
            "a command taking a source path was added, removed or renamed"
        );

        for command in &commands {
            for param in &command.path_params {
                let gate = format!("verify_capture_source(&app, &{param})?");
                assert_eq!(
                    command.body.matches(&gate).count(),
                    1,
                    "{} must pass `{param}` to verify_capture_source",
                    command.name
                );
                assert_eq!(
                    count_identifier(&command.body, param),
                    1,
                    "{} uses `{param}` outside the gate; read the canonical path instead",
                    command.name
                );
            }
        }
    }
}

#[cfg(test)]
mod configured_capture_dir_tests {
    use super::configured_capture_dir;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

    // A stand-in user profile. Label, pid and a counter, so parallel tests
    // never share one.
    fn temp_home(label: &str) -> PathBuf {
        let home = std::env::temp_dir().join(format!(
            "screenpick-capture-dir-test-{label}-{}-{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&home).unwrap();
        home
    }

    #[test]
    fn a_missing_folder_inside_the_profile_is_created_before_validation() {
        let home = temp_home("recreate");
        let dir = home.join("Pictures").join("Shots");
        let dir_text = dir.to_str().unwrap();

        // Validation resolves the path, so it can only pass for a folder that
        // exists by the time it runs.
        let result = configured_capture_dir(dir_text, &home, |dir| {
            PathBuf::from(dir)
                .canonicalize()
                .map(|_| ())
                .map_err(|_| "validated a folder that does not exist".to_string())
        });

        assert_eq!(result, Ok(dir.clone()));
        assert!(dir.is_dir());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_missing_folder_outside_the_profile_is_not_created() {
        let home = temp_home("outside-home");
        let elsewhere = temp_home("outside-target");
        let dir = elsewhere.join("Shots");

        let result = configured_capture_dir(dir.to_str().unwrap(), &home, |_| Ok(()));

        assert!(result.unwrap_err().contains("is not available"));
        assert!(!dir.exists());
        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn a_missing_folder_reached_through_parent_segments_is_not_created() {
        let home = temp_home("dotdot-home");
        let elsewhere = temp_home("dotdot-target");
        let name = elsewhere.file_name().unwrap().to_str().unwrap().to_string();
        // Spelled as a path under the profile that climbs back out of it.
        let dir = home
            .join("missing")
            .join("..")
            .join("..")
            .join(&name)
            .join("Shots");

        let result = configured_capture_dir(dir.to_str().unwrap(), &home, |_| Ok(()));

        assert!(result.is_err());
        assert!(!elsewhere.join("Shots").exists());
        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn validation_still_decides_about_a_folder_that_exists() {
        let home = temp_home("validate");
        let dir = home.join("Shots");
        fs::create_dir_all(&dir).unwrap();

        let result =
            configured_capture_dir(dir.to_str().unwrap(), &home, |_| Err("refused".to_string()));

        assert_eq!(result, Err("refused".to_string()));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn validation_still_decides_about_a_folder_that_was_just_created() {
        let home = temp_home("validate-created");
        let dir = home.join("Shots");

        let result =
            configured_capture_dir(dir.to_str().unwrap(), &home, |_| Err("refused".to_string()));

        assert_eq!(result, Err("refused".to_string()));
        let _ = fs::remove_dir_all(&home);
    }
}
