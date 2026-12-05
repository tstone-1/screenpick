import { describe, expect, it } from "vitest";

import {
  acceleratorFromKeyboardEvent,
  acceleratorKey,
  acceleratorMatches,
  clearsShortcutRow,
  codeFromKeyToken,
  keyTokenFromCode,
} from "./shortcutRecording";

type KeyEventLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

function ev(code: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  return { code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
}

describe("keyTokenFromCode", () => {
  it("collapses letters and digits to a single character", () => {
    expect(keyTokenFromCode("KeyW")).toBe("W");
    expect(keyTokenFromCode("Digit4")).toBe("4");
  });

  it("passes function keys and allow-listed specials through unchanged", () => {
    expect(keyTokenFromCode("F5")).toBe("F5");
    expect(keyTokenFromCode("F24")).toBe("F24");
    expect(keyTokenFromCode("PrintScreen")).toBe("PrintScreen");
    expect(keyTokenFromCode("ArrowUp")).toBe("ArrowUp");
  });

  it("rejects unbindable and toggle keys", () => {
    expect(keyTokenFromCode("CapsLock")).toBeNull();
    expect(keyTokenFromCode("F25")).toBeNull();
    expect(keyTokenFromCode("ShiftLeft")).toBeNull();
  });
});

describe("codeFromKeyToken", () => {
  it("inverts recordable letters, digits, function keys, and specials", () => {
    expect(codeFromKeyToken("W")).toBe("KeyW");
    expect(codeFromKeyToken("4")).toBe("Digit4");
    expect(codeFromKeyToken("F5")).toBe("F5");
    expect(codeFromKeyToken("PrintScreen")).toBe("PrintScreen");
  });
});

describe("acceleratorMatches", () => {
  it("matches CommandOrControl to Ctrl off macOS", () => {
    expect(
      acceleratorMatches(
        ev("KeyW", { ctrlKey: true, shiftKey: true }),
        "CommandOrControl+Shift+W",
        false,
      ),
    ).toBe(true);
  });

  it("requires modifiers to match exactly", () => {
    expect(
      acceleratorMatches(
        ev("KeyW", { ctrlKey: true, metaKey: true, shiftKey: true }),
        "CommandOrControl+Shift+W",
        false,
      ),
    ).toBe(false);
  });
});

// One row per modifier comparison in acceleratorMatches. Each accelerator is
// tried with the modifier pressed although it is not part of it, and missing
// although it is; every other modifier matches, so the row fails only through
// its own comparison.
describe("acceleratorMatches, one modifier at a time", () => {
  const all = { ctrlKey: true, metaKey: true, altKey: true, shiftKey: true };
  const rows = [
    { flag: "shiftKey", withIt: "Control+Super+Alt+Shift+W", withoutIt: "Control+Super+Alt+W" },
    { flag: "altKey", withIt: "Control+Super+Alt+Shift+W", withoutIt: "Control+Super+Shift+W" },
    { flag: "ctrlKey", withIt: "Control+Super+Alt+Shift+W", withoutIt: "Super+Alt+Shift+W" },
    { flag: "metaKey", withIt: "Control+Super+Alt+Shift+W", withoutIt: "Control+Alt+Shift+W" },
  ] as const;

  it.each(rows)("$flag pressed but not in the accelerator does not match", ({ withoutIt }) => {
    expect(acceleratorMatches(ev("KeyW", all), withoutIt, false)).toBe(false);
  });

  it.each(rows)("$flag in the accelerator but not pressed does not match", ({ flag, withIt }) => {
    expect(acceleratorMatches(ev("KeyW", { ...all, [flag]: false }), withIt, false)).toBe(false);
  });

  // The control: with nothing extra and nothing missing, each accelerator of
  // the table does match, so the rows above fail for the modifier alone.
  it.each(rows)("$flag rows match when the modifiers agree", ({ flag, withIt, withoutIt }) => {
    expect(acceleratorMatches(ev("KeyW", all), withIt, false)).toBe(true);
    expect(acceleratorMatches(ev("KeyW", { ...all, [flag]: false }), withoutIt, false)).toBe(true);
  });
});

describe("acceleratorFromKeyboardEvent", () => {
  it("emits the spelled-out default style on Windows/Linux", () => {
    expect(acceleratorFromKeyboardEvent(ev("KeyW", { ctrlKey: true, shiftKey: true }), false)).toBe(
      "CommandOrControl+Shift+W",
    );
    expect(
      acceleratorFromKeyboardEvent(ev("Digit4", { ctrlKey: true, shiftKey: true }), false),
    ).toBe("CommandOrControl+Shift+4");
  });

  it("orders modifiers primary, Alt, Shift", () => {
    expect(
      acceleratorFromKeyboardEvent(
        ev("KeyW", { ctrlKey: true, altKey: true, shiftKey: true }),
        false,
      ),
    ).toBe("CommandOrControl+Alt+Shift+W");
  });

  it("supports Alt+PrintScreen", () => {
    expect(acceleratorFromKeyboardEvent(ev("PrintScreen", { altKey: true }), false)).toBe(
      "Alt+PrintScreen",
    );
  });

  it("maps Cmd to CommandOrControl and Ctrl to Control on macOS", () => {
    expect(acceleratorFromKeyboardEvent(ev("KeyS", { metaKey: true, shiftKey: true }), true)).toBe(
      "CommandOrControl+Shift+S",
    );
    expect(acceleratorFromKeyboardEvent(ev("KeyS", { ctrlKey: true }), true)).toBe("Control+S");
  });

  it("maps the Windows key to Super on Windows/Linux", () => {
    expect(acceleratorFromKeyboardEvent(ev("KeyW", { metaKey: true }), false)).toBe("Super+W");
  });

  it("returns null for modifier-only or unbindable presses", () => {
    expect(acceleratorFromKeyboardEvent(ev("ShiftLeft", { shiftKey: true }), false)).toBeNull();
    expect(acceleratorFromKeyboardEvent(ev("CapsLock"), false)).toBeNull();
  });

  it("allows a bare special or function key with no modifier", () => {
    expect(acceleratorFromKeyboardEvent(ev("F5"), false)).toBe("F5");
    expect(acceleratorFromKeyboardEvent(ev("PrintScreen"), false)).toBe("PrintScreen");
  });

  it("rejects bare text-entry keys that would become global hotkeys", () => {
    expect(acceleratorFromKeyboardEvent(ev("KeyE"), false)).toBeNull();
    expect(acceleratorFromKeyboardEvent(ev("Digit5"), false)).toBeNull();
    expect(acceleratorFromKeyboardEvent(ev("Space"), false)).toBeNull();
    expect(acceleratorFromKeyboardEvent(ev("Enter"), false)).toBeNull();
  });

  it.each([
    "Comma",
    "Period",
    "Slash",
    "Minus",
    "Equal",
    "Semicolon",
    "Quote",
    "Backquote",
    "Backslash",
    "BracketLeft",
    "BracketRight",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Insert",
    "Delete",
    "Tab",
  ])("rejects a bare %s but accepts it with a modifier", (code) => {
    expect(acceleratorFromKeyboardEvent(ev(code), false)).toBeNull();
    expect(acceleratorFromKeyboardEvent(ev(code, { ctrlKey: true }), false)).toBe(
      `CommandOrControl+${code}`,
    );
  });

  it("still accepts every function key and PrintScreen bare", () => {
    expect(acceleratorFromKeyboardEvent(ev("F1"), false)).toBe("F1");
    expect(acceleratorFromKeyboardEvent(ev("F24"), false)).toBe("F24");
    expect(acceleratorFromKeyboardEvent(ev("PrintScreen"), false)).toBe("PrintScreen");
  });
});

describe("clearsShortcutRow", () => {
  function keyEv(key: string, mods: Partial<KeyEventLike> = {}) {
    return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods };
  }

  it("clears on a bare Backspace or Delete", () => {
    expect(clearsShortcutRow(keyEv("Backspace"))).toBe(true);
    expect(clearsShortcutRow(keyEv("Delete"))).toBe(true);
  });

  it.each(["ctrlKey", "metaKey", "altKey", "shiftKey"] as const)(
    "does not clear on Delete with %s held, so the chord records",
    (flag) => {
      expect(clearsShortcutRow(keyEv("Delete", { [flag]: true }))).toBe(false);
      expect(clearsShortcutRow(keyEv("Backspace", { [flag]: true }))).toBe(false);
    },
  );

  it("records Ctrl+Delete as a chord", () => {
    expect(clearsShortcutRow(keyEv("Delete", { ctrlKey: true }))).toBe(false);
    expect(acceleratorFromKeyboardEvent(ev("Delete", { ctrlKey: true }), false)).toBe(
      "CommandOrControl+Delete",
    );
  });

  it("does not clear on other keys", () => {
    expect(clearsShortcutRow(keyEv("a"))).toBe(false);
    expect(clearsShortcutRow(keyEv("Escape"))).toBe(false);
  });
});

describe("acceleratorKey", () => {
  it("collapses modifier order so the same chord compares equal", () => {
    expect(acceleratorKey("CommandOrControl+Alt+Shift+4", true)).toBe(
      acceleratorKey("CommandOrControl+Shift+Alt+4", true),
    );
  });

  it("collapses modifier aliases and key case", () => {
    expect(acceleratorKey("CmdOrCtrl+Option+w", true)).toBe(
      acceleratorKey("CommandOrControl+Alt+W", true),
    );
  });

  it("resolves CommandOrControl per platform", () => {
    // On macOS the primary modifier IS Command, so the two spellings are one
    // chord; on Windows CommandOrControl is Control, and they are two.
    expect(acceleratorKey("CommandOrControl+Shift+W", true)).toBe(
      acceleratorKey("Command+Shift+W", true),
    );
    expect(acceleratorKey("CommandOrControl+Shift+W", false)).not.toBe(
      acceleratorKey("Command+Shift+W", false),
    );
  });

  it("keeps genuinely different chords apart", () => {
    // Both directions: a missing modifier and an extra one.
    expect(acceleratorKey("CommandOrControl+Shift+W", true)).not.toBe(
      acceleratorKey("CommandOrControl+W", true),
    );
    expect(acceleratorKey("CommandOrControl+Shift+4", true)).not.toBe(
      acceleratorKey("CommandOrControl+Shift+Alt+4", true),
    );
    expect(acceleratorKey("CommandOrControl+Shift+W", true)).not.toBe(
      acceleratorKey("CommandOrControl+Shift+S", true),
    );
  });

  it("returns null for a string with no chord key", () => {
    expect(acceleratorKey("", true)).toBeNull();
    expect(acceleratorKey("CommandOrControl+Shift", true)).toBeNull();
  });
});
