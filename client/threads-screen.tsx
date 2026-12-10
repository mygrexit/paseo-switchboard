import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Loading, ScrollView, SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { threadsRpc, type ThreadRow } from "../shared/rpc";
import { THREAD_FACTS, threadGroups, threadLegend, threadTexts, threadView, type ThreadSay } from "./draft";
import { StatusPill } from "./visuals";

/** The screen's ID: the sidebar row and the command center entry open it. */
export const THREADS_SCREEN = "threads";

/** The Lucide icon of the screen's entries. */
export const THREADS_ICON = "Radio";

type Threads = { state: "reading" } | { state: "read"; rows: ThreadRow[] } | { state: "failed"; error: string };

/** The threads of the last 7 days, read on mount and on `refresh`. A failed read shows no rows. */
function useThreads(): { threads: Threads; refresh(): void } {
  const fetchThreads = useRpc(threadsRpc);
  const [threads, setThreads] = useState<Threads>({ state: "reading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchThreads({}).then(
      (result) => {
        if (current) setThreads({ state: "read", rows: result.threads });
      },
      (e: unknown) => {
        if (current) setThreads({ state: "failed", error: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      current = false;
    };
  }, [fetchThreads, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { threads, refresh };
}

/** One thread: title, projects, hint and the state's pill; where the app offers it, a press opens its agent. */
function ThreadItem({ row, now, say, theme, navigation }: { row: ThreadRow; now: Date; say: ThreadSay } & Pick<PluginScreenProps, "theme" | "navigation">) {
  const view = threadView(row, now, say);
  const item = (
    <SettingsRow label={view.heading} hint={`${view.route} · ${view.hint}`}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <StatusPill tone={view.pill.tone} label={view.pill.label} theme={theme} />
        {navigation ? <Icon name="ChevronRight" size={16} color={theme.colors.foregroundMuted} /> : null}
      </View>
    </SettingsRow>
  );
  if (!navigation) return item;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={say("screen.openChat", { title: view.heading })}
      onPress={() => navigation.openAgent({ agentId: row.agentId })}
    >
      {item}
    </Pressable>
  );
}

/** The threads screen (GLOSSARY "Threads screen"): open threads, then the finished ones behind a toggle. */
export function ThreadsScreen({ theme, navigation }: PluginScreenProps) {
  const { t: say } = useTranslation(threadTexts);
  const { threads, refresh } = useThreads();
  const [showFinished, setShowFinished] = useState(false);
  if (threads.state === "reading") return <Loading />;
  const now = new Date();
  const groups = threadGroups(threads.state === "read" ? threads.rows : []);
  const renderRow = (row: ThreadRow) => <ThreadItem key={row.agentId} row={row} now={now} say={say} theme={theme} navigation={navigation} />;
  const none = threads.state === "read" && threads.rows.length === 0;
  return (
    <ScrollView contentContainerStyle={{ padding: 16 }}>
      <SettingsSection title={say("about.title")}>
        <SettingsCard>
          <SettingsRow label={say("about.what", THREAD_FACTS)} />
          <SettingsRow label={say("about.when", THREAD_FACTS)} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={say("screen.open")}>
        <SettingsCard>
          {threads.state === "failed" ? <SettingsRow label={say("screen.unread")} error={threads.error} /> : null}
          {none ? <SettingsRow label={say("about.none", THREAD_FACTS)} /> : null}
          {threads.state === "read" && !none && groups.open.length === 0 ? <SettingsRow label={say("screen.noneOpen", THREAD_FACTS)} /> : null}
          {groups.open.map(renderRow)}
          <SettingsAction label={say("screen.readAgain")} actionLabel={say("screen.refresh")} onPress={refresh} />
        </SettingsCard>
      </SettingsSection>
      {groups.finished.length > 0 ? (
        <SettingsSection title={say("screen.finished", { count: groups.finished.length })}>
          <SettingsCard>
            <SettingsAction
              label={say("screen.finished", { count: groups.finished.length })}
              actionLabel={showFinished ? say("screen.hide") : say("screen.show")}
              onPress={() => setShowFinished((shown) => !shown)}
            />
            {showFinished ? groups.finished.map(renderRow) : null}
          </SettingsCard>
        </SettingsSection>
      ) : null}
      <SettingsSection title={say("about.legend")}>
        <SettingsCard>
          {threadLegend(say).map((entry) => (
            <SettingsRow key={entry.label} label={entry.meaning}>
              <StatusPill tone={entry.tone} label={entry.label} theme={theme} />
            </SettingsRow>
          ))}
          <SettingsRow label={say("about.senders")} />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
