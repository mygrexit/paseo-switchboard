import { createContext, useContext } from "react";
import type { TabId } from "./draft";

/**
 * Where a settings tab can send the owner. Paseo gives settings screens no navigation of their own, so the client's
 * `openSettings` and `openScreen` come from registration (`index.client.tsx`). `openTab` pushes the tab as a new page;
 * Back returns.
 */
export interface Nav {
  openTab(id: TabId): void;
  openThreads(): void;
}

const NavContext = createContext<Nav | null>(null);

export const NavProvider = NavContext.Provider;

/** The navigation of the tab this is drawn in. */
export function useNav(): Nav {
  const nav = useContext(NavContext);
  if (nav === null) throw new Error("useNav outside a settings tab");
  return nav;
}
