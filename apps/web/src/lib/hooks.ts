import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * Returns `value` after it has been stable for `delayMs`. Used to turn
 * keystroke-driven inputs into debounced query keys so each keystroke does
 * not start its own server request.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

function subscribeToVisibility(onStoreChange: () => void): () => void {
  const onVisibilityChange = () => onStoreChange();
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onVisibilityChange);
  window.addEventListener("blur", onVisibilityChange);
  return () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("focus", onVisibilityChange);
    window.removeEventListener("blur", onVisibilityChange);
  };
}

function isTabFocused(): boolean {
  return !document.hidden && document.hasFocus();
}

/**
 * True while the browser tab is visible and focused. Used to gate polling
 * intervals so backgrounded tabs do not keep hitting the server.
 */
export function useIsTabFocused(): boolean {
  return useSyncExternalStore(subscribeToVisibility, isTabFocused, () => true);
}
