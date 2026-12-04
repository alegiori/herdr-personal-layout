// What this panel writes to Linear, always from an explicit click: state, priority
// and assignee, and comments and replies.
import { InputState, TextareaState } from "gpui-base";
import { linearQuery } from "../linear/graphql.js";

const CREATE_MUTATION =
  "mutation($input:IssueCreateInput!){issueCreate(input:$input){success issue{id identifier}}}";

const DESCRIPTION_MUTATION =
  "mutation($id:String!,$d:String!){issueUpdate(id:$id,input:{description:$d}){success issue{id description}}}";

const ROW_UPDATE_MUTATION =
  "mutation($id:String!,$input:IssueUpdateInput!){issueUpdate(id:$id,input:$input){success issue{id state{id name type color} priority priorityLabel}}}";

const PROJECT_UPDATE_MUTATION =
  "mutation($id:String!,$input:ProjectUpdateInput!){projectUpdate(id:$id,input:$input){success project{id state status{id name type color} priority priorityLabel lead{id name displayName} members{nodes{id name displayName}}}}}";

// How long the "Saved" or "Error" pill stays at the bottom.
const SAVE_TOAST_MS = 2500;

export const changeMethods = {
  // The outcome of a write, as a pill at the bottom of the panel. An error's message
  // is the pill's tooltip.
  showSaved(ok, detail, cx) {
    const id = (this.saveToast?.id ?? 0) + 1;
    this.saveToast = { id, ok, detail };
    cx.timer.after(SAVE_TOAST_MS, (cx) => {
      if (this.saveToast?.id !== id) return;
      this.saveToast = null;
      cx.notify();
    });
  },

  // A project's status, priority, lead or members, from its Overview. The answer is merged
  // into the open page and the Projects list.
  updateProject(project, input, label, cx) {
    if (this.mutating) return;
    this.mutating = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(PROJECT_UPDATE_MUTATION, { id: project.id, input });
        if (!data?.projectUpdate?.success) throw new Error(`Linear did not save the ${label.toLowerCase()}.`);
        const updated = data.projectUpdate.project;
        const detail = this.projectDetails?.get(project.name);
        if (detail?.data) detail.data = { ...detail.data, ...updated };
        const meta = this.projectMeta?.get(project.name);
        if (meta) this.projectMeta.set(project.name, { ...meta, ...updated });
        this.showSaved(true, null, cx);
      } catch (e) {
        this.showSaved(false, e.message, cx);
      } finally {
        this.mutating = false;
        cx.notify();
      }
    });
  },

  // State or priority from a list row, for any issue shown. The answer is merged into
  // every list holding it, so each view shows the change at once.
  updateRow(issue, input, label, cx) {
    if (this.mutating) return;
    this.mutating = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(ROW_UPDATE_MUTATION, { id: issue.id, input });
        if (!data?.issueUpdate?.success) throw new Error(`Linear did not save the ${label.toLowerCase()}.`);
        const updated = data.issueUpdate.issue;
        const merge = (list) => list.map((i) => (i.id === issue.id ? { ...i, ...updated } : i));
        this.items = merge(this.items);
        this.branchIssues = merge(this.branchIssues);
        for (const entry of Object.values(this.cache)) entry.items = merge(entry.items);
        for (const detail of this.projectDetails?.values() ?? []) if (detail.issues) detail.issues = merge(detail.issues);
        if (this.favorites) this.favorites.issues = merge(this.favorites.issues);
        if (this.issue?.id === issue.id) this.issue = { ...this.issue, ...updated };
        this.showSaved(true, null, cx);
      } catch (e) {
        this.showSaved(false, e.message, cx);
      } finally {
        this.mutating = false;
        cx.notify();
      }
    });
  },

  // A blank issue from the list's pencil. Nothing is written until Create; a cancelled
  // title and description stay for the next time.
  startNewIssue(cx) {
    if (this.mutating) return;
    if (!this.newIssueTitle) {
      this.newIssueTitle = InputState.new({ placeholder: "Issue title" });
      this.newIssueTitle.on("change", (_e, cx) => cx.notify());
      this.newIssueTitle.on("submit", (_e, cx) => this.createIssue(cx));
      this.newIssueBody = TextareaState.new({ placeholder: "Add a description…", rows: 8 });
    }
    this.newIssue = {
      teamId: localStorage.getItem("new-issue-team") ?? "",
      stateId: "",
      priority: 0,
      assigneeId: "none",
      projectId: "none",
    };
    this.openMenu = null;
    this.loadWorkspace(cx);
    if (!this.teamStates) this.loadTeamStates(cx);
    cx.spawn(async (cx) => {
      try {
        await this.ensureViewer();
      } catch (e) {
        this.showSaved(false, e.message, cx);
      } finally {
        cx.notify();
      }
    });
    this.newIssueTitle.focus();
    cx.notify();
  },

  cancelNewIssue(cx) {
    if (this.mutating) return;
    this.newIssue = null;
    cx.notify();
  },

  // The team last used for a new issue, else the first one.
  newIssueTeam() {
    return this.teams.find((team) => team.id === this.newIssue?.teamId) ?? this.teams[0];
  },

  // Creates it, then opens it and re-reads the list so it shows there too.
  createIssue(cx) {
    const form = this.newIssue;
    const team = this.newIssueTeam();
    const title = this.newIssueTitle.value().trim();
    if (!form || !team || !title || this.mutating) return;
    const input = { teamId: team.id, title, description: this.newIssueBody.value(), priority: form.priority };
    if (form.stateId) input.stateId = form.stateId;
    if (form.assigneeId !== "none") input.assigneeId = form.assigneeId;
    if (form.projectId !== "none") input.projectId = form.projectId;
    this.mutating = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(CREATE_MUTATION, { input });
        const created = data?.issueCreate?.issue;
        if (!data?.issueCreate?.success || !created) throw new Error("Linear did not create the issue.");
        localStorage.setItem("new-issue-team", team.id);
        this.newIssueTitle.set_value("");
        this.newIssueBody.set_value("");
        this.newIssue = null;
        this.showSaved(true, null, cx);
        this.opening = { identifier: created.identifier };
        this.openIssue(created.identifier, cx);
        this.loadList(cx, false, true);
      } catch (e) {
        this.showSaved(false, e.message, cx);
      } finally {
        this.mutating = false;
        cx.notify();
      }
    });
  },

  startDescriptionEdit(cx) {
    if (!this.issue || this.mutating) return;
    this.descriptionEditor ??= TextareaState.new({ placeholder: "Describe the issue…", rows: 12 });
    this.descriptionEditor.set_value(this.issue.description ?? "");
    this.editingDescription = this.issue.id;
    cx.notify();
  },

  cancelDescriptionEdit(cx) {
    this.editingDescription = null;
    cx.notify();
  },

  saveDescription(cx) {
    if (!this.issue || this.mutating) return;
    const issue = this.issue;
    const description = this.descriptionEditor.value();
    this.mutating = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(DESCRIPTION_MUTATION, { id: issue.id, d: description });
        if (!data?.issueUpdate?.success) throw new Error("Linear did not save the description.");
        const saved = data.issueUpdate.issue.description ?? description;
        const merge = (i) => (i.id === issue.id ? { ...i, description: saved } : i);
        if (this.issue?.id === issue.id) this.issue = merge(this.issue);
        this.branchIssues = this.branchIssues.map(merge);
        this.items = this.items.map(merge);
        this.editingDescription = null;
        this.showSaved(true, null, cx);
      } catch (e) {
        this.showSaved(false, e.message, cx);
      } finally {
        this.mutating = false;
        cx.notify();
      }
    });
  },

  // These write on choice. The helper returns the new values, merged into every copy
  // of the issue held here.
  update(fields, label, cx) {
    if (!this.issue || this.mutating) return;
    const issue = this.issue;
    const key = this.spaceKey;
    this.mutating = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await this.api({ action: "update", issue: issue.id, ...fields });
        const updated = data?.issueUpdate?.issue;
        if (key !== this.spaceKey || this.issue?.id !== issue.id) return;
        if (updated) {
          this.issue = { ...this.issue, ...updated };
          this.branchIssues = this.branchIssues.map((i) => (i.id === issue.id ? this.issue : i));
          this.items = this.items.map((i) => (i.id === issue.id ? { ...i, ...updated } : i));
        }
        this.showSaved(true, null, cx);
      } catch (e) {
        if (key === this.spaceKey) this.showSaved(false, e.message, cx);
      } finally {
        this.mutating = false;
        cx.notify();
      }
    });
  },

  // `kind` is reply or agent. Drafts are kept per issue, kind and target, so
  // an abandoned reply survives navigation.
  compose(kind, parent, context, cx, options = {}) {
    if (this.mutating) return;
    this.composer = { kind, parent, context, ...options };
    this.target = options.target ?? null;
    this.draftKey = `linear-draft:${this.spaceKey}:${this.issue.id}:${kind}:${parent ?? "general"}:${options.target ?? ""}`;
    const draft = localStorage.getItem(this.draftKey);
    const initial =
      kind === "agent"
        ? "Analyze this issue and suggest how to approach it."
        : (options.prefix ?? "");
    const text = draft ?? initial;
    this.editor.set_value(text);
    this.editor.set_selected_range({ start: text.length, end: text.length });
    this.editor.focus();
    cx.notify();
  },

  closeComposer(cx) {
    if (this.mutating) return;
    this.composer = null;
    this.draftKey = null;
    cx.notify();
  },

  mutate(cx) {
    if (!this.composer) return;
    const draft = this.draftKey;
    this.writeComment(this.editor.value(), this.composer.parent ?? "", cx, () => {
      localStorage.removeItem(draft);
      this.composer = null;
      this.draftKey = null;
    });
  },

  postComment(cx) {
    const draft = this.commentKey;
    this.writeComment(this.newComment.value(), "", cx, () => {
      this.newComment.set_value("");
      localStorage.removeItem(draft);
    });
  },

  // The draft is only cleared once Linear has accepted it.
  writeComment(body, parent, cx, saved) {
    if (this.mutating) return;
    const key = this.spaceKey;
    const issue = this.issue;
    this.mutating = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.api({ action: "comment", issue: issue.id, body, parent });
        if (key !== this.spaceKey || issue.id !== this.issue?.id) return;
        saved();
        this.showSaved(true, null, cx);
        this.openIssue(issue.identifier, cx);
      } catch (e) {
        if (key === this.spaceKey)
          this.showSaved(false, `${e.message}. Refresh before retrying if the request may have succeeded.`, cx);
      } finally {
        this.mutating = false;
        cx.notify();
      }
    });
  },
};
