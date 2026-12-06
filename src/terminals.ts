import * as vscode from "vscode";
import type { TerminalCommand } from "./context";

/** Raw data with escape sequences. An attachment keeps less. */
const MAX_RAW_CHARS = 200_000;

export interface RecordedCommand extends TerminalCommand {
  id: number;
}

interface Recording {
  id: number;
  terminal: vscode.Terminal;
  execution: vscode.TerminalShellExecution;
  /** The command line at the start. */
  command: string;
  output: string;
  running: boolean;
  exitCode?: number;
}

/** VS Code offers no API to read a terminal's buffer, so beam records the output of each terminal's last command through shell integration while the command runs. */
export class TerminalRecorder implements vscode.Disposable {
  private readonly last = new Map<vscode.Terminal, Recording>();
  private nextId = 1;
  private readonly disposables: vscode.Disposable[];

  constructor() {
    this.disposables = [
      vscode.window.onDidStartTerminalShellExecution(({ terminal, execution }) => void this.record(terminal, execution)),
      vscode.window.onDidEndTerminalShellExecution(({ terminal, execution, exitCode }) => {
        const recording = this.last.get(terminal);
        if (recording?.execution !== execution) return;
        recording.running = false;
        recording.exitCode = exitCode;
      }),
      vscode.window.onDidCloseTerminal((terminal) => this.last.delete(terminal)),
    ];
  }

  /** The last command of each terminal, newest first. */
  commands(): RecordedCommand[] {
    return [...this.last.values()].sort((a, b) => b.id - a.id).map(snapshot);
  }

  latest(terminal: vscode.Terminal): RecordedCommand | undefined {
    const recording = this.last.get(terminal);
    return recording && snapshot(recording);
  }

  get(id: number): RecordedCommand | undefined {
    return this.commands().find((command) => command.id === id);
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
    this.last.clear();
  }

  private async record(terminal: vscode.Terminal, execution: vscode.TerminalShellExecution): Promise<void> {
    const command = execution.commandLine.value.trim();
    // An Enter without a command would replace the last real command.
    if (!command) return;
    // `read` returns only the data written after its first call, so it must run before any await.
    const stream = execution.read();
    const recording: Recording = { id: this.nextId++, terminal, execution, command, output: "", running: true };
    this.last.set(terminal, recording);
    try {
      for await (const data of stream) recording.output = (recording.output + data).slice(-MAX_RAW_CHARS);
    } catch {
      // The terminal closed.
    }
  }
}

/** The command line can become more accurate after the command ends, so it is read now. It can also become empty, as for a command that started before the prompt was ready. */
function snapshot({ id, terminal, execution, command, output, running, exitCode }: Recording): RecordedCommand {
  const cwd = execution.cwd && (execution.cwd.scheme === "file" ? execution.cwd.fsPath : execution.cwd.toString());
  return { id, command: execution.commandLine.value.trim() || command, terminal: terminal.name, cwd, output, running, exitCode };
}
