import { useSettings, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { settingsDefinition } from "../shared/settings";
import { THREADS_SCREEN } from "./threads-screen";

/**
 * The sidebar footer row that opens the threads screen, labelled with the item's registered title, shown while
 * stage 2 is on (GLOSSARY "Threads screen").
 */
export function ThreadsSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const settings = useSettings(settingsDefinition);
  if (settings.status !== "ready" || !settings.values.stage2Enabled) return null;
  return <SidebarRow icon="Radio" active={currentScreen?.screenId === THREADS_SCREEN} onPress={() => openScreen({ screenId: THREADS_SCREEN })} />;
}
