import path from "node:path";
import * as vscode from "vscode";
import { ChatController } from "./chat";
import { reapOrphans } from "./orphans";
import { TerminalRecorder } from "./terminals";

// Inline text after the line and a hover, because a CodeLens adds a row above the line and pushes the editor down.
function selectionHint(): vscode.Disposable[] {
  const key = process.platform === "darwin" ? "⌘⌥L" : "Ctrl+Alt+L";
  const hint = vscode.window.createTextEditorDecorationType({
    after: { contentText: `  ${key} Add to beam`, color: new vscode.ThemeColor("editorCodeLens.foreground"), fontStyle: "italic" },
  });
  const hover = new vscode.MarkdownString(`[$(comment-discussion) Add to beam](command:beam.addSelection) (${key})`, true);
  hover.isTrusted = { enabledCommands: ["beam.addSelection"] };
  const update = (editor: vscode.TextEditor | undefined) => {
    if (!editor || editor.document.uri.scheme !== "file") return;
    const selection = editor.selection;
    if (selection.isEmpty) return editor.setDecorations(hint, []);
    const end = editor.document.lineAt(selection.end.character === 0 && selection.end.line > selection.start.line ? selection.end.line - 1 : selection.end.line).range.end;
    editor.setDecorations(hint, [{ range: new vscode.Range(end, end) }, { range: selection, hoverMessage: hover, renderOptions: { after: { contentText: "" } } }]);
  };
  return [
    hint,
    vscode.window.onDidChangeTextEditorSelection((event) => update(event.textEditor)),
    vscode.window.onDidChangeActiveTextEditor(update),
  ];
}

export function activate(context: vscode.ExtensionContext): { chat: ChatController } {
  const output = vscode.window.createOutputChannel("beam");
  // beam activates at startup only for this: a command's output can be read only while the command runs.
  const terminals = new TerminalRecorder();
  // A SIGKILL of the extension host skips `dispose`, and the agent process then runs on, a review included. Stop what an earlier run left.
  const agentsFile = path.join(context.globalStorageUri.fsPath, "agents.txt");
  void reapOrphans(agentsFile).then((pids) => pids.length && output.appendLine(`[agent] stopped ${pids.length} agent process(es) that an earlier run left: ${pids.join(", ")}`), () => undefined);
  const chat = new ChatController(context.extensionUri, output, context.secrets, terminals, context.workspaceState, context.globalState, undefined, agentsFile);

  context.subscriptions.push(
    output,
    terminals,
    chat,
    vscode.window.registerWebviewViewProvider(ChatController.viewId, { resolveWebviewView: (view) => chat.resolveHome(view) }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewPanelSerializer(ChatController.editorViewType, chat),
    vscode.commands.registerCommand("beam.openChatInEditor", () => chat.openEditor()),
    vscode.workspace.registerTextDocumentContentProvider(ChatController.beforeScheme, chat),
    vscode.commands.registerCommand("beam.openChat", async () => void (await chat.revealTarget())),
    vscode.commands.registerCommand("beam.newAgent", () => chat.openEditor()),
    vscode.commands.registerCommand("beam.closeAgent", () => {
      const active = chat.activeChat();
      if (active) chat.closeChat(active.id);
    }),
    vscode.commands.registerCommand("beam.resetChat", () => {
      const active = chat.activeChat();
      if (active) return chat.resetChat(active.id);
    }),
    vscode.commands.registerCommand("beam.nextAgent", () => chat.cycleChat(1)),
    vscode.commands.registerCommand("beam.previousAgent", () => chat.cycleChat(-1)),
    vscode.commands.registerCommand("beam.insertFilePath", (uri?: vscode.Uri) => chat.insertFilePath(uri)),
    vscode.commands.registerCommand("beam.addSelection", () => chat.addSelection()),
    ...selectionHint(),
    vscode.commands.registerCommand("beam.addProblems", () => chat.addProblems()),
    vscode.commands.registerCommand("beam.addTerminalOutput", () => chat.addTerminalOutput()),
    vscode.commands.registerCommand("beam.addGitDiff", () => chat.addGitDiff()),
    // The explorer passes the clicked item and the selected items; the editor tab menu passes only the file.
    vscode.commands.registerCommand("beam.addFile", (uri?: vscode.Uri, uris?: vscode.Uri[]) => {
      const active = vscode.window.activeTextEditor?.document.uri;
      return chat.attachFiles(uris?.length ? uris : uri ? [uri] : active ? [active] : []);
    }),
    vscode.commands.registerCommand("beam.restartAgent", () => chat.restart()),
    vscode.commands.registerCommand("beam.showHistory", () => chat.showHistory()),
    vscode.commands.registerCommand("beam.reviewChanges", () => chat.openReview()),
    vscode.commands.registerCommand("beam.setGitlabToken", () => chat.setGitlabToken()),
    vscode.commands.registerCommand("beam.clearGitlabToken", () => chat.clearGitlabToken()),
    vscode.commands.registerCommand("beam.setApiKey", () => chat.setApiKey()),
    vscode.commands.registerCommand("beam.clearApiKey", () => chat.clearApiKey()),
    vscode.commands.registerCommand("beam.showAgentRoot", () => {
      const root = chat.resolveRoot();
      const message = root
        ? `beam agent root: ${root.path} (${root.source === "detected" ? `auto-detected via ${root.marker}` : root.source === "setting" ? "from beam.agentRoot" : "first workspace folder"})`
        : "beam: open a folder or workspace first.";
      void vscode.window.showInformationMessage(message);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      // A restart closes every chat, and these settings reach only agent processes and sessions that start later or update the webview live.
      if (
        event.affectsConfiguration("beam.coauthor") ||
        event.affectsConfiguration("beam.model") ||
        event.affectsConfiguration("beam.accentColor") ||
        event.affectsConfiguration("beam.doodle") ||
        event.affectsConfiguration("beam.whip")
      ) chat.postSettings();
      else if (event.affectsConfiguration("beam")) chat.restart();
      if (event.affectsConfiguration("workbench.iconTheme")) void chat.postIconTheme();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => chat.restart()),
    context.secrets.onDidChange((event) => {
      if (event.key === ChatController.apiKeySecret) chat.restart();
    }),
  );
  return { chat };
}

export function deactivate(): void {}
