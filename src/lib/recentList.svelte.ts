// What the Recent list shows of all captures: the ones the search finds, one
// page of them. `shown` is also what every action on several captures works on,
// so nothing that is not on the screen is saved or dragged out.
import { captureFileName, type RecentCapture } from "./documentStore.svelte";

export const RECENT_PAGE = 50;
// Fewer captures than this are found faster by looking.
export const SEARCH_FROM = 10;

// macOS writes an umlaut in a file name as two characters.
const folded = (text: string) => text.normalize("NFC").toLowerCase();

// Every word has to be in the title or in the file name, in any order.
export function findCaptures(captures: readonly RecentCapture[], query: string): RecentCapture[] {
  const words = folded(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...captures];
  return captures.filter((capture) => {
    const text = folded(`${capture.title}\n${captureFileName(capture) ?? ""}`);
    return words.every((word) => text.includes(word));
  });
}

export class RecentList {
  #captures: () => readonly RecentCapture[];
  #query = $state("");
  #limit = $state(RECENT_PAGE);
  #known = new Set<string>();

  constructor(captures: () => readonly RecentCapture[]) {
    this.#captures = captures;
  }

  readonly found = $derived.by(() => findCaptures(this.#captures(), this.#query));
  readonly shown = $derived(this.found.slice(0, this.#limit));

  get query(): string {
    return this.#query;
  }

  set query(query: string) {
    this.#query = query;
    this.#limit = RECENT_PAGE;
  }

  get searching(): boolean {
    return this.#query.trim() !== "";
  }

  get total(): number {
    return this.#captures().length;
  }

  // Also while a query is there, or it could not be cleared after a capture was
  // closed.
  get searchable(): boolean {
    return this.total > SEARCH_FROM || this.#query !== "";
  }

  get next(): number {
    return Math.min(RECENT_PAGE, this.found.length - this.shown.length);
  }

  showMore() {
    this.#limit += RECENT_PAGE;
  }

  // A new capture ends the search. It would else be missing in the list, and
  // with "Open editor after capture" off there is no other sign of it. A crop
  // moves its capture to the front too, but that one is known by its document.
  noticeNewCapture() {
    const captures = this.#captures();
    const ids = ({ path, documentId }: RecentCapture) => (documentId ? [path, documentId] : [path]);
    const isNew = captures.length > 0 && !ids(captures[0]).some((id) => this.#known.has(id));
    this.#known = new Set(captures.flatMap(ids));
    if (isNew) this.query = "";
  }
}
