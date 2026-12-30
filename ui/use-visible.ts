// Whether a part of the window is seen, for work only a person looking needs.
import { useWindowInSight } from "@matter/ui";
import { useEffect, useState } from "react";

/** Whether `element` shows: in a window the person can see (Matter says so),
 * and in view on its page. Until the second is known it is `first`; without a
 * way to tell it, it is in view. */
export function useVisible(element: Element | null, first = true): boolean {
  const [inView, setInView] = useState(first || typeof IntersectionObserver === "undefined");
  const windowInSight = useWindowInSight();
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const last = entries.at(-1);
      if (last) setInView(last.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return inView && windowInSight;
}
