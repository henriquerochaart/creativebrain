"use client";

/**
 * Where the person has been inside the app in this tab, kept as a stack of paths. A back control
 * uses it to go back through history when there is somewhere to go back to, instead of pushing its
 * parent as a new page. `document.referrer` cannot tell: it never changes on client navigation and
 * is empty in a Home Screen app.
 *
 * Pushed on every path change, popped when the browser goes back (popstate). A full reload starts
 * the stack again, and the controls fall back to their links.
 */
const stack: string[] = [];
let popped = false;
let listening = false;

export function trackPath(path: string): void {
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("popstate", () => (popped = true));
    listening = true;
  }
  const top = stack[stack.length - 1];
  if (top === path) return;
  if (!stack.length) {
    stack.push(path);
    return;
  }
  if (popped) {
    popped = false;
    if (stack.length > 1 && stack[stack.length - 2] === path) stack.pop();
    else stack.splice(0, stack.length, path);
    return;
  }
  stack.push(path);
}

/** The page before this one in the app, or null when this tab started here. */
export function previousPath(): string | null {
  return stack.length > 1 ? stack[stack.length - 2] : null;
}

/** For tests. */
export function resetPaths(): void {
  stack.splice(0);
  popped = false;
}
