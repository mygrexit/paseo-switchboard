# Paseo facts

What Switchboard and its fakes (`test/harness.ts`, `test/fake-paseo.ts`) rely on in Paseo, each with its source
and whether it was checked on the VM. Tests run only against the fakes, so a fact that is wrong here lets a bug
pass every test (#82). The infrastructure agent's check on the VM works through the facts marked **open**.

- **Version.** The plugin builds against `@getpaseo/plugin` 0.21.0 and still requires Paseo 0.18.2 or later
  (`paseo-plugin.json`); the VM runs Paseo 0.18.2 until the owner's infrastructure raises it. Every source below
  is 0.18.2 unless it says otherwise. For the step to 0.20.3, each fact was read again in 0.20.3: it holds there
  unless the fact names what 0.20.3 does differently. For the step to 0.21.0, the upstream watch compared the
  surface from 0.20.3 to 0.21.0 (#33): the facts hold there unless they name what 0.21.0 does differently. The
  sources are in the main checkout's `tmp/ref/` (git-ignored, see its README): `paseo-0.18.2/` is tag `v0.18.2`
  of `getpaseo/paseo`, `paseo-0.20.3/` is tag `v0.20.3`, `paseo-0.21.0/` is tag `v0.21.0`, and `paseo/` is
  0.19.1.
- **Paths.** `S/` = `packages/server/src/server/`, `CLI/` = `packages/cli/src/commands/schedule/`,
  `P/` = `packages/protocol/src/`, `NM/` = `node_modules/@getpaseo/` (the installed packages; line numbers
  were read in 0.20.3).
- **VM.** "checked" says how and where. "open" is still to be checked. "not needed" means the plugin does not
  depend on the answer.
- **A fake behaviour that a blocker test relies on** names its source in the fake's doc comment. Before you change
  such a behaviour, read the source and update this file in the same pull request.
- **The upstream watch** (`.claude/skills/upstream-watch/`) checks each new Paseo release against these facts. A
  fact added, changed or dropped here is checked against its surface list and `collect.sh` in the same pull request.

## Plugin runtime

- **`agent.turn.after`.** The payload is `{ agent, turnId, outcome }`. The outcome is `completed`, `failed`
  (`error: { message, code? }`) or `canceled` (`reason`). The agent has `id`, `workspaceId`, `parentAgentId` (from
  the label `paseo.parent-agent-id`), `provider`, `cwd`, `title`, `background` and `metadata`, but no labels and no
  answer. The hook fires on turn completed, failed and canceled. It does not fire for internal agents. On the wire
  the payload also carries `timeline: []`. The hook has `waits: false`, but the daemon still sends it as a request
  with the 30 s limit and only logs a failure. Source: `S/plugins/lifecycle/index.ts:243-289`,
  `NM/plugin/dist/server/lifecycle.d.ts`, `S/plugins/runtime.ts:1918`. VM: checked (#12, runs tidied up).
- **An agent is idle when its turn's end is reported.** Paseo sets the agent's lifecycle (the snapshot's `status`)
  to `idle` before it sends `agent.turn.after`; it stays `running` only while a replacement is pending and is
  `error` after a terminal error. An agent read again after the hook that is `running` has begun a next turn.
  Source: `S/agent/agent-manager.ts:5623-5648` with `finalizeForegroundTurn` (`:3815-3832`), for a turn the agent
  starts on its own `onStreamTurnCompleted` (`:5949-5957`); 0.20.3
  `S/agent/agent-manager.ts:7210-7243` (`finalizeStreamTurn` before `dispatchStream`). VM: open. Fake: `refresh`
  reports `running` only while a test sets it.
- **One Paseo API object per plugin process.** It is created with `createPaseoApi(daemonClient)` before
  `contribute` runs, and reconnects on its own. The same object goes to every hook and RPC. Before it exists, both
  fail with "Plugin Paseo API is unavailable". Source: `S/plugins/plugin-process.ts:580-599`, `:963`, `:990`.
  VM: checked (#12).
- **Shutdown.** The plugin process starts disposing the API, closes the hooks, awaits the plugin's cleanup,
  awaits the dispose, then closes the daemon client. `contribute` must return its cleanup synchronously. The
  daemon sends SIGTERM 2 s after `shutdown` and SIGKILL 2 s later. A reload stops the process and starts a new one,
  so everything kept in memory starts empty. Source: `S/plugins/plugin-process.ts:643-686`,
  `S/plugins/runtime.ts:110`. VM: not needed.
- **Plugin requests time out after 30 s on the daemon side.** This covers hooks and RPCs; agent tool calls get
  10 minutes. Source: `S/plugins/runtime.ts:72`, `:369-375`. VM: open (the owner delete finishes within it).
- **RPC errors.** The plugin sends the error's message (`describeError`), and the app gets
  `Request failed: <message>`. This is why error texts carry no secret. Source: `S/plugins/plugin-process.ts:58-60`,
  `S/session.ts:2593`. VM: not needed.
- **`agent.open.before`.** A plugin may change only `env`, `tools`, `mcpServers`, `appendSystemPrompt` and `wrap`,
  and the request it returns must have no other keys (`.strict()`). Plugins run in plugin-ID order. A throw fails
  the open. Paseo then sets `PASEO_AGENT_ID`, `PASEO_AGENT_CWD` and `PASEO_WORKSPACE_ID` over the env. After a
  plugin reload, an open is run again (reason `refresh`) only at the session's next prompt or tool call. Source:
  `S/plugins/lifecycle/index.ts:111-131`, `:304-354`, `S/plugins/session-attachments.ts:84-103`,
  `S/agent/agent-manager.ts:811-826`. VM: checked (#12, badge only in project containers); open: agents already
  open when stage 2 is switched on get no badge until Paseo opens them again.

  0.21.0 drops unknown keys of the result with a warning instead (`.strip()`); only an unknown key that names a
  launch control still fails the open. The request also carries `capabilities` (`tools`, `disabledTools`,
  `appendSystemPrompt`, `mcpServers`), read-only and frozen: a result that changes them fails the open, one
  without them keeps them. Switchboard returns the request it got with the badge and its text added, so it passes
  both versions. Source: 0.21.0 `S/plugins/lifecycle/index.ts:113-154`, `:198-238`, `:390-480`. Fake:
  `checkOpenResult` in `test/harness.ts` checks a request without `capabilities` as 0.18.2 and one with them as
  0.21.0.
- **`appendSystemPrompt` from `agent.open.before`.** A list of texts; Paseo joins the daemon's text and every
  plugin's, in plugin order, after the agent's own prompt. It is used only for an interactive open, is not saved in
  the agent's config, and reaches the provider at each open: Claude as an appended system prompt, Codex as developer
  instructions. With Codex older than 0.121.0 the open of a new thread fails ("Update Codex to 0.121.0 or newer");
  from 0.121.0 Paseo adds a snapshot of changed instructions to an existing thread. The ACP adapter drops them.
  Source: `S/agent/agent-manager.ts:6818-6854`, `:7032-7036`, `S/agent/system-prompt.ts`,
  `S/agent/providers/claude/agent.ts:4166-4172`, `S/agent/providers/codex-app-server-agent.ts:4076-4085`;
  0.20.3 `S/plugins/lifecycle/index.ts:125`, `:353-360`, `public-docs/plugins/hooks.md:430-438`; 0.21.0 still
  applies it only for an interactive open (`S/agent/agent-manager.ts:9008-9052`, `:9111`). VM: open (a Claude
  agent in a project with a pair rule shows the text; Codex version on the host).
- **A workspace read.** `paseo.workspaces.ref(id).refresh()` pages through `fetch_workspaces` with the ID as
  query and returns the entry with exactly that ID, or null. Its `projectId` is the project's ID, the one an
  agent's placement names as `projectKey`. Source: `packages/client/src/daemon-client-core.ts:3101-3122`,
  `S/session.ts:2523`, `:6426-6428`. VM: open. Fake: `workspaces.ref(…).refresh`.
- **Settings.** `read()` returns `ready { values, revision }` or `invalid { error, revision }`. The server cannot
  write settings. `subscribe` does not fire on registration, only on a save, a reset or a read that migrates the
  document. Only `scope: "host"` is accepted on the server. The document lives in
  `$PASEO_HOME/plugin-settings/<plugin>/`, and uninstalling removes it. Source: `S/plugins/settings/index.ts:46-80`,
  `S/plugins/runtime.ts:1305`, `S/plugins/index.ts:625-629`. VM: checked (#12).
- **Settings screen (client).** `useSettings(definition)` gives `loading`, `error`, `invalid` or `ready`. On `ready`
  it also gives `save(values, revision)`, which writes the whole document and returns false on a conflict instead
  of throwing. `addSettingsScreen({ id, title, icon, Component })` adds the screen, and `useRpc(contract)` calls
  the server's handlers. Source: `NM/plugin/dist/client/contracts.d.ts`, `NM/plugin/dist/client/client-state.d.ts`.
  VM: checked (#12, settings page in use). The page's look is still to be checked by sight.
- **The client's own time limits.** Most session requests get 60 s on the client side (`DEFAULT_SESSION_RPC_TIMEOUT_MS`):
  fetch, refresh, timeline and send. An agent create on a host with `creationLifecycle` (0.18.2 has it) gets none.
  The plugin puts its own limit on every call. Source: `NM/client/dist/daemon-client-core.js:336`, `:633-638`, `:1451`.
  VM: not needed.
- **Notifications.** `send` answers `sent`, `deduplicated` or `rate_limited` (from 0.21.0 on also `suppressed`),
  or throws:
  - the same key from the same plugin within 60 s is deduplicated (at most 512 keys are kept);
  - each plugin has 10 sends, and one more comes back every 6 s;
  - `open` is `agent`, `workspace` or `screen`;
  - `data` is a JSON object of at most 1024 bytes.

  0.20.3 keeps these limits per scope instead: a send whose `open` targets an agent counts against that agent,
  any other against the plugin, and all agent scopes of a plugin share a ceiling of 60 sends with one more back
  every second. A plugin can therefore send more in 0.20.3, never less.

  0.21.0 answers `{ status: "suppressed", reason: "focused" }` for a send whose `open` targets an agent while a
  desktop or web app shows that agent and was used in the last three minutes: nothing is shown or pushed, the send
  counts against the limits, the key stays free, and Paseo does not retry it. Switchboard logs it like a
  deduplicated push and does not retry either. Source: `S/plugins/notifications.ts:12-17`, `:292-311`; 0.20.3
  `S/plugins/notifications.ts:14-35`; 0.21.0 `S/plugins/notifications.ts:340-362`,
  `public-docs/plugins/reference.md:1104-1111`. VM: open (the report push reaches the phone and opens the
  run in the app; `refresh().project.projectName` is the name the owner sees).
- **Notification open in the app.** Once a plugin registers `onNotificationOpen`, the declarative `open` runs only
  if every handler throws. `openSettings(id)` exists. Source: `packages/app/src/plugins/notification-open.ts:183-282`,
  `NM/plugin/dist/client/contracts.d.ts:470`. VM: open (the schedule push opens the settings screen; #12 did not
  check it).
- **Install.** A plugin is installed with `npm install --omit=dev --ignore-scripts …`. An ID that is already
  configured is refused, from any source, so moving to another source means `plugin remove` plus `install`, which
  loses the settings. Source: `S/plugins/managed-source/npm.ts:55-70`, `S/plugins/index.ts:396-400`, `:625-629`.
  VM: checked (#12, "Operations").
- **The plugin process inherits the daemon's environment** (forked without its own `env`). `PASEO_HOME` resolves as
  `PASEO_HOME ?? "~/.paseo"`, with `~` expanded and the path resolved. Source: `S/plugins/runtime.ts:326`,
  `S/paseo-home.ts:14-18`. VM: checked (#12, stage 3 reaches the daemon through the CLI).

## Agents

- **`refresh()` resolves an identifier.** The identifier is trimmed first. An internal agent is found by its exact
  ID only. Otherwise Paseo tries the exact ID, and then (unless the identifier has the form of a full agent ID) a
  unique ID prefix, then a unique title. An empty or ambiguous identifier throws; no match gives `null`. This is
  why the sender must be the exact ID the badge was made for. Source: `S/session.ts:6060-6127`
  (`resolveAgentIdentifier`), `:8949-8981` (`handleFetchAgent`). Fake: `resolveAgent` in `test/harness.ts`.
  VM: not needed (only the exact ID counts).
- **What `refresh()` returns.** It returns `{ agent, project }`. The agent snapshot has `id`, `labels` (default
  `{}`), `metadata` (optional), `archivedAt` (optional), `pendingPermissions`, `workspaceId` (optional),
  `background` (optional), `status` and `title`. The client throws when the answer carries an error. Source:
  `NM/client/dist/index.js:509-513`, `NM/client/dist/daemon-client-core.js:2302-2331`, `NM/protocol` (`AgentSnapshotPayload`).
  VM: checked (#12).
- **Timeline, first turn.** `timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true })` returns
  `{ entries: [{ item, turnId? }], hasOlder, … }`. With `wholeTurns`, the page reaches back to the start of its
  turn, and `hasOlder` says whether rows lie before it. The client throws when the answer carries an error.
  - Turn rule: when both rows have a turn ID, the IDs decide. Otherwise a `user_message`, or a tool call for a
    prompt Paseo delivered (`heartbeat`, `agent_message`, `agent_finished`, `agent_errored`,
    `agent_needs_permission`, `agent_closed`), starts a new turn.
  - Item types: `user_message`, `assistant_message` (`text`), `reasoning`, `tool_call`, `todo`, `error`,
    `notification`, `compaction`, `plugin`.
  - 0.20.3 adds the item type `provider_switch`, which also starts a new turn, so a run whose provider was
    switched counts as more than one turn and stays open. Rows a rewind retired are left out of the page.

  Source: `S/agent/timeline-projection.ts:467-490`, `P/timeline-turn.ts:2-23`, `P/agent-types.ts:424-443`;
  0.20.3 `P/timeline-turn.ts:25-33`.
  VM: checked (#12, silent runs archived). Fake: `timeline.refetch` and `continues` in `test/harness.ts`.
- **An archived agent stays readable.**
  - `refresh()` returns it with `archivedAt` set (`S/session.ts:6076-6148`).
  - Its timeline can be read. 0.18.2 loads the agent again in history mode and rebuilds the timeline from the
    provider's history, so the rows are there but their turn IDs are not guaranteed (`S/session.ts:8983-9010`,
    `S/agent/agent-manager.ts:249`, `:4442-4448`, `:5459-5525`). That is why stage 1 does not read the timeline
    after the archive (#116).
  - 0.19.1 and 0.20.3 serve the timeline from stored history instead (0.19.1 `S/session.ts:2613`,
    `S/agent/agent-loading.ts:52-65`; unchanged in 0.20.3).

  VM: the facts are checked through the CLI (`paseo inspect` shows Archived true and status closed; `paseo logs`
  shows the messages). Open: the plugin's own `refresh()` and timeline read, checked by the owner side after install.
  Fake: `refresh`, `timeline.refetch` and `test/fake-host.test.ts`.
- **Archive.** `ref.archive()` returns `{ archivedAt }`. Archiving an archived agent keeps its first `archivedAt`.
  Source: `S/session.ts:3957-3991`, `S/agent/lifecycle-command.ts:224-233`. VM: checked (#12).
- **Workspace archive takes the workspace's agents along**, background agents too. It removes a run's worktree
  directory only when Paseo owns the worktree, never the project folder. From 0.19.0 on, it also keeps a worktree
  with uncommitted changes unless the caller forces the removal (the plugin does not): the workspace is archived
  and the answer carries no error, only `directoryLeftBehind`. Source: `S/workspace-archive-service.ts:739-801`,
  `:551-650`; 0.20.3 `S/workspace-archive-service.ts:97-98`, `:641-663`,
  `packages/server/src/utils/worktree.ts:1726`. VM: checked (#12, runs tidied up); open: a background
  agent in a run's workspace.
- **Placement.** `refresh()` returns `project: { projectKey, projectName, workspaceName, checkout }`, and its
  `projectKey` is the project ID (`projectId`). It is `null` when the agent has no workspace. Source:
  `S/session.ts:2505-2528`, `:8974-8976`. VM: checked (#12).
- **The agent list (`agents.list`)** omits some agents:
  - archived agents, unless `includeArchived`;
  - agents without a placement, always;
  - internal helper agents (branch-name and git-metadata generators), always, whatever `includeInternal` says;
  - background agents, unless `includeBackground` and the client has the capability `backgroundAgents`. The
    plugin's client has it by default, so background agents are visible to the plugin.

  Pages hold at most 200 entries; the `projectKeys` filter compares the project ID. Source:
  `S/agent/directory.ts:158-166` (`admits`), `S/session.ts:6241`, `:6262-6277`, `:6342`, `P/messages.ts:1462`,
  `NM/client/dist/connection/index.js:92-119`, `S/plugins/plugin-process.ts:580-591`. VM: open (a background
  agent in a run's workspace). Fake: `agents.list` (pages of at most 2, so that a reader of one page fails).
- **The agent list sorted by creation.** `agents.list` with `sort: [{ key: "created_at", direction: "desc" }]`
  returns the newest agents first (the default sort is `updated_at`), and each entry's `agent.createdAt` is an ISO
  time; `filter.includeArchived` adds archived agents. The threads screen reads pages only until one holds an agent
  older than it needs. Source: 0.18.2 `S/session.ts:388`, `:6369-6395`; 0.20.3 `S/agent/directory.ts:40-74`,
  `S/session.ts:6545`, `:6732-6803`. VM: open. Fake: `agents.list` sorts by `createdAt` when asked.
- **An idle agent is closed after an hour.** By default (`agents.idleRuntimeCleanup`, on unless set false) Paseo
  closes the runtime of an agent idle for 60 minutes, and of every agent when the daemon stops. The agent is not
  archived; it is listed with status `closed`. Paseo itself counts
  `closed` like `idle` (`unreadAttentionReason`), and so does the threads screen. Source: 0.18.2
  `S/agent/idle-runtime-cleanup/index.ts:33`, `S/config.ts:688`, `S/agent/agent-manager.ts:514-515`, `:2400`,
  `S/agent/agent-projections.ts:99`, `:317`, `S/bootstrap.ts:2066`; 0.20.3 `S/config.ts:714`. VM: open. Fake: an
  agent's `lifecycle`.
- **The settings page gets no navigation; a screen does.** Paseo renders a plugin's settings screen with `theme`,
  `layout` and `host` only. A screen registered with `addScreen` also gets `navigation` (`openAgent`), so the threads
  are on a screen of their own. Source: 0.20.3 `packages/app/src/plugins/settings/index.tsx:137`,
  `packages/app/src/plugins/surface-screen.tsx:131-140`; 0.18.2 `packages/app/src/plugins/surface-screen.tsx:101-104`.
  VM: open (the screen and its rows open a chat).
- **Several settings screens are tabs; only the open one is drawn.** Each `addSettingsScreen` becomes a tab (title and
  icon, in registration order; none with one screen), switched in place. The screen ID is part of the route
  (`/settings/hosts/[serverId]/plugins/[pluginId]/[screenId]`); a bare plugin route opens the first screen, and a route
  to an ID no longer registered shows "unavailable". A tab change unmounts the screen, so its state is lost. The
  client context's `openSettings(id)` and `openScreen({ screenId })` push a new page (Back returns), also from inside a
  settings screen; they are the only navigation a settings screen has. Source (same in 0.18.2 and 0.20.3):
  `packages/app/src/plugins/settings/index.tsx:53-68`, `:95`, `:124-137`, `plugins/settings/routes.ts:1-5`,
  `plugins/navigation.ts:23-29` (0.20.3: `:83-88`). VM: open.
- **Device settings stay on the client.** `defineSettings({ scope: "device" })` is read and written with `useSettings`
  on the client only (AsyncStorage, key `@paseo:plugin-device-settings:<plugin>/<id>`); `server.registerSettings`
  refuses it. Nothing stored parses `{}`. Source (same in both): `packages/app/src/plugins/settings/use-settings.ts`,
  `device.ts:27-41`; `S/plugins/settings/index.ts:48`. VM: open.
- **Sidebar rows stay next to a sidebar view.** A sidebar view (such as the Lucid sidebar) replaces only the part
  between the sidebar's header and footer: header rows (`addSidebarHeaderItem`) and footer rows
  (`addSidebarFooterItem`) still show. A row gets `openScreen`, and so does a global command center entry
  (`addCommandCenterItem`). Source: 0.18.2 `packages/app/src/components/left-sidebar.tsx:653-686`, `:549-561`,
  `public-docs/plugins/sidebar-views.md`, `packages/plugin/src/client/contracts.ts` (`PluginSidebarItemProps`,
  `PluginCommandCapabilities`). A footer row that renders nothing still gets the footer's block and separator
  (`left-sidebar.tsx:552-575`), so Switchboard's row is always there. VM: open.
- **A plugin's language is the app's, and the app has no German.** Paseo resolves a plugin's translations
  (`defineTranslations`, `useTranslation`) in the app's resolved language, one of ar, en, es, fr, ja, ko, pt-BR, ru and
  zh-CN; a device set to German gets English. A key missing in that language falls back to English. Source: 0.18.2
  `packages/app/src/plugins/registry.ts:249-258`, `packages/app/src/i18n/locales.ts:24-35`, `:190-206`; 0.20.3
  `packages/app/src/i18n/resources/`. VM: not needed.
- **Internal helper agents have no workspace.** Paseo creates them with `workspaceId: undefined` and does not
  store them, so none can be in a run's workspace (also in 0.19.1). Source: `S/agent/agent-response-loop.ts:385-388`,
  `S/agent/agent-manager.ts:2520-2540`. VM: not needed.
- **Creating an agent (`agents.create`).**
  - `config.provider` must be `provider/model`, or the client throws.
  - The title is 1 to 200 characters after trimming.
  - The handle carries no placement; call `refresh()` for it.
  - Without a workspace ID, the agent gets a new workspace in the oldest active project whose root path is
    equivalent to `cwd` (compared after normalising), or else in a new project at `cwd`.
  - The create opens the session, which runs `agent.open.before` while the create still waits.
  - A title given at the create stays: Paseo derives a title from the first message only for an agent without one.
    Source: `S/session.ts:9497-9509` (`prepareAgentMessage`), `S/agent/agent-manager.ts:5285-5293`.

  Source: `NM/client/dist/index.js:606-610`, `P/messages.ts:583`,
  `S/session/workspace-provisioning/workspace-provisioning-service.ts:211-227`, `S/workspace-registry.ts:443-494`,
  `packages/server/src/utils/path.ts:27`. VM: checked (#12, A → B starts an agent in B with the rule's model and
  mode). Fake: `agents.create`, `projectForDirectory`.
- **Metadata.** In `setMetadata(patch)`, top-level keys replace and `null` removes. Values are stored as given,
  with no normalisation. The client needs the host feature `entityMetadata`, which 0.18.2 has. Source:
  `S/record-patch.ts:1-15`, `NM/client/dist/daemon-client-core.js:2334-2338`, `S/websocket-server.ts:2145`.
  VM: checked (#12, thread records and the stage-1 run record). Open, and nothing depends on it: whether `refresh()`
  right after `setMetadata` shows the write.
- **One agent's changes run in order.** Paseo runs every change to one agent (metadata, archive, labels, mode and
  more) in the order the calls reach it, each after the one before, and there is no cancel. So a thread record's
  removal the plugin sends after a record write that ran over its time limit is applied after that write. Source:
  `S/agent/agent-manager.ts:3303-3319` (`runLifecycleMutation`), `:2970` (`setMetadata`), `:2518`
  (`archiveAgent`). VM: open. Fake: the late record test in `test/message.test.ts` keeps this order itself.
- **Sending into an agent (`ref.send`).**
  - A send without `sourceAgentId` and with `activeTurnBehavior: "queue"` is queued: it waits behind a running
    turn or an open permission, which stays open (`clearPendingPermissions: false`).
  - Any other send without a sending agent interrupts or steers and clears open permissions; the default is
    interrupt.
  - The call answers once the message is admitted, not once it is delivered.
  - The client throws on a host without `nonAgentMessageQueue` (0.18.2 has it).

  Source: `S/session.ts:9560-9640`, `NM/client/dist/daemon-client-core.js:3156-3166`, `S/websocket-server.ts:2347`;
  0.20.3 `S/session.ts:10336-10420`.
  VM: checked (#12, reply via `queue` while a permission was open). Fake: `send`.
- **Delivery into an archived agent unarchives it.** A direct send unarchives by default. In 0.18.2 and 0.20.3 a queued
  batch unarchives too (`unarchive` is true unless a message sets it false, and the session's queue sets nothing). The
  old note "a queued batch carries `unarchive: false`" was read in 0.19.1 and does not hold for 0.18.2. The plugin
  checks `archivedAt` before each send, and removes a thread record before it archives the agent, except for
  archive when done, which keeps the record on purpose (GLOSSARY "Archive when done"). A reply queued
  behind a running turn of an origin agent that the owner archives before delivery would unarchive that agent.
  Source: `S/agent/agent-prompt.ts:440-448`, `S/agent/agent-messages/delivery.ts:270`; 0.20.3
  `S/agent/agent-messages/delivery.ts:1282`. VM: checked (#42, owner side, 2026-12-05: a queued delivery into an
  archived, idle agent unarchives it and starts a turn).
- **Labels starting with `paseo.`** In 0.18.2, agents with Paseo's agent tools can set any label on agents they
  create or update, `paseo.` labels included: there is no guard. The guard (`RESERVED_AGENT_LABEL_PREFIX`) exists
  only from 0.19.1 on (0.20.3 has it). Stage 1 recognises a run by `paseo.schedule-id`, so on 0.18.2 this holds
  only while agents have no Paseo agent tools (README, "Separate projects close the agents' tool channel"). The label
  `switchboard.from-project` proves nothing in either version. Source: `S/agent/tools/paseo-tools.ts:1271`,
  `:1751-1756`, `:2399-2422`; 0.19.1 `S/agent/agent-caller-policy.ts:17`. VM: checked (#12: the agents reach
  Switchboard only through Agent Vault, with the tool channel closed; the closed tool channel confirmed on the VM
  by the owner side, 2026-12-05).
- **Paseo's agent tools (the tool channel) are on by default from 0.19.0 on.** In 0.18.2 they reach agents only
  when `daemon.mcp.injectIntoAgents` is `true`; without the key they are off. From 0.19.0 on, `daemon.tools.enabled`
  decides, and without it they are on unless the old config says `daemon.mcp.enabled: false` or
  `daemon.mcp.injectIntoAgents: false`. A VM that closed the channel by leaving the key out opens it when Paseo is
  raised to 0.19 or later, so `daemon.tools.enabled: false` has to be in Paseo's `config.json` first (README, "Why").
  Source: `S/config.ts:555`; 0.20.3 `S/config.ts:521-551`, `S/tools-config.ts`, `public-docs/mcp.md`. VM: open
  (the setting, before Paseo is raised).

## Projects

- **Project list (`projects.list`).** It returns active projects only, unpaged. Each entry has `projectId`,
  `projectDisplayName` (the custom name, else the display name), `projectCustomName`, `projectRootPath`,
  `projectKind` and an optional `projectKey`. That `projectKey` is the cross-host identity, not the project ID, and
  it can change. The project ID is `prj_` plus 16 hex digits, random and stable; a project that is removed and
  added again gets a new one. Source: `S/session.ts:7506-7525`, `:6798-6812`, `S/workspace-registry.ts:929-931`.
  VM: checked (#12).

## Schedules (`paseo schedule`)

- **Flags of `create`:**
  - `--every` or `--cron`;
  - `--timezone`, only with `--cron`;
  - `--name`, `--provider <p|p/model>`, `--mode`, `--thinking`, `--cwd` (default: the CLI's working directory);
  - `--run-now`, `--archive-on-finish` / `--no-archive-on-finish`, `--max-runs`, `--expires-in`.

  `--json`, `--host` and `--home` work on every subcommand. `--` ends the options, so a prompt that starts with `-`
  is still the prompt. Source: `CLI/index.ts:17-42`, `packages/cli/src/utils/command-options.ts:20-34`. VM: checked
  (#12: a prompt `--json` stays the prompt).
- **`--expires-in`** is seconds (`^\d+$`) or `^(\d+[smhd])+$`. The CLI turns it into `expiresAt` with its own clock.
  Source: `packages/cli/src/utils/duration.ts:9-14`, `CLI/shared.ts:141-240`. VM: checked (#12, expiry held).
- **A name is stored trimmed at both ends and otherwise as given.** A blank name is no name (`null`). The prompt
  is trimmed too, and an empty prompt is an error. The CLI trims, and the daemon trims again with `trim()`. Neither
  limits the length, normalises Unicode or collapses whitespace. `schedule update --name` can rename a schedule.
  Source: `CLI/shared.ts:159`, `:236`; `S/schedule/service.ts:68-89`, `:359-366`, `:501-503`; `CLI/index.ts:92`;
  `P/schedule/rpc-schemas.ts:31`, `P/schedule/types.ts:61`. VM: checked (owner side: `ls --json` lists a
  133-character name with the mark at its end unchanged; on 2026-12-05, Paseo 0.18.2's `ls --json` listed a
  200-character name unchanged, #129). Fake: `create` in `test/fake-paseo.ts`.
- **The CLI's `create` always creates.** It calls the daemon's plain `create`, so a duplicate name gives a second
  schedule. Only Paseo's MCP tools (`create_schedule`, `create_heartbeat`) call `createOrReplace`. That replaces a
  schedule that is not completed and has the same trimmed name and the same target (ignoring `archiveOnFinish`),
  including its prompt. An agent with those tools could therefore replace a Switchboard schedule's prompt and
  keep its mark; such an agent can make schedules without Switchboard anyway (out of scope, #115). Source:
  `CLI/create.ts:55`, `S/session/schedule/schedule-session.ts:67-95`, `S/schedule/service.ts:403-436`,
  `S/schedule/store.ts:54-96`, `S/agent/tools/paseo-tools.ts:2892`, `:3004`. VM: not needed.
- **`ls --json`** prints every schedule that targets a new agent, in one unpaged answer, in creation order (with
  `--all`, also those that target an existing agent; an empty list is `[]`). Each row is
  `{ id, name, cadence, target, status, nextRunAt, lastRunAt }`:
  - `cadence` is `cron:<expr>` or `cron:<expr> (<tz>)` (the CLI's `--every` is turned into cron), or for an
    interval schedule (made in the app or by Paseo's tools) `every:` with whole hours, minutes and seconds such as
    `every:1h30m` or `every:45s` (`CLI/shared.ts:63-100`; VM: open);
  - `target` is `new-agent:<provider>[/<model>]`;
  - `status` is `active`, `paused` or `completed`;
  - `nextRunAt` and `lastRunAt` are ISO times or `null`.

  A row has no working directory, no expiry and no prompt. Completed schedules stay listed until they are deleted.
  Source: `CLI/ls.ts:18-35`, `CLI/shared.ts:63-80`, `:476-486`, `S/session/schedule/schedule-session.ts:97-110`,
  `S/schedule/store.ts:142-171`, `P/schedule/types.ts:4`. VM: checked (#12, list and delete; owner side, the
  133-character name; 2026-12-05, Paseo 0.18.2, a 200-character name, #129). Fake: `ls` (it adds the prompt
  to every row on purpose).
- **"Archive on finish"** is the app's label for a schedule's switch to archive each run when it ends; the
  settings page names it. Source: `packages/app/src/components/schedules/schedule-form-sheet.tsx:801` (0.20.3:
  `:811`). VM: open.
- **"Archive on finish" cannot be read without the prompt.** It is `target.config.archiveOnFinish` of the stored
  schedule, `true` when absent (`P/schedule/types.ts:33`, `S/schedule/service.ts:157-162`). No `ls` row carries it;
  only `inspect` and `update` print it, together with the prompt (`CLI/schema.ts:71-87`), and the plugin API has no
  schedules part (`NM/client/dist/index.d.ts:541-551`). The run agent carries no trace of it. When it is on, Paseo
  archives the run's whole workspace once the turn ends (`S/schedule/service.ts:1095-1135`,
  `S/workspace-archive-service.ts:743-785`); `agent.turn.after` is sent before and not awaited
  (`S/plugins/runtime.ts:823-845`), so stage 1 may find the run already archived and skip it (run record `skipped`).
  The schedule list shows such a run as archived before Switchboard read it. 0.20.3: the same, `service.ts:1096-1136`.
  VM: open.
- **Run agents carry the labels `paseo.schedule-id` and `paseo.schedule-run`** and no others
  (`S/schedule/service.ts:1067-1083`). A plugin can set labels only on agents it creates (`PaseoAgentCreateOptions
  .labels`); the agent handle has no label method (`NM/client/dist/index.d.ts:370-438`), so runs get no Switchboard
  label. Paseo's app filters the sidebar by workspace labels only; 0.20.3 adds `paseo agent ls --label`. VM: not needed.
- **`create --json`** prints one such row. Source: `CLI/create.ts`, `CLI/shared.ts:476-486`. VM: checked (#12).
- **`delete <id> --json`** prints `{ id, status: "deleted" }`, for an unknown ID too (the file is removed with
  `force`). Source: `CLI/delete.ts:30-41`, `S/session/schedule/schedule-session.ts:187-203`,
  `S/schedule/store.ts:257`. VM: checked (#12). Fake: `delete`.
- **`inspect <id> --json`** prints the whole stored schedule, prompt included. It refuses schedules that do not
  target a new agent. The plugin no longer calls it (#115). Source: `CLI/inspect.ts`, `CLI/schema.ts`. VM: not needed.
- **Errors.** The CLI exits with code 1 and prints `{"error":{"code","message","details?"}}` on stderr,
  pretty-printed over several lines (the fake prints one line; the plugin parses the whole output). Source:
  `packages/cli/src/output/render-async.ts:101`, `packages/cli/src/output/with-output.ts:104-108`. VM: not needed.
- **Schedule IDs** are 8 hex digits. 0.18.2 checks no ID format on `delete` or `inspect` (0.19.1 and 0.20.3 refuse
  an ID outside `^[a-zA-Z0-9_-]+$`), so the plugin passes only IDs that match its own pattern and come from the
  list. Source: `S/schedule/store.ts:12-14`, `:133`; 0.20.3 `S/schedule/store.ts:13-24`. VM: not needed.
- **A create the CLI gave up on still happens.** The daemon's handler awaits the create and has no abort, so a
  schedule appears even when the CLI was killed. The plugin counts such an unclear create in memory for two CLI
  time limits (#115). Whether the daemon can finish a create more than 30 s after the CLI gave up was not pursued
  further: the in-memory count covers it. Source: `S/session/schedule/schedule-session.ts:67-95`. VM: not pursued.
  Fake: `late`, `inProcessPaseo`.
- **Expiry.** A schedule whose `expiresAt` has come is completed in the tick before a due run starts, so a run due
  exactly at the expiry does not happen. Source: `S/schedule/service.ts:164-172`, `:647-666`. VM: checked (#12,
  expiry held).
- **Runs.** Each run of a schedule that targets a new agent works like this:
  - it gets a new workspace in the project found for its `cwd` (as for an agent create), or a Paseo worktree;
    from 0.19.0 on, a `cwd` inside a Paseo worktree places the run in the worktree's source project
    (0.20.3 `S/bootstrap.ts:1478-1487`);
  - its agent carries the labels `paseo.schedule-id` and `paseo.schedule-run`, with `unattended: true` and
    `notifyOnFinish: false`;
  - the agent's first prompt is the schedule's prompt;
  - the agent's title comes from the prompt (its first non-empty line, at most 60 characters), never from the
    schedule's name;
  - the service waits for the run, then archives the workspace when `archiveOnFinish` is on, and also whenever the
    agent could not be created.

  Source: `S/schedule/service.ts:1060-1123`, `:1186-1196`, `:157-162`, `S/bootstrap.ts:1390-1405`,
  `S/agent/create-agent-title.ts:4-20`. VM: checked (#12, runs tidied up by stage 1). Open: whether archiving a run
  from `agent.turn.after` while the service still waits on it marks the run failed; whether a run's timeline has
  nothing before its prompt (otherwise every run is skipped as more than one turn: safe, but nothing is archived).
- **Scheduler.** Paseo computes runs minute by minute in the time zone (UTC without one). Day of month and day of
  week are ANDed when one of them starts with `*`, and ORed otherwise. 0.20.3 finds the same runs with a search
  over the day's UTC offsets: the repeated wall-clock hour at the end of summer time still runs twice, the skipped
  hour never. It also looks 400 years ahead instead of one, so a run more than a year away (29 February) no longer
  fails the save. Source: `S/schedule/cron.ts`, read in 0.19.1; 0.20.3 `S/schedule/cron.ts:92-170`. The plugin's
  `server/cron.ts` follows it. VM: open (the repeated wall-clock hour at the end of summer time).
- **Daemon selection by the CLI.** The order is `--home`, then `--host`, then `PASEO_HOST`, then the instance at
  `PASEO_HOME`; both variables set gives `TARGET_AMBIGUOUS`. `PASEO_AGENT_ID` matters only for `--target self`.
  The plugin calls the CLI without `PASEO_AGENT_ID`. Source: `packages/cli/src/utils/daemon-target.ts:6-38`,
  `CLI/shared.ts:125-136`. VM: checked (#12).

## Outside Paseo

- **Node turns an unpaired surrogate in a CLI argument into U+FFFD.** The plugin therefore passes the name and the
  prompt in that form already (`asArgument` in `server/cli.ts`, #100). VM: not needed.

## Open on the VM

Each item is described above under its fact.

- The plugin's own `refresh()` and timeline read of an archived agent (owner side, after install).
- A background agent in a run's workspace keeps the workspace.
- Archiving a run from `agent.turn.after` while the schedule service still waits on it does not mark the run failed.
- A run's timeline has nothing before its prompt.
- The repeated wall-clock hour at the end of summer time.
- The schedule push opens the settings screen. The report push reaches the phone and opens the run in the app.
- The owner delete on the settings screen finishes within Paseo's 30 s.
- Agents already open when stage 2 is switched on get no badge until Paseo opens them again.
- A thread record's removal sent after a record write still under way is applied after it.
- The tool channel stays closed when Paseo is raised to 0.19 or later (`daemon.tools.enabled: false`).
