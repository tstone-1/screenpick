import { describe, expect, it } from "vitest";
import { errorText } from "./errorText.ts";

describe("errorText", () => {
  it("uses an Error's message", () => {
    expect(errorText(new Error("disk full"), "Export failed.")).toBe("disk full");
  });

  it("uses a rejected string", () => {
    expect(errorText("permission denied", "Export failed.")).toBe("permission denied");
  });

  it("uses the message of a serialized error object instead of [object Object]", () => {
    expect(errorText({ kind: "io", message: "path not found" }, "Export failed.")).toBe(
      "path not found",
    );
  });

  it("falls back for empty or unusable values", () => {
    for (const value of [undefined, null, "", new Error(""), { code: 5 }, { message: 7 }, 42]) {
      expect(errorText(value, "Export failed.")).toBe("Export failed.");
    }
  });
});
