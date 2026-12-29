// The confirm/cancel protocol the four picker routes share: Escape cancels, a
// confirm in flight and a cancel in flight each block the other and themselves,
// and each is released again only if its own command fails.
import { onMount } from "svelte";

import type { Result } from "./commandResult";

type PickerCommand = Promise<Result<unknown, string>>;

type PickerSessionOptions<Args extends unknown[]> = {
  // Both run synchronously once the session is locked, so a route clears its
  // own highlight or drag there, before the command. Neither runs when the
  // session is already locked.
  onConfirm: (...args: Args) => PickerCommand;
  onCancel: () => PickerCommand;
};

// Call during component initialization: it owns the window's Escape listener.
export function usePickerSession<Args extends unknown[]>(options: PickerSessionOptions<Args>) {
  let inFlight = $state<"confirm" | "cancel" | null>(null);

  // On success Rust ends the session and closes the overlay, so the lock stays.
  // It is released when the command reports an error and when the IPC call
  // itself throws: in both cases the overlay may still be on screen, and it
  // would otherwise be wedged with no way to select or cancel.
  async function run(step: "confirm" | "cancel", command: () => PickerCommand) {
    if (inFlight !== null) return;
    inFlight = step;
    try {
      const result = await command();
      if (result.status === "error") inFlight = null;
    } catch {
      inFlight = null;
    }
  }

  const confirm = (...args: Args) => run("confirm", () => options.onConfirm(...args));
  const cancel = () => run("cancel", () => options.onCancel());

  onMount(() => {
    function handleKeydown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      void cancel();
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  });

  return {
    get confirming() {
      return inFlight === "confirm";
    },
    get locked() {
      return inFlight !== null;
    },
    confirm,
    cancel,
  };
}
