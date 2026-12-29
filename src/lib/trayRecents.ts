// The Recent submenu of the tray icon. The page owns the list of captures, so it
// sends the menu a copy whenever the list changes; a click comes back as an event
// with the key of the capture.
import { commands, events, type TrayRecent } from "./bindings";
import { logWarn } from "./diagnosticsLog";
import { workspaceKeyFor, type RecentCapture } from "./documentStore.svelte";

// Rust shows no more than this (RECENT_LIMIT in tray_menu.rs).
export const TRAY_RECENT_LIMIT = 10;

// Numbered like the strip is ordered, newest first: titles are not unique, a row
// of region captures of one display all have the same.
export function trayRecentEntries(captures: readonly RecentCapture[]): TrayRecent[] {
  return captures.slice(0, TRAY_RECENT_LIMIT).map((capture, index) => ({
    key: workspaceKeyFor(capture),
    label: `${index + 1}. ${capture.width} × ${capture.height}${capture.dirty ? ", edited" : ""} - ${capture.title}`,
  }));
}

export class TrayRecents {
  #shown = "";
  #wanted: TrayRecent[] | null = null;
  #sending = false;

  // One call at a time, and always the latest list last: two calls that overtake
  // each other would leave an old list in the menu.
  async show(entries: TrayRecent[]) {
    this.#wanted = entries;
    if (this.#sending) return;
    this.#sending = true;
    while (this.#wanted) {
      const next: TrayRecent[] = this.#wanted;
      this.#wanted = null;
      const text = JSON.stringify(next);
      if (text === this.#shown) continue;
      try {
        const result = await commands.setTrayRecents(next);
        if (result.status === "error") throw new Error(result.error);
        this.#shown = text;
      } catch (error) {
        // The next change of the list tries again.
        this.#shown = "";
        logWarn("Could not update the recent captures in the tray menu", error);
      }
    }
    this.#sending = false;
  }

  // `open` gets the capture of a clicked entry, or null when it is gone: the menu
  // can stay open while the list changes.
  listen(
    captures: () => readonly RecentCapture[],
    open: (capture: RecentCapture | null) => void,
  ): () => void {
    let stop: (() => void) | null = null;
    let cancelled = false;
    void events.trayRecentOpened
      .listen((event) => {
        const key = event.payload;
        // A capture gets its document id a moment after it appears, so an entry
        // can still carry the path.
        const found = captures().find(
          (capture) => workspaceKeyFor(capture) === key || capture.path === key,
        );
        open(found ?? null);
      })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch((error: unknown) => {
        logWarn("Could not listen for the recent captures of the tray menu", error);
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }
}

export const trayRecents = new TrayRecents();
