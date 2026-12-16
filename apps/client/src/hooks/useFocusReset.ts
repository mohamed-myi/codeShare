import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

export function focusPageStart() {
  if (!document.activeElement || document.activeElement === document.body) {
    document.getElementById("page-start")?.focus();
  }
}

/** Preserve focus on surviving controls, e.g. the shared room header. */
export function useFocusReset() {
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current !== pathname) focusPageStart();
    previous.current = pathname;
  }, [pathname]);
}
