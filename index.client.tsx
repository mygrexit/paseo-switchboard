import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { pageTexts, SCHEDULE_PUSH_TAB, SETTINGS_TABS, threadTexts, type TabId } from "./client/draft";
import { NavProvider, type Nav } from "./client/nav";
import { MessagesTab, OverviewTab, ProjectsTab, SchedulesTab } from "./client/settings-screen";
import { ThreadsSidebarRow } from "./client/threads-entry";
import { THREADS_ICON, THREADS_SCREEN, ThreadsScreen } from "./client/threads-screen";

const TAB_SCREENS: Record<TabId, (props: PluginSurfaceProps) => React.JSX.Element> = {
  settings: OverviewTab,
  schedules: SchedulesTab,
  messages: MessagesTab,
  projects: ProjectsTab,
};

export default function contribute(client: PluginClientContext) {
  // Paseo gives settings screens no navigation, so the tabs get the client's (GLOSSARY "Settings tabs").
  const nav: Nav = {
    openTab: (id) => client.openSettings(id),
    openThreads: () => client.openScreen({ screenId: THREADS_SCREEN }),
  };
  const removeTabs = SETTINGS_TABS.map(({ id, title, icon }) => {
    const Screen = TAB_SCREENS[id];
    return client.addSettingsScreen({
      id,
      title: pageTexts.message(title),
      icon,
      Component: (props: PluginSurfaceProps) => (
        <NavProvider value={nav}>
          <Screen {...props} />
        </NavProvider>
      ),
    });
  });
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
  // The push about a schedule an agent created opens the schedules tab; no declarative target can.
  // Any other push (a report run's) throws here, so Paseo falls back to its declarative target.
  const removeHandler = client.onNotificationOpen(({ event, openSettings }) => {
    if (event.data?.kind !== "agent-schedule") throw new Error("not a Switchboard schedule push");
    openSettings(SCHEDULE_PUSH_TAB);
  });
  return () => {
    removeHandler();
    removeCommand();
    removeRow();
    removeThreads();
    for (const remove of removeTabs) remove();
  };
}
