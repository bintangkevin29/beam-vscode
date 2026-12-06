import { DIFF_URI, PROBLEMS_URI, isPasteUri, isPlanUri, isQuoteUri, textLabel, type Attachment } from "../protocol";
import { FileIcon } from "./file-icon";
import { FileLink } from "./file-link";
import { Icon, type IconName } from "./icons";
import { baseName, dataUrl, relativeTo } from "./util";

/** The icon of a chip: a thumbnail, the file's badge, or a symbol for the text that has no file. */
function ChipIcon({ attachment, label }: { attachment: Attachment; label: string }) {
  if (attachment.kind === "image") return <img src={dataUrl(attachment)} alt="" />;
  if (attachment.kind === "file") return <FileIcon name={attachment.path} folder={attachment.folder} size={14} />;
  if (attachment.uri.startsWith("file:")) return <FileIcon name={label.replace(/:\d+(?:-\d+)?$/, "")} size={14} />;
  const name: IconName = attachment.uri === PROBLEMS_URI ? "bug" : attachment.uri === DIFF_URI ? "branch" : isPasteUri(attachment.uri) ? "copy" : isPlanUri(attachment.uri) ? "list" : isQuoteUri(attachment.uri) ? "message" : "terminal";
  return <Icon name={name} size={13} className="chip-ic" />;
}

/** One attachment as a chip. A file or a selection chip opens its file; `onOpen` makes a static chip clickable (e.g. image preview); `onRemove` adds the × button (the composer passes it, user messages do not). */
export function AttachmentChip({ attachment, rootPath, onRemove, onOpen }: { attachment: Attachment; rootPath: string | undefined; onRemove?: () => void; onOpen?: () => void }) {
  const label = attachment.kind === "image" ? attachment.name : attachment.kind === "text" ? textLabel(attachment.uri) : `${baseName(attachment.path)}${attachment.folder ? "/" : ""}`;
  const title = attachment.kind === "image" ? attachment.name : attachment.kind === "text" ? (attachment.detail ?? label) : relativeTo(attachment.path, rootPath);
  if (onOpen && !onRemove) {
    return (
      <button type="button" className="chip static" title={`Preview ${title}`} onClick={onOpen}>
        <ChipIcon attachment={attachment} label={label} />
        <span>{label}</span>
      </button>
    );
  }
  // A selection chip opens its file at the selected lines.
  const link = attachment.kind === "file" ? (attachment.folder ? undefined : attachment.path) : attachment.kind === "text" && attachment.uri.startsWith("file:") ? attachment.uri : undefined;
  return (
    <span className={onRemove ? "chip" : "chip static"} title={title}>
      <ChipIcon attachment={attachment} label={label} />
      {link ? (
        <FileLink path={link} title={title}>
          {label}
        </FileLink>
      ) : (
        <span>{label}</span>
      )}
      {onRemove && (
        <button type="button" className="chip-remove" aria-label={`Remove ${label}`} title="Remove" onClick={onRemove}>
          <Icon name="x" size={11} />
        </button>
      )}
    </span>
  );
}
