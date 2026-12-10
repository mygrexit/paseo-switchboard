import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { THREADS_ICON, THREADS_SCREEN } from "./threads-screen";

/**
 * The sidebar footer row that opens the threads screen, labelled with the item's registered title (GLOSSARY "Threads
 * screen"). Always registered: a row that renders nothing still leaves an empty footer block in Paseo 0.18.2, and the
 * owner can hide it in Paseo's sidebar settings.
 */
export function ThreadsSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon={THREADS_ICON}
      active={currentScreen?.screenId === THREADS_SCREEN}
      onPress={() => openScreen({ screenId: THREADS_SCREEN })}
    />
  );
}
