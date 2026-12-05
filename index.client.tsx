import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SettingsScreen } from "./client/settings-screen";

const SETTINGS_SCREEN = "settings";

export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addSettingsScreen({ id: SETTINGS_SCREEN, title: "Switchboard", icon: "Radio", Component: SettingsScreen });
  // The push about a schedule an agent created opens the settings screen; no declarative target can.
  // Any other push (a report run's) throws here, so Paseo falls back to its declarative target.
  const removeHandler = client.onNotificationOpen(({ event, openSettings }) => {
    if (event.data?.kind !== "agent-schedule") throw new Error("not a Switchboard schedule push");
    openSettings(SETTINGS_SCREEN);
  });
  return () => {
    removeHandler();
    removeScreen();
  };
}
