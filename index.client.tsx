import type { PluginClientContext } from "@getpaseo/plugin/client";
import { threadTexts } from "./client/draft";
import { SettingsScreen } from "./client/settings-screen";
import { ThreadsSidebarRow } from "./client/threads-entry";
import { THREADS_ICON, THREADS_SCREEN, ThreadsScreen } from "./client/threads-screen";

const SETTINGS_SCREEN = "settings";

export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addSettingsScreen({ id: SETTINGS_SCREEN, title: "Switchboard", icon: "Radio", Component: SettingsScreen });
  // The threads screen, opened from a row in the sidebar's footer and from the command center
  // (GLOSSARY "Threads screen").
  const title = threadTexts.message("screen.title");
  const removeThreads = client.addScreen({ id: THREADS_SCREEN, title, Component: ThreadsScreen });
  const removeRow = client.addSidebarFooterItem({ id: THREADS_SCREEN, title, Component: ThreadsSidebarRow });
  const removeCommand = client.addCommandCenterItem({
    id: THREADS_SCREEN,
    context: "global",
    title,
    icon: THREADS_ICON,
    keywords: ["switchboard", "threads", "messages"],
    onSelect: ({ openScreen }) => openScreen({ screenId: THREADS_SCREEN }),
  });
  // The push about a schedule an agent created opens the settings screen; no declarative target can.
  // Any other push (a report run's) throws here, so Paseo falls back to its declarative target.
  const removeHandler = client.onNotificationOpen(({ event, openSettings }) => {
    if (event.data?.kind !== "agent-schedule") throw new Error("not a Switchboard schedule push");
    openSettings(SETTINGS_SCREEN);
  });
  return () => {
    removeHandler();
    removeCommand();
    removeRow();
    removeThreads();
    removeScreen();
  };
}
