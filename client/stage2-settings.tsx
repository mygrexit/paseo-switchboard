import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { setTokenRpc } from "../shared/rpc";
import { LISTENER_FIELDS, pageTexts, README_LINKS, setupView, THREAD_FACTS, threadTexts } from "./draft";
import { ListenerStatus } from "./listener-status";
import { useNav } from "./nav";
import { checklistOf } from "./overview";
import { latest } from "./reads";
import { DraftInput, SectionSaveCard, usePage } from "./save";
import { LearnMore, Prose, StatusPill } from "./visuals";

/** The token status as the form needs it, from the page's read. */
function useTokenStatus() {
  const { reads } = usePage();
  const read = reads.token;
  return {
    status: read.state === "read" ? read.value : null,
    error: read.state === "failed" ? read.error : null,
    refresh: reads.refresh,
  };
}

/**
 * The service token form. `hasInput` and `setHasInput` belong to the parent, so a typed token keeps the
 * listener setup open.
 */
function ServiceToken({
  token,
  hasInput,
  setHasInput,
}: {
  token: ReturnType<typeof useTokenStatus>;
  hasInput: boolean;
  setHasInput(hasInput: boolean): void;
}) {
  const setToken = useRpc(setTokenRpc);
  // The typed token lives in a ref, not in React state, and is dropped once sent.
  const typed = useRef("");
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh form (the setup was folded and opened again) has no typed token.
  useEffect(() => () => setHasInput(false), [setHasInput]);

  const onChange = useCallback(
    (text: string) => {
      typed.current = text;
      setHasInput(text.trim() !== "");
    },
    [setHasInput],
  );

  const save = useCallback(async () => {
    const value = typed.current;
    typed.current = "";
    setHasInput(false);
    setFormKey((k) => k + 1);
    setBusy(true);
    try {
      await setToken({ token: value });
      setError(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "The service token could not be stored");
    } finally {
      setBusy(false);
      token.refresh();
    }
  }, [setHasInput, setToken, token]);

  const { t: say } = useTranslation(pageTexts);
  const { theme } = usePage();
  const statusText =
    token.status === null
      ? "…"
      : !token.status.usable
        ? say("messages.tokenUnusable")
        : token.status.set
          ? say("messages.tokenSet")
          : say("messages.tokenNotSet");

  return (
    <SettingsSection title={say("messages.token")} info={say("messages.tokenInfo")}>
      <SettingsCard>
        <SettingsRow label={say("messages.token")} hint={statusText} error={token.error} />
        <Prose lines={[say("messages.tokenHelp")]} theme={theme} />
        <SettingsInput
          key={formKey}
          label={token.status?.set ? say("messages.tokenReplaceInput") : say("messages.tokenInput")}
          placeholder={say("messages.token")}
          secureTextEntry
          onChangeText={onChange}
          disabled={busy || token.status?.usable === false}
        />
        <SettingsAction
          label={token.status?.set ? say("messages.tokenReplace") : say("messages.tokenStore")}
          actionLabel={token.status?.set ? say("messages.tokenReplaceAction") : say("messages.tokenStoreAction")}
          disabled={busy || !hasInput}
          onPress={() => void save()}
        />
        {error ? <SettingsRow label={say("messages.tokenNotStored")} error={error} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/** The checklist's pill per item state; the word says it, the color only repeats it. */
const CHECK_PILLS = { done: "success", todo: "warning", checking: "muted", unknown: "muted" } as const;

/** The checklist's pill words. */
const CHECK_WORDS = { done: "checklist.done", todo: "checklist.todo", checking: "pill.checking", unknown: "checklist.unknown" } as const;

/** What messages between projects need (GLOSSARY "Messages checklist"), from the page's reads. */
function Checklist() {
  const page = usePage();
  const { t: say } = useTranslation(pageTexts);
  const items = checklistOf(page, say);
  return (
    <SettingsCard>
      <SettingsRow label={say("messages.checklistTitle")} />
      {items.map((item) => (
        <SettingsRow key={item.label} label={item.label} hint={item.hint === "" ? undefined : item.hint}>
          <StatusPill tone={CHECK_PILLS[item.state]} label={say(CHECK_WORDS[item.state])} theme={page.theme} />
        </SettingsRow>
      ))}
    </SettingsCard>
  );
}

/**
 * Messages between projects: what it does, for whom and what it needs; its switch and checklist; while on, the listener
 * setup, folded behind Show/Hide once it works (`setupView`) and open otherwise, and the service token.
 */
export function Stage2Settings() {
  const page = usePage();
  const { t: say } = useTranslation(pageTexts);
  // The listener read before stays while it is read again, so the setup does not unfold on every save.
  const listener = latest(page.reads.listener);
  const token = useTokenStatus();
  const [tokenTyped, setTokenTyped] = useState(false);
  const [shown, setShown] = useState(false);
  const state = {
    stage2Enabled: page.values.stage2Enabled,
    listening: listener?.state === "listening",
    tokenSet: token.status?.set === true,
    changed: page.changed,
    tokenTyped,
    shown,
  };
  const view = setupView(state);
  // Hide folds only a setup that works with nothing unsaved; Show is offered once it works.
  const foldable = setupView({ ...state, shown: false }) === "folded";

  return (
    <>
      <SettingsSection
        title={say("task.messages")}
        info={say("messages.info")}
        trailing={<ExternalLink href={README_LINKS.stage2}>README</ExternalLink>}
      >
        <SettingsCard>
          <Prose lines={[say("messages.short"), say("messages.needsShort")]} theme={page.theme} />
          <SettingsRow label={say("messages.guide")} hint={say("messages.guideHint")}>
            <ExternalLink href={README_LINKS.stage2}>{say("messages.guideLink")}</ExternalLink>
          </SettingsRow>
          <LearnMore theme={page.theme} more={say("messages.more")} less={say("messages.less")} open={!page.values.stage2Enabled}>
            <Prose key="what" lines={[say("messages.what"), say("messages.who"), say("messages.needs")]} theme={page.theme} />
          </LearnMore>
          <SettingsSwitch
            label={say("messages.switchLabel")}
            hint={say("messages.switchHint")}
            value={page.values.stage2Enabled}
            disabled={page.saving}
            onValueChange={(stage2Enabled) => void page.save((v) => ({ ...v, stage2Enabled }))}
          />
        </SettingsCard>
        {page.values.stage2Enabled ? <Checklist /> : null}
        {view !== "hidden" && state.listening && state.tokenSet ? (
          <SettingsCard>
            <SettingsAction
              label={say("messages.setup")}
              hint={foldable ? say("messages.setupHint") : say("messages.setupLocked")}
              actionLabel={view === "open" ? say("messages.hide") : say("messages.show")}
              disabled={!foldable}
              onPress={() => setShown(view !== "open")}
            />
          </SettingsCard>
        ) : null}
        {view === "open" ? (
          <>
            <ListenerStatus />
            <SettingsCard>
              <DraftInput
                field="listenAddress"
                label={say("messages.listenAddress")}
                hint={say("messages.listenAddressHint")}
                placeholder="for example 127.0.0.1"
              />
              <DraftInput field="listenPort" label={say("messages.listenPort")} placeholder="for example 8787" />
              <DraftInput
                field="agentAddress"
                label={say("messages.agentAddress")}
                hint={say("messages.agentAddressHint")}
                placeholder="http://<listen address>:<port>"
              />
            </SettingsCard>
            <SettingsCard>
              <DraftInput field="rateLimitPerHour" label={say("messages.rate")} hint={say("messages.rateHint")} placeholder="6" />
            </SettingsCard>
            <SectionSaveCard fields={LISTENER_FIELDS} />
          </>
        ) : null}
      </SettingsSection>
      {view === "open" ? <ServiceToken token={token} hasInput={tokenTyped} setHasInput={setTokenTyped} /> : null}
      {page.values.stage2Enabled ? <ThreadsLink /> : null}
    </>
  );
}

/** Where the threads are, with a button that opens their screen (GLOSSARY "Threads screen"). */
function ThreadsLink() {
  const nav = useNav();
  const { t } = useTranslation(threadTexts);
  return (
    <SettingsSection title={t("screen.notePart")}>
      <SettingsCard>
        <SettingsAction label={t("screen.title")} hint={t("screen.where", THREAD_FACTS)} actionLabel={t("screen.openAction")} onPress={nav.openThreads} />
      </SettingsCard>
    </SettingsSection>
  );
}

