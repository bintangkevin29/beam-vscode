import type { ReactNode } from "react";
import { post } from "./vscode";

/** VS Code opens every clicked `<a href>` itself, so a file link must have no `href`. `className` adds to `file-link`. */
export function FileLink({ path, title = path, className, children }: { path: string; title?: string; className?: string; children: ReactNode }) {
  return (
    <a
      className={className ? `file-link ${className}` : "file-link"}
      role="link"
      tabIndex={0}
      title={title}
      onClick={() => post({ type: "open-file", path })}
      onKeyDown={(event) => event.key === "Enter" && post({ type: "open-file", path })}
    >
      {children}
    </a>
  );
}
