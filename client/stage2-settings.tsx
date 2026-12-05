import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc, type SettingsState } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { setTokenRpc, tokenStatusRpc } from "../shared/rpc";
import { RATE_LIMIT_MAX, settingsDefinition, type Settings } from "../shared/settings";
import { AgentSchedulesSettings } from "./agent-schedules-settings";
import { ListenerStatus } from "./listener-status";
import { PairsSettings } from "./pairs-settings";

type Ready = Extract<SettingsState<typeof settingsDefinition.schema>, { status: "ready" }>;

const STAGE2_INFO =
  "While on, every agent started gets its own badge, and Switchboard listens on the address and port below. " +
  "Agents reach it only through Agent Vault, which adds the service token. Agents already open when it is " +
  "switched on get their badge only when Paseo opens them again.";

const ADDRESS_HINT =
  "The IP address of one interface on this host, where Agent Vault reaches the plugin. Not 0.0.0.0 or ::.";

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

function ServiceToken() {
  const token = useTokenStatus();
  const setToken = useRpc(setTokenRpc);
  // The typed token lives in a ref, not in React state, and is dropped once sent.
  const typed = useRef("");
  const [hasInput, setHasInput] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onChange = useCallback((text: string) => {
    typed.current = text;
    setHasInput(text.trim() !== "");
  }, []);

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
  }, [setToken, token]);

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

export function Stage2Settings({ settings }: { settings: Ready }) {
  const values = settings.values;
  const [address, setAddress] = useState(values.listenAddress ?? "");
  const [port, setPort] = useState(values.listenPort === null ? "" : String(values.listenPort));
  const [formError, setFormError] = useState<string | null>(null);

  const saveValues = useCallback(
    async (next: Settings) => {
      if (!(await settings.save(next, settings.revision))) await settings.reload();
    },
    [settings],
  );

  const saveTarget = useCallback(() => {
    const trimmed = port.trim();
    const parsed = trimmed === "" ? null : Number(trimmed);
    if (parsed !== null && (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535)) {
      setFormError("The port is a whole number from 1 to 65535.");
      return;
    }
    setFormError(null);
    const listenAddress = address.trim() === "" ? null : address.trim();
    void saveValues({ ...values, listenAddress, listenPort: parsed });
  }, [address, port, saveValues, values]);

  const [rate, setRate] = useState(String(values.rateLimitPerHour));
  const [rateError, setRateError] = useState<string | null>(null);
  const saveRate = useCallback(() => {
    const parsed = Number(rate.trim());
    if (rate.trim() === "" || !Number.isInteger(parsed) || parsed < 1 || parsed > RATE_LIMIT_MAX) {
      setRateError(`The limit is a whole number from 1 to ${RATE_LIMIT_MAX}.`);
      return;
    }
    setRateError(null);
    void saveValues({ ...values, rateLimitPerHour: parsed });
  }, [rate, saveValues, values]);

  return (
    <>
      <SettingsSection title="Messages between projects" info={STAGE2_INFO}>
        <SettingsCard>
          <SettingsSwitch
            label="Stage 2"
            hint="Badges for agents and the listener. Off by default."
            value={values.stage2Enabled}
            disabled={settings.saving}
            onValueChange={(stage2Enabled) => void saveValues({ ...values, stage2Enabled })}
          />
          <SettingsInput
            label="Listen address"
            hint={ADDRESS_HINT}
            placeholder="for example 100.64.0.1"
            initialValue={values.listenAddress ?? ""}
            onChangeText={setAddress}
            disabled={settings.saving}
          />
          <SettingsInput
            label="Listen port"
            placeholder="for example 8787"
            initialValue={values.listenPort === null ? "" : String(values.listenPort)}
            onChangeText={setPort}
            disabled={settings.saving}
          />
          <SettingsAction label="Use this address and port" actionLabel="Save" disabled={settings.saving} onPress={saveTarget} />
          {formError ? <SettingsRow label="Not saved" error={formError} /> : null}
        </SettingsCard>
        <ListenerStatus revision={settings.revision} />
        <SettingsCard>
          <SettingsInput
            label="Requests per hour"
            hint={RATE_HINT}
            placeholder="6"
            initialValue={String(values.rateLimitPerHour)}
            onChangeText={setRate}
            disabled={settings.saving}
          />
          <SettingsAction label="Use this limit" actionLabel="Save" disabled={settings.saving} onPress={saveRate} />
          {rateError ? <SettingsRow label="Not saved" error={rateError} /> : null}
        </SettingsCard>
      </SettingsSection>
      <ServiceToken />
      <PairsSettings settings={settings} />
      <AgentSchedulesSettings settings={settings} />
    </>
  );
}
