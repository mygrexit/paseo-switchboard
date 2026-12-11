import { useMemo } from "react";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import {
  deviceSettings,
  messagesChecklist,
  overviewTiles,
  pageTexts,
  pairRuleState,
  SETTINGS_TABS,
  type OverviewTile,
  type PageSay,
  type TaskState,
} from "./draft";
import { useNav } from "./nav";
import { knownListener, knownNotes } from "./pairs-settings";
import type { Reads } from "./reads";
import { usePage, type Page } from "./save";
import { Prose, Tile, type Tone } from "./visuals";

const TONES: Record<TaskState, Tone> = {
  off: "muted",
  working: "success",
  waiting: "muted",
  unfinished: "pending",
  doubt: "warning",
  problem: "danger",
  checking: "muted",
};

const ICONS: Record<OverviewTile["id"], string> = {
  runs: "CalendarClock",
  messages: "MessagesSquare",
  agentSchedules: "Bot",
  threads: "MessageCircle",
};

/** The messages checklist (GLOSSARY "Messages checklist") from the page's reads: the overview and the Messages tab share it. */
export function checklistOf(page: Pick<Page, "values" | "reads">, say: PageSay) {
  const { listener, pairNotes, token } = page.reads;
  return messagesChecklist(
    page.values,
    {
      listener: knownListener(listener),
      token: token.state === "read" ? { state: "read", value: token.value.set } : { state: token.state },
      pairs: page.values.pairs.map((rule) => pairRuleState(page.values, rule, knownListener(listener), knownNotes(pairNotes, rule))),
    },
    say,
  );
}

/** How many pair rules have a note, as the overview needs it. */
function brokenRules(reads: Reads) {
  const notes = reads.pairNotes;
  if (notes.state !== "read") return notes.state === "reading" ? { state: "reading" as const } : { state: "failed" as const };
  return { state: "read" as const, value: notes.value.filter((rule) => rule.notes.length > 0).length };
}

/** The welcome, once per device until hidden (GLOSSARY "Overview"). */
function Intro() {
  const { theme } = usePage();
  const { t: say } = useTranslation(pageTexts);
  const device = useSettings(deviceSettings);
  if (device.status !== "ready" || device.values.introDone) return null;
  return (
    <SettingsCard>
      <Prose title={say("intro.title")} lines={[say("intro.text")]} theme={theme} />
      <SettingsAction
        label={say("intro.label")}
        actionLabel={say("intro.done")}
        disabled={device.saving}
        onPress={() => void device.save({ ...device.values, introDone: true }, device.revision)}
      />
    </SettingsCard>
  );
}

/**
 * The overview tab (GLOSSARY "Overview"): the welcome, then one tile per task (and the threads while messages are on),
 * each a pill and one short line, pressed to open where it is set; and Refresh.
 */
export function Overview() {
  const page = usePage();
  const nav = useNav();
  const { t: say } = useTranslation(pageTexts);
  const { values, reads, theme } = page;
  const tiles = useMemo(
    () =>
      overviewTiles(
        values,
        {
          schedules: reads.schedules,
          checklist: values.stage2Enabled ? checklistOf(page, say) : [],
          brokenRules: brokenRules(reads),
          listener: knownListener(reads.listener),
          threads: reads.threads,
        },
        new Date(),
        say,
      ),
    [page, reads, say, values],
  );
  return (
    <>
      <Intro />
      <SettingsSection title={say("overview.title")}>
        <View style={{ gap: 8 }}>
          {tiles.map((tile) => (
            <Tile
              key={tile.id}
              theme={theme}
              icon={ICONS[tile.id]}
              title={tile.title}
              line={tile.line}
              tone={TONES[tile.status]}
              pill={say(`pill.${tile.status}`)}
              hint={tile.target === "threads" ? say("tile.opensThreads") : say("tile.opensTab", { tab: say(SETTINGS_TABS.find((tab) => tab.id === tile.target)!.title) })}
              onPress={() => (tile.target === "threads" ? nav.openThreads() : nav.openTab(tile.target))}
            />
          ))}
        </View>
        <SettingsCard>
          <SettingsAction label={say("overview.readAgain")} actionLabel={say("overview.refresh")} onPress={reads.refresh} />
        </SettingsCard>
      </SettingsSection>
    </>
  );
}
