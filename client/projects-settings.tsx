import { Fragment, useCallback, useMemo, useState } from "react";
import { useTranslation } from "@getpaseo/plugin/client";
import { ExternalLink, Modal, SettingsAction, SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { AgentScheduleList, ProjectRules, useAgentSchedules } from "./agent-schedules-settings";
import { brokenRuleProjects, pageTexts, projectSummary, README_LINKS, removeWaits, removedProjects, stage3State, withoutProject } from "./draft";
import { latest } from "./reads";
import { Instructions, ProjectPairs } from "./pairs-settings";
import { SaveCard, usePage } from "./save";
import { LearnMore, Notice, Prose } from "./visuals";

const REMOVED_INFO =
  "Projects Paseo no longer lists that still have settings here: pair rules from or to them, a switch for messages " +
  "within the project, or rules for schedules by agents.";

const REMOVE_HINT =
  "Remove deletes the project's pair rules from and to it, its switch for messages within it and its rules for " +
  "schedules by agents, in one save. It does not delete schedules in Paseo, and waits until the project's agent " +
  "schedules are deleted.";

/** A project ID as a label; an empty one is named as such. */
const idLabel = (id: string) => (id === "" ? "(empty project ID)" : id);

/**
 * The Projects section: every project of Paseo's list with a summary and Edit, which opens the project's rules for
 * messages and for schedules set by agents in a dialog. Then, while Paseo's list was read, the projects it no longer lists that have
 * settings left, each with Remove, and the agent schedules of projects it no longer lists.
 */
export function ProjectsSettings() {
  const page = usePage();
  const { t: say } = useTranslation(pageTexts);
  const values = page.values;
  // The page's one read of Paseo's lists; Refresh reads every status again.
  const { lists: read, refresh } = page.reads;
  const error = read.state === "failed" ? read.error : null;
  // A list that could not be read again counts as unread: nothing is known to be removed then.
  const lists = latest(read);
  const recorded = useAgentSchedules();
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  const projectName = useCallback(
    (id: string) => lists?.projects.find((p) => p.projectId === id)?.name ?? `unknown project ${id}`,
    [lists],
  );
  const listed = useMemo(() => (lists === null ? null : new Set(lists.projects.map((p) => p.projectId))), [lists]);
  const removed = removedProjects(values, listed);
  // Paseo's schedule list as the page read it; null while it is not read or could not be.
  const agentRows = !recorded.read || recorded.error !== null ? null : recorded.rows;
  const recordedOf = (id: string) => (agentRows === null ? null : agentRows.filter((row) => row.projectId === id).length);
  const unlistedRows = listed === null ? [] : recorded.rows.filter((row) => !listed.has(row.projectId));

  const { save } = page;
  const remove = useCallback(
    async (id: string) => {
      setRemoving(id);
      await save((v) => withoutProject(v, id));
      setRemoving(null);
    },
    [save],
  );

  const project = editing === null ? undefined : lists?.projects.find((p) => p.projectId === editing);
  const notes = latest(page.reads.pairNotes);
  const broken = useMemo(() => brokenRuleProjects(notes ?? []), [notes]);

  return (
    <>
      <SettingsSection title={say("projects.title")} info={say("projects.info")}>
        <SettingsCard>
          <Prose lines={[say("projects.what")]} theme={page.theme} />
          {error !== null ? (
            <SettingsAction label="Paseo's projects not read" error={error} actionLabel="Retry" onPress={refresh} />
          ) : lists === null ? (
            <SettingsRow label="Reading Paseo's projects…" />
          ) : lists.projects.length === 0 ? (
            <SettingsRow label="No projects" hint="Paseo lists no project." />
          ) : (
            lists.projects.map((p) => (
              <Fragment key={p.projectId}>
                <SettingsAction
                  label={p.name}
                  hint={projectSummary(values, p.projectId, projectName, recordedOf(p.projectId))}
                  actionLabel="Edit"
                  onPress={() => {
                    setEditing(p.projectId);
                    setOpen(true);
                  }}
                />
                {broken.has(p.projectId) ? <Notice text={say("projects.ruleBroken")} theme={page.theme} /> : null}
              </Fragment>
            ))
          )}
          {lists !== null ? <SettingsAction label="Check again" actionLabel="Refresh" onPress={refresh} /> : null}
        </SettingsCard>
      </SettingsSection>
      {lists !== null && project !== undefined ? (
        <Modal title={project.name} open={open} onOpenChange={setOpen}>
          <Modal.Content>
            <SettingsCard>
              <Prose lines={[say("projects.dialogIntro")]} theme={page.theme} />
            </SettingsCard>
            <SaveCard />
            <ProjectPairs key={project.projectId} projectId={project.projectId} lists={lists} projectName={projectName} />
            <ProjectRules key={project.projectId} projectId={project.projectId} lists={lists} />
            <AgentScheduleList
              title="Its schedules set by agents"
              rows={recorded.rows.filter((row) => row.projectId === project.projectId)}
              recorded={recorded}
            />
            {/* For the agents, not the owner: last. */}
            <Instructions key={`text-${project.projectId}`} projectId={project.projectId} />
          </Modal.Content>
        </Modal>
      ) : null}
      {removed.length > 0 ? (
        <SettingsSection title="Removed projects" info={REMOVED_INFO}>
          <SettingsCard>
            <SettingsRow label="Settings only" hint={REMOVE_HINT} />
            {removed.map((id) => {
              const waits = removeWaits(id, agentRows);
              const summary = projectSummary(values, id, projectName, recordedOf(id));
              return (
                <SettingsAction
                  key={id}
                  label={idLabel(id)}
                  hint={waits === null ? summary : `${summary}. ${waits}`}
                  actionLabel={removing === id ? "Removing…" : "Remove"}
                  disabled={page.saving || removing !== null || waits !== null}
                  onPress={() => void remove(id)}
                />
              );
            })}
          </SettingsCard>
        </SettingsSection>
      ) : null}
      {unlistedRows.length > 0 ? (
        <AgentScheduleList
          title="Schedules set by agents of removed projects"
          rows={unlistedRows}
          recorded={recorded}
          projectName={(id) => `project ${idLabel(id)}`}
        />
      ) : null}
    </>
  );
}

/**
 * Schedules set by agents: whether it is on and in how many projects, in one line; what it does and needs behind Learn
 * more. The switches are per project, in each project's dialog below.
 */
export function AgentSchedulesPart() {
  const page = usePage();
  const { t: say } = useTranslation(pageTexts);
  return (
    <SettingsSection title={say("task.agentSchedules")} trailing={<ExternalLink href={README_LINKS.stage3}>README</ExternalLink>}>
      <SettingsCard>
        <SettingsRow label={say("agentSchedulesPart.short")} hint={stage3State(page.values, say)} />
        <LearnMore theme={page.theme} more={say("agentSchedulesPart.more")} less={say("agentSchedulesPart.less")}>
          <Prose key="what" lines={[say("agentSchedulesPart.what"), say("agentSchedulesPart.needs")]} theme={page.theme} />
        </LearnMore>
      </SettingsCard>
    </SettingsSection>
  );
}
