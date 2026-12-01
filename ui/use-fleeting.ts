import { useCallback, useEffect, useState } from "react";

/** A value that clears itself `ms` after it was last set, to the same value or
 * another, or after `holding` last turned false. */
export function useFleeting<T>(ms: number, holding = false): [T | undefined, (value: T) => void] {
  const [held, setHeld] = useState<{ readonly value: T }>();
  useEffect(() => {
    if (!held || holding) return;
    const timer = setTimeout(() => setHeld(undefined), ms);
    return () => clearTimeout(timer);
  }, [held, ms, holding]);
  return [held?.value, useCallback((value: T) => setHeld({ value }), [])];
}
