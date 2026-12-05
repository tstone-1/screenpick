// User-facing text for a caught failure value. Tauri commands and plugins
// reject with an Error, a plain string, or a serialized object such as
// `{ message }`; `String(value)` turns the last one into "[object Object]".
export function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message || fallback;
  if (typeof error === "string") return error || fallback;
  if (typeof error === "object" && error !== null && "message" in error) {
    const { message } = error;
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}
