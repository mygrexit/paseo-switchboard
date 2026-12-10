import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { setTokenRpc, tokenStatusRpc } from "../shared/rpc";
import { LISTENER_FIELDS, README_LINKS, setupView, stage3State } from "./draft";
import { ListenerStatus } from "./listener-status";
import { latest } from "./reads";
import { ProjectsSettings } from "./projects-settings";
import { DraftInput, SectionSaveCard, usePage } from "./save";

const STAGE2_INFO =
  "While on, every agent started gets its own badge, and Switchboard listens on the address and port below. " +
  "Agents reach it only through Agent Vault, which adds the service token. The listener speaks plain HTTP: the " +
  "way from Agent Vault's proxy to it must stay on this host or inside an encrypted tunnel. Agents already open " +
  "when it is switched on get their badge only when Paseo opens them again.";

const STAGE2_SENTENCE = "Agents message agents of other projects and get replies, only under the pairs you allow.";

const STAGE3_SENTENCE =
  "Agents create schedules for their own project, within the rules you set per project; it needs stage 2.";

const SETUP_HINT = "Listen address, listen port, address for agents, service token and requests per hour.";

const AGENT_ADDRESS_HINT =
  "The address agents send their requests to through Agent Vault, as Switchboard tells them. Empty means the " +
  "listen address and port; set it when Agent Vault reaches the listener under another address.";

const ADDRESS_HINT =
  "The IP address of one interface on this host, where Agent Vault reaches the plugin. Not 0.0.0.0 or ::. " +
  "Requests arrive as plain HTTP with the service token and the agent's badge: use 127.0.0.1 when Agent Vault's " +
  "proxy runs on this host, otherwise the address of an encrypted tunnel (for example WireGuard or Tailscale), " +
  "never an address on a shared network.";

const RATE_HINT =
  "Requests one project's agents may make within any hour, refused ones included; 6 by default. " +
  "Further requests get 429. A restart of the plugin starts counting anew.";

const TOKEN_INFO =
  "The token the shared Infisical service attaches to every request. Only its SHA-256 hash is stored, in the " +
  "plugin's private folder on this host; it is never shown again.";

/** Whether a service token is set, or an error text. */
function useTokenStatus() {
  const fetchStatus = useRpc(tokenStatusRpc);
  const [status, setStatus] = useState<{ set: boolean; usable: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    fetchStatus({}).then(
      (result) => {
        if (!current) return;
        setStatus(result);
        setError(null);
      },
      (e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : "The token status could not be read");
      },
    );
    return () => {
      current = false;
    };
  }, [fetchStatus, round]);
  const refresh = useCallback(() => setRound((r) => r + 1), []);
  return { status, error, refresh };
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

  const statusText =
    token.status === null ? "…" : !token.status.usable ? "The private folder cannot be used" : token.status.set ? "Set" : "Not set";

  return (
    <SettingsSection title="Service token" info={TOKEN_INFO}>
      <SettingsCard>
        <SettingsRow label="Service token" hint={statusText} error={token.error} />
        <SettingsInput
          key={formKey}
          label={token.status?.set ? "Replace the token" : "Token"}
          placeholder="Service token"
          secureTextEntry
          onChangeText={onChange}
          disabled={busy || token.status?.usable === false}
        />
        <SettingsAction
          label={token.status?.set ? "Replace the stored token" : "Store the token"}
          actionLabel={token.status?.set ? "Replace" : "Set"}
          disabled={busy || !hasInput}
          onPress={() => void save()}
        />
        {error ? <SettingsRow label="Not stored" error={error} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/**
 * Stage 2 in one row while off. While on, the listener setup, folded behind Show/Hide once it works
 * (`setupView`) and open otherwise; open, it starts with the listener status line, which the Status
 * section at the top also shows.
 */
export function Stage2Settings() {
  const page = usePage();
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
        title="Messages between projects"
        info={STAGE2_INFO}
        trailing={<ExternalLink href={README_LINKS.stage2}>README</ExternalLink>}
      >
        <SettingsCard>
          <SettingsSwitch
            label="Stage 2"
            hint={STAGE2_SENTENCE}
            value={page.values.stage2Enabled}
            disabled={page.saving}
            onValueChange={(stage2Enabled) => void page.save((v) => ({ ...v, stage2Enabled }))}
          />
        </SettingsCard>
        {view !== "hidden" && state.listening && state.tokenSet ? (
          <SettingsCard>
            <SettingsAction
              label="Listener setup"
              hint={foldable ? SETUP_HINT : "Save or discard your changes before you hide them."}
              actionLabel={view === "open" ? "Hide" : "Show"}
              disabled={!foldable}
              onPress={() => setShown(view !== "open")}
            />
          </SettingsCard>
        ) : null}
        {view === "open" ? (
          <>
            <ListenerStatus />
            <SettingsCard>
              <DraftInput field="listenAddress" label="Listen address" hint={ADDRESS_HINT} placeholder="for example 100.64.0.1" />
              <DraftInput field="listenPort" label="Listen port" placeholder="for example 8787" />
              <DraftInput field="agentAddress" label="Address for agents" hint={AGENT_ADDRESS_HINT} placeholder="http://<listen address>:<port>" />
            </SettingsCard>
            <SettingsCard>
              <DraftInput field="rateLimitPerHour" label="Requests per hour" hint={RATE_HINT} placeholder="6" />
            </SettingsCard>
            <SectionSaveCard fields={LISTENER_FIELDS} />
          </>
        ) : null}
      </SettingsSection>
      {view === "open" ? <ServiceToken token={token} hasInput={tokenTyped} setHasInput={setTokenTyped} /> : null}
      <Stage3Row />
      <ProjectsSettings />
    </>
  );
}

/** Stage 3 in one row: whether it is on and in how many projects. No switch; the switches are per project. */
function Stage3Row() {
  const page = usePage();
  const textStyle = useMemo(() => ({ color: page.theme.colors.foregroundMuted }), [page.theme]);
  return (
    <SettingsSection
      title="Schedules created by agents"
      trailing={<ExternalLink href={README_LINKS.stage3}>README</ExternalLink>}
    >
      <SettingsCard>
        <SettingsRow label="Stage 3" hint={STAGE3_SENTENCE}>
          <Text style={textStyle}>{stage3State(page.values)}</Text>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
