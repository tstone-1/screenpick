//! Holds AppKit's `terminate:` until the frontend has flushed its pending save.
//!
//! Cmd-Q (the app menu's Quit item), the Dock's Quit and a logout all arrive as
//! `terminate:`. tao's application delegate has no `applicationShouldTerminate:`,
//! so AppKit goes straight to `applicationWillTerminate:` and Tauri never raises
//! `ExitRequested` (measured 2026-11-28 with tao 0.37.3: neither handshake line
//! was logged). This adds the missing method to the delegate's class.
//!
//! The answer is `TerminateLater`, not `TerminateCancel`: a cancel would abort
//! the logout or restart that asked. AppKit then waits for
//! `replyToApplicationShouldTerminate:`, which `release` sends from the end of
//! the exit handshake, its timeout included.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use dispatch2::DispatchQueue;
use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyClass, AnyObject, Imp, NSObjectProtocol as _, Sel};
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
use tauri::AppHandle;

static APP: OnceLock<AppHandle> = OnceLock::new();

// AppKit has been told `TerminateLater` and is waiting for the reply.
static REPLY_OWED: AtomicBool = AtomicBool::new(false);

/// Adds `applicationShouldTerminate:` to the running delegate's class. Call once,
/// on the main thread, after the event loop has installed its delegate (Tauri's
/// `setup` is late enough).
pub(crate) fn install(app: &AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else {
        log::error!("quit hook not installed: not on the main thread");
        return;
    };
    let ns_app = NSApplication::sharedApplication(mtm);
    let Some(delegate) = ns_app.delegate() else {
        log::error!("quit hook not installed: the application has no delegate");
        return;
    };
    let selector = sel!(applicationShouldTerminate:);
    if delegate.respondsToSelector(selector) {
        // A tao that answers this itself must not be overridden blindly.
        log::error!("quit hook not installed: the delegate already handles terminate");
        return;
    }
    if APP.set(app.clone()).is_err() {
        return;
    }

    let handler: extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> NSApplicationTerminateReply =
        should_terminate;
    // SAFETY: the signature matches the type encoding below (an NSUInteger
    // result, then self, _cmd and one object), and the class is the live class
    // of an existing object, so the pointer is valid.
    let added = unsafe {
        let imp: Imp = std::mem::transmute::<
            extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> NSApplicationTerminateReply,
            Imp,
        >(handler);
        let object: *const AnyObject = std::ptr::from_ref(&*delegate).cast();
        let class: &AnyClass = (*object).class();
        class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            selector,
            imp,
            c"Q@:@".as_ptr(),
        )
    };
    if !added.as_bool() {
        log::error!("quit hook not installed: class_addMethod refused");
    }
}

extern "C-unwind" fn should_terminate(
    _this: &AnyObject,
    _cmd: Sel,
    _sender: &AnyObject,
) -> NSApplicationTerminateReply {
    let Some(app) = APP.get() else {
        return NSApplicationTerminateReply::TerminateNow;
    };
    if crate::exit_confirmed() {
        return NSApplicationTerminateReply::TerminateNow;
    }
    REPLY_OWED.store(true, Ordering::SeqCst);
    crate::begin_shutdown(app);
    NSApplicationTerminateReply::TerminateLater
}

/// Lets a held `terminate:` proceed. Returns whether one was held; if so, AppKit
/// ends the process and the caller must not also ask Tauri to exit.
pub(crate) fn release() -> bool {
    if !REPLY_OWED.swap(false, Ordering::SeqCst) {
        return false;
    }
    // Always queued, never sent inline: `begin_shutdown` can finish before
    // `should_terminate` has returned `TerminateLater`, and AppKit ignores a
    // reply it is not yet waiting for. The main queue also runs in the modal
    // run loop mode in which AppKit waits.
    DispatchQueue::main().exec_async(|| {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let ns_app = NSApplication::sharedApplication(mtm);
        ns_app.replyToApplicationShouldTerminate(true);
    });
    true
}
