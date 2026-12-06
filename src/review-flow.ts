// The review wizard's backend: what to review (local changes or a GitLab merge request), a read-only agent of its own, and the state that the panel shows. The mechanism is in `code-review.ts`.
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import type { AgentEvent, AgentProcess } from "./acp/agent";
import { RunText, toolStep } from "./chats";
import { reviewText, runReview, type ReviewTarget } from "./code-review";
import { gitDiff, promptBlocks } from "./context";
import { getMergeRequest, listMergeRequests, parseRemote, pickRemote, type NamedRemote } from "./gitlab";
import { parseRemembered } from "./model-memory";
import { DIFF_URI, REVIEW_URI, type Attachment, type HistoryEntry, type ReviewModel, type ReviewResult, type ReviewRole, type ReviewSource, type ReviewState, type ReviewStep, type ToolInfo, type ToWebview } from "./protocol";
import { checkoutCommit, checkoutMergeRequest, listBranches, listRemotes, resolveCompare, upstreamBase, type Checkout } from "./review-source";
import { mergeToolCall } from "./tools";

export interface ReviewHost {
  root(): { path: string } | undefined;
  secrets: vscode.SecretStorage;
  /** The workspace state. It keeps the model of each role, apart from the model that the chats remember (`beam.lastModel`). */
  memory: vscode.Memento;
  output: vscode.OutputChannel;
  startAgent(cwd: string, onEvent: (event: AgentEvent) => void): Promise<AgentProcess>;
  /** Keeps a review's session out of the chat history, because the CLI lists it like a chat. */
  hideSession(sessionId: string): Promise<void>;
  post(message: ToWebview): void;
  /** Adds the attachments to the active chat's input box. */
  attach(attachments: Attachment[]): Promise<void>;
  /** Shows the panel of the Prism tab `id`. */
  reveal(id: string): Promise<void>;
  /** Whether the user is currently looking at the panel of Prism tab `id`. Absent when the tab has no panel of its own. */
  watching?(id: string): boolean | undefined;
  /** Set for the flow of a chat's inline card: no history entry and no notification, because the thread shows it. */
  chatId?: string;
  /** With `chatId`: the chat's model, which both roles of the card start at. */
  chatModel?: ReviewModel;
  /** A run ended and its agent is gone: with the result when it finished, without one when it was cancelled or failed. */
  ended?(result?: ReviewResult): void;
}

interface SavedReview {
  id: string;
  /** ISO time of the finish. */
  at: string;
  result: ReviewResult;
}

interface Run {
  cancelled: boolean;
  agent?: AgentProcess;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class ReviewFlow {
  static readonly tokenSecret = "beam.gitlabToken";
  static readonly modelsKey = "beam.reviewModels";
  /** The workspace state key of the remote that the user picked when the clone has several. */
  static readonly remoteKey = "beam.reviewRemote";
  /** The workspace state key of the finished reviews, newest first. */
  static readonly savedKey = "beam.reviewHistory";
  /** shortcut: the oldest review drops out, add a delete button if that is ever missed. */
  static readonly savedMax = 20;
  /** The saved review that this tab shows. */
  savedId?: string;
  private state?: ReviewState;
  /** The user looks at this Prism tab. A review goes on when not, and the extension tells the user when it ends. */
  private shown = false;
  private disposed = false;
  private run?: Run;
  /** Counts the pick steps, so the answer of a slow GitLab list cannot replace a newer step. */
  private picks = 0;
  /** A card's picks: they start at the chat's model and are not saved. A tab has none and saves its picks for the workspace. */
  private own?: Partial<Record<ReviewRole, ReviewModel>>;
  /** What the pick step reviews without asking. */
  private preset?: ReviewSource;

  constructor(
    private readonly host: ReviewHost,
    readonly id: string,
  ) {
    if (host.chatId) this.own = host.chatModel ? { reviewer: host.chatModel, verifier: host.chatModel } : {};
  }

  /** Shows a running or finished review as it is. Without one, or with `fresh`, it shows the pick step, which asks only for the models with `preset`. A running review stays. */
  async open(fresh = false, preset?: ReviewSource): Promise<void> {
    this.shown = true;
    if (!this.run) this.preset = preset;
    const keep = this.state !== undefined && this.state.phase !== "pick" && (!fresh || this.run !== undefined);
    // The tab comes to the front on this message, so a pick step that is up shows at once and reads git again behind it.
    if (this.state && (keep || this.state.phase === "pick")) this.show(this.state);
    if (!keep) await this.pick();
  }

  close(): void {
    this.shown = false;
  }

  /** The chat that shows this flow as a card, none for a tab. */
  get chatId(): string | undefined {
    return this.host.chatId;
  }

  get running(): boolean {
    return this.run !== undefined;
  }

  /** The tab closed: the review stops and the flow posts no more. */
  dispose(): void {
    this.shown = false;
    this.disposed = true;
    this.cancel();
  }

  /** The webview reloaded and has no tabs: it gets the step again. */
  resend(): void {
    if (this.state) this.show(this.state);
  }

  private static saved(memory: vscode.Memento): SavedReview[] {
    const list = memory.get<SavedReview[]>(ReviewFlow.savedKey);
    return Array.isArray(list) ? list : [];
  }

  /** The finished reviews of this workspace as history entries, newest first. */
  static history(memory: vscode.Memento): HistoryEntry[] {
    return ReviewFlow.saved(memory).map(({ id, at, result }) => ({ sessionId: id, title: result.subject, updatedAt: at, current: false, review: true }));
  }

  /** A running review as a history entry. It is saved only when it ends, so until then its tab is the way back to it. */
  live(): HistoryEntry | undefined {
    if (this.state?.phase !== "running" || this.host.chatId) return undefined;
    return { sessionId: this.id, title: this.state.subject || "Prism", updatedAt: new Date(this.state.started).toISOString(), current: false, review: true, open: this.id };
  }

  /** Makes this tab show a saved review. False when it is gone. */
  load(id: string): boolean {
    const saved = ReviewFlow.saved(this.host.memory).find((entry) => entry.id === id);
    if (!saved) return false;
    this.state = { phase: "done", result: saved.result };
    this.savedId = id;
    return true;
  }

  /** Stores the token. Returns whether there is one now. */
  static async setToken(secrets: vscode.SecretStorage): Promise<boolean> {
    const token = await vscode.window.showInputBox({
      title: "beam: GitLab token",
      prompt: "A personal access token with the read_api scope. beam reads merge requests with it, never writes, and keeps it in VS Code's secret storage.",
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) => (value.trim() ? undefined : "Enter a token, or press Escape to cancel."),
    });
    if (!token?.trim()) return false;
    await secrets.store(ReviewFlow.tokenSecret, token.trim());
    return true;
  }

  static clearToken(secrets: vscode.SecretStorage): Thenable<void> {
    return secrets.delete(ReviewFlow.tokenSecret);
  }

  /** A pick step reads the token and the list again. */
  async refresh(): Promise<void> {
    if (this.state?.phase === "pick") await this.pick();
  }

  /** The model of each role in this workspace. */
  private models(): Partial<Record<ReviewRole, ReviewModel>> {
    if (this.own) return this.own;
    const saved = (this.host.memory.get(ReviewFlow.modelsKey) ?? {}) as Record<string, unknown>;
    const reviewer = parseRemembered(saved.reviewer);
    const verifier = parseRemembered(saved.verifier);
    return { ...(reviewer ? { reviewer } : {}), ...(verifier ? { verifier } : {}) };
  }

  /** An empty `model` removes the pick. */
  async setModel(role: ReviewRole, model: string, level?: { id: string; value: string }): Promise<void> {
    const { [role]: _old, ...others } = this.models();
    const models = model ? { ...others, [role]: { model, values: level ? { [level.id]: level.value } : {} } } : others;
    if (this.own) this.own = models;
    else await this.host.memory.update(ReviewFlow.modelsKey, models);
    if (this.state?.phase === "pick") this.set({ ...this.state, models: this.models() });
  }

  cancel(): void {
    if (!this.run) return;
    this.run.cancelled = true;
    this.run.agent?.dispose();
  }

  /** Puts the findings of a finished review into the active chat's input box. */
  async send(): Promise<void> {
    if (this.state?.phase !== "done") return;
    await this.host.attach([{ kind: "text", uri: REVIEW_URI, text: reviewText(this.state.result), detail: this.state.result.subject }]);
  }

  private savedRemote(): string | undefined {
    const saved = this.host.memory.get(ReviewFlow.remoteKey);
    return typeof saved === "string" ? saved : undefined;
  }

  /** The user picked the remote whose merge requests the GitLab tab lists. */
  async setRemote(name: string): Promise<void> {
    await this.host.memory.update(ReviewFlow.remoteKey, name);
    if (this.state?.phase === "pick") await this.pick();
  }

  /** Runs from the pick step, or from no step at all when the agent named what to review. */
  async start(source: ReviewSource): Promise<void> {
    const root = this.host.root()?.path;
    if (!root || this.run || (this.state && this.state.phase !== "pick")) return;
    const run: Run = { cancelled: false };
    this.run = run;
    const started = Date.now();
    let subject = "";
    let checkout: Checkout | undefined;
    let failure: string | undefined;
    let outcome: ReviewResult | undefined;
    let prepares = source.kind === "mr";
    let facts: Array<[string, string]> | undefined;
    const sha = (commit: string) => commit.slice(0, 10);
    const step = (next: ReviewStep) => this.set({ phase: "running", subject, step: next, started, checkout: prepares, facts });
    const live = () => {
      if (run.cancelled) throw new Error("cancelled");
    };
    try {
      let cwd = root;
      let diff: Awaited<ReturnType<typeof gitDiff>>;
      let target: ReviewTarget;
      if (source.kind === "mr") {
        subject = `Merge request !${source.iid}`;
        step("prepare");
        const remotes = await gitlabRemotes(root);
        const remote = pickRemote(remotes, source.remote, source.project, this.savedRemote());
        const token = await this.host.secrets.get(ReviewFlow.tokenSecret);
        if (!remotes.length) throw new Error("beam needs a git remote on GitLab.");
        if (!remote) {
          if (source.remote) throw new Error(`This clone has no remote named ${source.remote}.`);
          const fit = source.project ? remotes.filter((each) => each.project.toLowerCase() === source.project!.toLowerCase()) : remotes;
          if (!fit.length) throw new Error(`Merge request !${source.iid} is in ${source.project}, but no remote of this clone is.`);
          throw new Error(`This clone has several remotes (${fit.map((each) => each.name).join(", ")}). Pick one under GitLab.`);
        }
        if (!token) throw new Error("beam needs the GitLab token.");
        if (source.project && source.project.toLowerCase() !== remote.project.toLowerCase()) throw new Error(`Merge request !${source.iid} is in ${source.project}, but the remote ${remote.name} is ${remote.project}.`);
        const detail = await getMergeRequest(remote, token, source.iid);
        live();
        subject = `Merge request !${source.iid}: ${detail.title}`;
        facts = [["Reviewing", `Branch ${detail.source}`], ["Against", `${detail.target}, at merge base ${sha(detail.base)}`]];
        step("prepare");
        checkout = await checkoutMergeRequest(root, remote.name, source.iid, detail.base);
        ({ cwd, diff } = checkout);
        target = { subject: `merge request !${source.iid} "${detail.title}", branch ${detail.source} into ${detail.target}`, intent: [detail.title, detail.description].filter(Boolean).join("\n\n") };
      } else if (source.kind === "compare") {
        const { mergeBase, headSha, current } = await resolveCompare(root, source.base, source.head);
        live();
        if (source.head && source.head !== current) {
          subject = `${source.head} against ${source.base}`;
          prepares = true;
          facts = [["Reviewing", `${source.head}, its commits since it left ${source.base}`], ["Against", `${source.base}, at merge base ${sha(mergeBase)}`]];
          step("prepare");
          checkout = await checkoutCommit(root, headSha, mergeBase, `compare ${source.head}`);
          ({ cwd, diff } = checkout);
          target = { subject: `the branch ${source.head} against ${source.base}, its commits since it left ${source.base}` };
        } else {
          subject = `${current} against ${source.base}, and uncommitted changes`;
          facts = [["Reviewing", `${current}, its commits since it left ${source.base}, and uncommitted changes`], ["Against", `${source.base}, at merge base ${sha(mergeBase)}`]];
          diff = await gitDiff(root, mergeBase);
          target = { subject: `the branch ${current} against ${source.base}, its commits since it left ${source.base}, and the uncommitted changes` };
        }
      } else {
        const since = source.kind === "branch" ? await upstreamBase(root) : undefined;
        if (source.kind === "branch" && !since) throw new Error("This branch has nothing unpushed.");
        subject = since ? `Commits since ${since.upstream}, and uncommitted changes` : "Uncommitted changes";
        facts = since ? [["Reviewing", "Commits not pushed yet, and uncommitted changes"], ["Against", `${since.upstream}, at ${sha(since.base)}`]] : [["Reviewing", "Staged, unstaged and new files"], ["Against", "HEAD, the last commit"]];
        diff = await gitDiff(root, since?.base);
        target = { subject: since ? `the commits since ${since.upstream} and the uncommitted changes` : "the uncommitted changes" };
      }
      if (!diff) throw new Error("The diff is empty, so there is nothing to review.");
      live();
      if (diff.detail) facts = [...(facts ?? []), ["Changes", diff.detail]];
      step("review");

      const replies = new Map<string, RunText>();
      const tools = new Map<string, ToolInfo>();
      const activity = (text: string) => {
        if (this.state?.phase === "running" && this.state.activity !== text) this.set({ ...this.state, activity: text });
      };
      const agent = (run.agent = await this.host.startAgent(cwd, (event) => collect(event, replies, tools, cwd, activity)));
      // A cancel during the start found no agent to dispose.
      live();
      const attachments: Attachment[] = [{ kind: "text", uri: DIFF_URI, text: diff.text, detail: diff.detail }];
      // Each prompt gets a new session, so the verifier has none of the reviewer's context, and each session is checked to be in Ask mode: a review must not change files.
      const ask = async (prompt: string, role: ReviewRole): Promise<string> => {
        const { sessionId } = await agent.newSession(cwd);
        const reply = new RunText();
        replies.set(sessionId, reply);
        // The CLI keeps one model for the whole process, so each session sets its own before its prompt. A role with no pick keeps the CLI's model; the chats' remembered model plays no part.
        const model = this.models()[role];
        this.host.output.appendLine(`[review] ${role} on ${model?.model ?? "the CLI's model"}`);
        if (model) {
          await agent.setConfigOption(sessionId, "model", model.model).catch((error: unknown) => {
            throw new Error(`The Cursor CLI can't use the model ${model.model} for the ${role}: ${message(error)}`);
          });
          // A parameter that the model does not list is skipped.
          for (const [id, value] of Object.entries(model.values)) await agent.setConfigOption(sessionId, id, value).catch(() => undefined);
        }
        const { configOptions } = await agent.setConfigOption(sessionId, "mode", "ask");
        if ((configOptions?.find((option) => option.id === "mode") as { currentValue?: string } | undefined)?.currentValue !== "ask") throw new Error("The Cursor CLI did not switch to Ask mode, so beam stopped the review before the agent could change files.");
        // Only a session of the agent root reaches the history, and only a prompted one is stored; hiding is cosmetic, so a failure must not lose the review.
        if (cwd === root) await this.host.hideSession(sessionId).catch((error: unknown) => this.host.output.appendLine(`[review] could not hide ${sessionId} from the history: ${message(error)}`));
        await agent.prompt(sessionId, await promptBlocks(prompt, attachments, cwd));
        this.host.output.appendLine(`[review] ${role} reply, ${reply.text.length} chars, ends: ${JSON.stringify(reply.text.slice(-300))}`);
        return reply.text;
      };
      const result = await runReview(ask, target, step);
      live();
      const finished = { ...result, subject };
      this.savedId = randomUUID();
      this.set({ phase: "done", result: finished });
      outcome = finished;
      // A failed save must not lose the review that the tab shows.
      await Promise.resolve(this.host.memory.update(ReviewFlow.savedKey, [{ id: this.savedId, at: new Date().toISOString(), result: finished }, ...ReviewFlow.saved(this.host.memory)].slice(0, ReviewFlow.savedMax))).then(undefined, () => undefined);
      const seen = this.host.watching?.(this.id) ?? this.shown;
      if (!seen && !this.host.chatId) this.notify(subject, result.findings.length);
    } catch (error) {
      if (!run.cancelled) {
        failure = message(error);
        this.host.output.appendLine(`[review] ${failure}`);
      }
    } finally {
      run.agent?.dispose();
      await checkout?.cleanup();
      this.run = undefined;
      if (!this.disposed) this.host.ended?.(outcome);
    }
    if (this.disposed || (!run.cancelled && failure === undefined)) return;
    // After a failure the user picks what to review; a cancel keeps the preset.
    if (failure !== undefined) this.preset = undefined;
    await this.pick(failure);
  }

  private notify(subject: string, findings: number): void {
    void vscode.window.showInformationMessage(`beam review finished: ${subject} (${findings} ${findings === 1 ? "finding" : "findings"})`, "View").then(async (choice) => {
      if (choice !== "View") return;
      await this.host.reveal(this.id);
      await this.open();
    });
  }

  private set(state: ReviewState): void {
    this.state = state;
    if (state.phase !== "done") this.savedId = undefined;
    this.show(state);
  }

  private show(state: ReviewState): void {
    if (!this.disposed) this.host.post({ type: "review", reviewId: this.id, state, front: this.shown, ...(this.savedId ? { savedId: this.savedId } : {}) });
  }

  /** What can be reviewed: the local changes at once, then the open merge requests when the GitLab token is there. */
  private async pick(error?: string): Promise<void> {
    const pick = ++this.picks;
    // Stale while revalidate: the list that is up stays until the new one comes.
    const earlier = this.state?.phase === "pick" ? this.state.gitlab : null;
    const root = this.host.root()?.path;
    if (!root) return this.set({ phase: "pick", models: this.models(), local: {}, gitlab: null, error: "Open a folder or workspace first." });
    // Git takes a while in a big repo: show the screen first, then fill it. A pick step that is already up keeps its content.
    if (this.state?.phase !== "pick") this.set({ phase: "pick", models: this.models(), local: {}, gitlab: null, loading: true, ...(error ? { error } : {}), ...(this.preset ? { source: this.preset } : {}) });
    const [uncommitted, since, branches, remotes, token] = await Promise.all([
      gitDiff(root, "HEAD", undefined, true).catch(() => undefined),
      upstreamBase(root),
      listBranches(root),
      gitlabRemotes(root),
      this.host.secrets.get(ReviewFlow.tokenSecret).then((value) => value, () => undefined),
    ]);
    const remote = pickRemote(remotes, undefined, undefined, this.savedRemote());
    const branch = since ? { upstream: since.upstream, detail: (await gitDiff(root, since.base, undefined, true).catch(() => undefined))?.detail ?? "" } : undefined;
    // A review that started meanwhile keeps its step.
    if (pick !== this.picks || this.state?.phase !== "pick") return;
    const stale = token && earlier?.project === remote?.project ? earlier?.requests : undefined;
    const gitlab = remote ? { host: new URL(remote.origin).host, project: remote.project, remote: remote.name, token: Boolean(token), ...(stale ? { requests: stale } : {}) } : null;
    const local = { ...(uncommitted ? { uncommitted: uncommitted.detail } : {}), ...(branch ? { branch } : {}) };
    // A preset without changes falls back: the uncommitted changes to the unpushed commits, then to the whole pick step.
    let source = this.preset;
    if (source?.kind === "uncommitted" && !local.uncommitted) source = local.branch ? { kind: "branch" } : undefined;
    if (source?.kind === "branch" && !local.branch) source = undefined;
    const base: ReviewState = { phase: "pick", models: this.models(), local, gitlab, ...(remotes.length > 1 ? { remotes: remotes.map((each) => each.name) } : {}), ...(branches ? { branches } : {}), ...(error ? { error } : {}), ...(source ? { source } : {}) };
    this.set(base);
    if (!remote || !token || !gitlab) return;
    const listed = await listMergeRequests(remote, token).then(
      (requests) => ({ ...gitlab, requests }),
      (failure: unknown) => {
        this.host.output.appendLine(`[review] ${message(failure)}`);
        return { ...gitlab, error: message(failure) };
      },
    );
    if (pick === this.picks && this.state?.phase === "pick") this.set({ ...this.state, gitlab: listed });
  }
}

/** The remotes whose URL names a server and a project. */
async function gitlabRemotes(root: string): Promise<NamedRemote[]> {
  return (await listRemotes(root)).flatMap(({ name, url }) => {
    const remote = parseRemote(url);
    return remote ? [{ ...remote, name }] : [];
  });
}

/** The text of the parent agent's final message, by session. Tool calls and thoughts end the run, as in a chat. `activity` gets what the agent does now. */
function collect(event: AgentEvent, replies: Map<string, RunText>, tools: Map<string, ToolInfo>, root: string, activity: (text: string) => void): void {
  if (event.kind !== "update") return;
  const { sessionId, update } = event.notification;
  const reply = replies.get(sessionId);
  if (!reply) return;
  if (update.sessionUpdate === "agent_message_chunk") {
    if (update.content.type === "text") reply.message(update.content.text);
    activity("Writing the answer");
  } else if (update.sessionUpdate === "agent_thought_chunk") {
    reply.interrupt();
    activity("Thinking");
  } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
    if (update.sessionUpdate === "tool_call") reply.interrupt();
    const tool = mergeToolCall(tools.get(update.toolCallId), update);
    tools.set(update.toolCallId, tool);
    activity(toolStep(tool, root));
  }
}

