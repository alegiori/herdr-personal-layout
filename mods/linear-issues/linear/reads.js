// Reads through the helper, which holds the key and the GraphQL. The key and the
// helper stay on this computer, including for remote spaces.
import { exec, appHome } from "herdr";
import { duration } from "../settings.js";
import { person, searchQuery } from "./model.js";
import { linearQuery, PARENT_FIELDS } from "./graphql.js";

const FAVORITES_QUERY =
  "{favorites(first:100){nodes{id type sortOrder issue{id identifier title url updatedAt priority priorityLabel state{id name type color} assignee{id name displayName} team{id key name} project{name url}} project{id name url color icon}}}}";

// What the helper's detail leaves out: the milestone, relations and history for Activity.
const ISSUE_EXTRAS_QUERY =
  "query($id:String!){issue(id:$id){projectMilestone{id name} relations(first:20){nodes{type relatedIssue{identifier title}}} inverseRelations(first:20){nodes{type issue{identifier title}}} history(first:50){nodes{id createdAt actor{name displayName} fromState{name} toState{name type color} fromTitle toTitle addedLabels{name} relationChanges{identifier type} fromAssignee{name displayName} toAssignee{name displayName} toPriority}}}}";

// What a list row shows beyond the helper's list: parent, sub-issues and blocks.
const ROW_EXTRAS_QUERY =
  `query($ids:[ID!]){issues(first:100,filter:{id:{in:$ids}}){nodes{id subIssueSortOrder completedAt canceledAt ${PARENT_FIELDS} children(first:20){nodes{id state{type}}} relations(first:5){nodes{type relatedIssue{state{type}}}} inverseRelations(first:5){nodes{type issue{state{type}}}}}}}`;

// Every team's workflow states, for changing an issue's state straight from a row.
const TEAM_STATES_QUERY = "{teams(first:50){nodes{id states(first:50){nodes{id name type color position}}}}}";

// Status, progress, lead and dates of the projects listed, by id (mine) or by name (from issues).
const PROJECT_META_QUERY =
  "query($ids:[ID!],$names:[String!]){projects(first:100,filter:{or:[{id:{in:$ids}},{name:{in:$names}}]}){nodes{id name url color icon state progress priority health targetDate lead{name displayName}}}}";

// For editing a project: the workspace's project statuses and its active people.
const WORKSPACE_QUERY =
  "{projectStatuses{nodes{id name type color position}} users(first:250,filter:{active:{eq:true}}){nodes{id name displayName}}}";

const SEARCH_DEBOUNCE_MS = 450;
// The list reads page after page by itself up to here, so a broad search can't read the whole workspace.
const LIST_LIMIT = 1000;

export const readMethods = {
  async api(request, sp = this.sp) {
    const result = await exec(
      `${appHome()}/mods/linear-issues/bin/herdr-linear`,
      [JSON.stringify(request)],
      { cwd: sp?.machine ? undefined : sp?.folder },
    );
    let data;
    try {
      data = JSON.parse(result.stdout);
    } catch {
      throw new Error(result.stderr || "Linear helper returned invalid JSON");
    }
    if (result.code !== 0 || data.error)
      throw new Error(data.error || result.stderr || "Linear request failed");
    return data;
  },

  // Viewer and teams load once per panel: the team filter and the "Me" assignee.
  async ensureViewer() {
    if (this.me) return;
    const data = await this.api({ action: "viewer" });
    this.me = data.viewer;
    this.teams = data.teams ?? [];
  },

  searchChanged(cx) {
    const token = ++this.searchToken;
    this.rememberView();
    this.searchPending = true;
    const wasLoading = this.loading;
    this.listToken++;
    this.loading = false;
    cx.timer.after(duration(this.settings.refresh.search_debounce, SEARCH_DEBOUNCE_MS), (cx) => {
      if (token !== this.searchToken) return;
      const query = searchQuery(this.search.value());
      this.searchPending = false;
      if (wasLoading || query !== (this.serverSearch ?? "")) {
        this.serverSearch = query;
        this.loadList(cx);
      }
      cx.notify();
    });
    cx.notify();
  },

  // The list is the same in every space (my issues), so its cache isn't per space.
  listKey() {
    return `${this.scope}:${this.state}:${this.team}:${this.serverSearch ?? ""}`;
  },

  // A refresh re-reads page one and keeps any further pages already loaded.
  // shortcut: an item that left the filter stays until the next full load.
  loadList(cx, more = false, refresh = false) {
    if (!this.sp?.folder) return;
    this.rememberView();
    const token = ++this.listToken;
    const key = this.spaceKey;
    const list = this.listKey();
    this.loading = true;
    this.error = null;
    if (!more && !refresh) {
      this.items = this.cache[list]?.items ?? [];
      this.cursor = this.cache[list]?.cursor ?? "";
    }
    const request = {
      action: "list",
      scope: this.scope,
      state: this.state,
      team: this.team,
      search: this.serverSearch ?? "",
      cursor: more ? this.cursor : "",
    };
    cx.spawn(async (cx) => {
      try {
        await this.ensureViewer();
        if (!more) {
          this.loadProjects(cx);
          this.loadFavorites(cx);
          if (!this.teamStates) this.loadTeamStates(cx);
        }
        const data = await this.api(request);
        if (token !== this.listToken || key !== this.spaceKey) return;
        const keep = refresh && this.items.length > data.items.length;
        const merged = new Map((more || keep ? this.items : []).map((i) => [i.id, i]));
        for (const item of data.items) merged.set(item.id, item);
        this.items = [...merged.values()];
        if (!keep) this.cursor = data.cursor ?? "";
        this.cache[list] = { items: this.items, cursor: this.cursor };
        this.loadRowExtras(data.items, cx);
        if (!more) this.loadProjectMeta(cx);
        // Every page, without a "more" button: the next one starts as soon as this one is in.
        if (this.cursor && !keep && this.items.length < LIST_LIMIT) {
          this.loadList(cx, true);
          return;
        }
        this.refreshed = Date.now();
        this.lastUpdated = Date.now();
        // Only the first time: a branch change should show the list, not an old issue.
        const restore = this.reopenSaved ? this.restoreSelection : null;
        this.reopenSaved = false;
        this.restoreSelection = null;
        if (restore && !this.issue && !this.opening) this.openIssue(restore, cx);
        else this.rememberView();
      } catch (e) {
        if (token === this.listToken) {
          this.error = e.message;
          this.refreshed = Date.now();
        }
      } finally {
        if (token === this.listToken) {
          this.loading = false;
          this.listLoaded = true;
          cx.notify();
        }
      }
    });
  },

  // The viewer's own projects, so Projects can list the empty ones too.
  loadProjects(cx) {
    cx.spawn(async (cx) => {
      try {
        const data = await this.api({ action: "projects" });
        this.myProjects = data.items ?? [];
        this.loadProjectMeta(cx);
      } catch {
        // Projects with issues still show without this.
      } finally {
        cx.notify();
      }
    });
  },

  // For the Projects list. Read again with each list, as projects move on.
  loadProjectMeta(cx) {
    const ids = (this.myProjects ?? []).map((p) => p.id);
    const names = [...new Set(this.items.map((i) => i.project?.name).filter(Boolean))];
    if (!ids.length && !names.length) return;
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(PROJECT_META_QUERY, { ids, names });
        this.projectMeta = new Map((data.projects?.nodes ?? []).map((p) => [p.name, p]));
      } catch {
        // The list shows the names alone.
      } finally {
        cx.notify();
      }
    });
  },

  // What's starred in Linear: single issues and projects. Other favorites (views, cycles) are left out.
  loadFavorites(cx) {
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(FAVORITES_QUERY);
        const nodes = (data.favorites?.nodes ?? []).slice().sort((a, b) => a.sortOrder - b.sortOrder);
        this.favorites = {
          issues: nodes.filter((n) => n.issue).map((n) => n.issue),
          projects: nodes.filter((n) => n.project).map((n) => n.project),
        };
        this.favoritesError = null;
      } catch (e) {
        this.favoritesError = e.message;
      } finally {
        cx.notify();
      }
    });
  },

  // An issue read before shows at once from memory; the read then brings it up to date.
  openIssue(identifier, cx) {
    const token = ++this.detailToken;
    const key = this.spaceKey;
    this.issueCache ??= new Map();
    const cached = this.issueCache.get(identifier);
    if (cached && this.issue?.identifier !== identifier) {
      this.adoptIssue(cached);
      this.opening = null;
    }
    this.detailLoading = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        await this.ensureViewer();
        const issue = await this.api({ action: "detail", identifier });
        this.issueCache.set(identifier, issue);
        if (token !== this.detailToken || key !== this.spaceKey) return;
        this.adoptIssue(issue);
        this.loadIssueExtras(issue, cx);
        this.refreshed = Date.now();
      } catch (e) {
        if (token === this.detailToken) {
          this.error = e.message;
          this.refreshed = Date.now();
        }
      } finally {
        if (token === this.detailToken) {
          this.detailLoading = false;
          this.opening = null;
          cx.notify();
        }
      }
    });
  },

  // Read once per panel, the first time a project opens.
  loadWorkspace(cx) {
    if (this.workspaceLoading || this.projectStatuses) return;
    this.workspaceLoading = true;
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(WORKSPACE_QUERY);
        this.projectStatuses = [...(data.projectStatuses?.nodes ?? [])].sort((a, b) => a.position - b.position);
        this.orgUsers = [...(data.users?.nodes ?? [])].sort((a, b) => person(a).localeCompare(person(b), undefined, { sensitivity: "base" }));
      } catch {
        // The project's pills stay without choices until the next try.
      } finally {
        this.workspaceLoading = false;
        cx.notify();
      }
    });
  },

  // Read once per panel; a team's states rarely change.
  loadTeamStates(cx) {
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(TEAM_STATES_QUERY);
        this.teamStates = new Map((data.teams?.nodes ?? []).map((team) => [team.id, team.states.nodes]));
      } catch {
        // Row states stay as icons only.
      } finally {
        cx.notify();
      }
    });
  },

  // A hundred at a time, Linear's limit for one read of this size. Rows show without them meanwhile.
  loadRowExtras(items, cx) {
    this.rowExtras ??= new Map();
    const ids = items.map((issue) => issue.id);
    cx.spawn(async (cx) => {
      try {
        for (let at = 0; at < ids.length; at += 100) {
          const data = await linearQuery(ROW_EXTRAS_QUERY, { ids: ids.slice(at, at + 100) });
          for (const node of data.issues?.nodes ?? []) this.rowExtras.set(node.id, node);
        }
      } catch {
        // Rows still show, without badges or nesting.
      } finally {
        cx.notify();
      }
    });
  },

  // Re-read with each load of the issue, so Activity follows changes made here.
  loadIssueExtras(issue, cx) {
    this.issueExtras ??= new Map();
    cx.spawn(async (cx) => {
      try {
        const data = await linearQuery(ISSUE_EXTRAS_QUERY, { id: issue.id });
        this.issueExtras.set(issue.id, data.issue);
      } catch {
        // The page still shows without the extras.
      } finally {
        cx.notify();
      }
    });
  },

  refresh(cx) {
    this.loadBranchIssues(cx);
    // Only what's on screen, to spare API quota, plus once for the tab's count.
    if (this.view === "all" || this.view === "projects" || !this.listLoaded) this.loadList(cx, false, this.listLoaded);
    if (this.issue) this.openIssue(this.issue.identifier, cx);
    else if (this.view === "projects" && this.openProject) this.loadProjectDetail(this.openProject, cx, true);
  },
};
