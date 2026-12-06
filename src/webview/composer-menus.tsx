import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { effortLabel, optionByCategory, type ModelControls } from "../models";
import { DELIVERIES, DIFF_URI, PROBLEMS_URI, textLabel, type ConfigSelect, type ContextOption, type ContextUsage, type Delivery, type FileAttachment, type ModelCatalog, type SlashCommand } from "../protocol";
import { byBrand, DELIVERY_INFO, filterCommands, menuLeft, modeInfo, modelBrand, rootName, splitMatch } from "./composer-lib";
import { formatTokens, freeTokens, levelOf, percentLabel, slices, usageTitle } from "./context-lib";
import { FileIcon } from "./file-icon";
import { Icon, type IconName } from "./icons";
import { ModelLogo } from "./model-logo";
import { relativeTo } from "./util";

/** An upward menu that opens above its button and stays inside the composer, which is its positioned parent. With `focus`, the current row takes the focus, so the arrow keys and Enter work. Escape is handled by the composer. `onLeave` fires when the pointer leaves the menu and its children. */
export function Pop({ anchor, className, label, focus, onLeave, children }: { anchor: RefObject<HTMLElement | null>; className?: string; label: string; focus: boolean; onLeave?: () => void; children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menu.current;
    const container = element?.offsetParent;
    if (element && container && anchor.current) element.style.left = `${menuLeft(anchor.current.offsetLeft, element.offsetWidth, container.clientWidth)}px`;
  }, [anchor]);
  useEffect(() => {
    // A menu with a search field always starts in the field, so typing filters at once; the arrow keys then reach the rows.
    const field = menu.current?.querySelector<HTMLElement>("input");
    (field ?? (focus ? (menu.current?.querySelector<HTMLElement>(".mi.on:not(:disabled)") ?? menu.current?.querySelector<HTMLElement>(".mi:not(:disabled)")) : null))?.focus();
  }, [focus]);
  return (
    <div
      ref={menu}
      className={className ? `menu up ${className}` : "menu up"}
      role="menu"
      aria-label={label}
      data-menu-root
      onMouseLeave={onLeave}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const items = [...(menu.current?.querySelectorAll<HTMLElement>(".mi:not(:disabled)") ?? [])];
        if (!items.length) return;
        event.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        const field = menu.current?.querySelector<HTMLElement>("input");
        if (at === 0 && event.key === "ArrowUp" && field) return field.focus();
        // From the search field (at -1), Down goes to the first row and Up to the last.
        items[at < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1) : (at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}
    >
      {children}
    </div>
  );
}

/** The search field of a pick menu. Enter picks the first match, but only after the user typed something. */
function MenuSearch({ value, label, onChange, onEnter }: { value: string; label: string; onChange: (value: string) => void; onEnter: () => void }) {
  return (
    <div className="hsearch" role="presentation">
      <Icon name="search" size={13} />
      <input
        type="text"
        value={value}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (value.trim()) onEnter();
        }}
      />
    </div>
  );
}

function Row({ on, disabled, onClick, children, role = "menuitemradio" }: { on: boolean; disabled?: boolean; onClick: () => void; children: ReactNode; role?: "menuitemradio" | "menuitemcheckbox" }) {
  return (
    <button type="button" className={on ? "mi on" : "mi"} role={role} aria-checked={on} disabled={disabled} onClick={onClick}>
      {children}
      <Icon name="check" size={14} className="check" />
    </button>
  );
}

export function ModeMenu({ anchor, option, focus, onPick }: { anchor: RefObject<HTMLElement | null>; option: ConfigSelect; focus: boolean; onPick: (value: string) => void }) {
  return (
    <Pop anchor={anchor} className="mode-menu" label={option.name} focus={focus}>
      <div className="sec">{option.name}</div>
      {option.values.map(({ value, name }) => {
        const info = modeInfo(value);
        return (
          <Row key={value} on={value === option.currentValue} onClick={() => onPick(value)}>
            {info && (
              <span className="mode-ico" data-mode={value}>
                <Icon name={info.icon} size={14} />
              </span>
            )}
            <span className="grow">
              {name}
              {info && <span className="d">{info.description}</span>}
            </span>
          </Row>
        );
      })}
    </Pop>
  );
}

/** `onPick`: a row click picks the model with the effort that the CLI saved for it; `level` comes from the flyout and picks both in one step. */
export function ModelMenu({ anchor, rows, title, current, effort, catalog, disabled = false, focus, footer, onPick }: { anchor: RefObject<HTMLElement | null>; rows: Array<{ value: string; name: string }>; title: string; current?: string; effort?: ModelControls["effort"]; catalog: ModelCatalog; disabled?: boolean; focus: boolean; footer?: ReactNode; onPick: (value: string, level?: { id: string; value: string }) => void }) {
  const [query, setQuery] = useState("");
  /** The model whose effort levels show, the row's top inside the menu, and whether the arrow keys opened it (then the focus goes to the checked level). The list scrolls under it, so it closes on a scroll. */
  const [flyout, setFlyout] = useState<{ value: string; top: number; focus?: boolean }>();
  const fly = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The 120 ms before the flyout opens: a pointer that only passes a row opens nothing. */
  const timer = useRef<number>(0);
  /** The grace before the flyout closes, so the pointer can cross the gap between the menu and the flyout. */
  const closing = useRef<number>(0);
  const needle = query.trim().toLowerCase();
  const sorted = byBrand(rows);
  const shown = needle ? sorted.filter(({ name, value }) => `${name} ${value}`.toLowerCase().includes(needle)) : sorted;
  const levels = (value: string) => optionByCategory(catalog[value] ?? [], "thought_level");

  /** The flyout is a sibling of the list, not a child: the list scrolls and would clip it. It goes right of the menu, left of it when the panel is narrow, or over the menu's right part when neither side has room. */
  useLayoutEffect(() => {
    const box = fly.current;
    const menu = box?.offsetParent as HTMLElement | null;
    const container = menu?.offsetParent as HTMLElement | null;
    if (!box || !menu || !container) return;
    const width = box.offsetWidth;
    const room = container.clientWidth;
    const right = menu.offsetLeft + menu.offsetWidth;
    box.style.left = right + width + 6 <= room ? `${menu.offsetWidth + 6}px` : menu.offsetLeft - width - 6 >= 0 ? `${-width - 6}px` : `${room - menu.offsetLeft - width}px`;
    box.style.top = `${Math.max(4, Math.min(box.offsetTop, menu.clientHeight - box.offsetHeight - 4))}px`;
  }, [flyout]);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(closing.current);
    },
    [],
  );

  /** `open` with the grace period: the pointer can leave the menu for the flyout, or cross its scrollbar, without closing it. */
  const later = (value: string | undefined) => {
    window.clearTimeout(timer.current);
    window.clearTimeout(closing.current);
    if (value === undefined) closing.current = window.setTimeout(() => setFlyout(undefined), 160);
  };
  const open = (value: string | undefined, row?: HTMLElement, now = false) => {
    window.clearTimeout(timer.current);
    window.clearTimeout(closing.current);
    const place = () => setFlyout({ value: value!, top: (row?.offsetTop ?? 0) - (list.current?.scrollTop ?? 0) });
    if (value === undefined) setFlyout(undefined);
    else if (now) {
      setFlyout({ value, top: (row?.offsetTop ?? 0) - (list.current?.scrollTop ?? 0), focus: true });
    } else timer.current = window.setTimeout(place, 120);
  };
  const rowOf = (value: string) => list.current?.querySelector<HTMLElement>(`[data-model="${CSS.escape(value)}"]`);
  // The focus moves into the flyout only when the arrow keys opened it, so a pointer that passes a row leaves the field where it is.
  useEffect(() => {
    if (!flyout?.focus) return;
    const box = fly.current;
    (box?.querySelector<HTMLElement>(".mf.on:not(:disabled)") ?? box?.querySelector<HTMLElement>(".mf:not(:disabled)"))?.focus();
  }, [flyout]);

  return (
    <Pop anchor={anchor} className="model-menu" label={title} focus={focus} onLeave={() => later(undefined)}>
      <div className="sec">{title}</div>
      <MenuSearch value={query} label={`Search ${title.toLowerCase()}`} onChange={setQuery} onEnter={() => shown[0] && !disabled && onPick(shown[0].value)} />
      <div ref={list} className="menu-list" onScroll={() => setFlyout(undefined)}>
        {shown.map(({ value, name }) => {
          const option = levels(value);
          return (
            <div
              key={value}
              data-model={value}
              onMouseEnter={(event) => open(option ? value : undefined, event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" || !option || disabled) return;
                event.preventDefault();
                open(value, event.currentTarget, true);
              }}
            >
              <Row on={value === current} disabled={disabled} onClick={() => onPick(value)}>
                <ModelLogo brand={modelBrand(value, name)} pad />
                <span className="grow">{name}</span>
                {option && <Icon name="chevRight" size={12} className="chev" />}
              </Row>
            </div>
          );
        })}
        {!shown.length && <div className="menu-note">No models match “{query.trim()}”.</div>}
      </div>
      {flyout && levels(flyout.value) && (
        <div
          ref={fly}
          className="menu flyout"
          role="menu"
          aria-label={`${levels(flyout.value)!.name} of ${rows.find((row) => row.value === flyout.value)?.name ?? flyout.value}`}
          style={{ top: flyout.top }}
          onMouseEnter={() => window.clearTimeout(closing.current)}
          onMouseLeave={() => later(undefined)}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Escape", "Tab"].includes(event.key)) return;
            // Tab closes the flyout and goes on to the next control, as it would without the flyout.
            if (event.key === "Tab") return setFlyout(undefined);
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "ArrowLeft" || event.key === "Escape") {
              // The menu stays open; the focus goes back to the row that owns the flyout.
              const row = rowOf(flyout.value)?.querySelector<HTMLElement>(".mi");
              setFlyout(undefined);
              row?.focus();
              return;
            }
            const items = [...(fly.current?.querySelectorAll<HTMLElement>(".mf:not(:disabled)") ?? [])];
            const at = items.indexOf(document.activeElement as HTMLElement);
            items[at < 0 ? 0 : (at + (event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : items.length - 1)) % items.length]?.focus();
          }}
        >
          <div className="sec">{levels(flyout.value)!.name}</div>
          {levels(flyout.value)!.values.map(({ value, name }) => {
            const checked = flyout.value === current && value === effort?.current;
            return (
              <button
                key={value}
                type="button"
                className={checked ? "mf on" : "mf"}
                role="menuitemradio"
                aria-checked={checked}
                disabled={disabled}
                onClick={() => onPick(flyout.value, { id: levels(flyout.value)!.id, value })}
              >
                <span className="grow">{name}</span>
                <Icon name="check" size={14} className="check" />
              </button>
            );
          })}
        </div>
      )}
      {footer && <div className="menu-settings">{footer}</div>}
    </Pop>
  );
}

/** The menu of the send button while the agent works. The checked row is the default that Enter uses; a pick makes that row the default and sends the message. */
export function DeliveryMenu({ anchor, current, focus, onPick }: { anchor: RefObject<HTMLElement | null>; current: Delivery; focus: boolean; onPick: (delivery: Delivery) => void }) {
  return (
    <Pop anchor={anchor} className="delivery-menu" label="Send while the agent works" focus={focus}>
      <div className="sec">Agent is working</div>
      {DELIVERIES.map((delivery) => (
        <Row key={delivery} on={delivery === current} onClick={() => onPick(delivery)}>
          <span className="grow">
            {DELIVERY_INFO[delivery].label}
            <span className="d">{DELIVERY_INFO[delivery].description}</span>
          </span>
        </Row>
      ))}
      <div className="menu-note">Your pick is the default for Enter.</div>
    </Pop>
  );
}

export function ContextMenu({ anchor, usage, focus }: { anchor: RefObject<HTMLElement | null>; usage: ContextUsage; focus: boolean }) {
  const rows = slices(usage);
  const free = freeTokens(usage);
  const level = levelOf(usage.used, usage.max);
  return (
    <Pop anchor={anchor} className="context-menu" label="Context window" focus={focus}>
      <div className="sec">Context window</div>
      <div className="ctx-head" data-level={level}>
        <b>{formatTokens(usage.used)}</b>
        <span className="of">/ {formatTokens(usage.max)} tokens</span>
        <span className="pct">{percentLabel(usage.used, usage.max)}</span>
      </div>
      <div className="ctx-bar" role="img" aria-label={usageTitle(usage)}>
        {rows.map((row) => (
          <span key={row.id} className="ctx-seg" data-cat={row.id} style={{ width: `${row.width}%` }} />
        ))}
      </div>
      <ul className="ctx-rows">
        {rows.map((row) => (
          <li key={row.id}>
            <span className="ctx-dot" data-cat={row.id} />
            <span className="ctx-name">{row.label}</span>
            <span className="ctx-n">{formatTokens(row.tokens)}</span>
            <span className="ctx-p">{row.percent}</span>
          </li>
        ))}
        <li className="free">
          <span className="ctx-dot" />
          <span className="ctx-name">Free space</span>
          <span className="ctx-n">{formatTokens(free)}</span>
          <span className="ctx-p" />
        </li>
      </ul>
      <div className="menu-note">Estimated by the Cursor CLI after each reply. Percentages are shares of the used context. Rules and skills are counted as a whole, not one by one.</div>
    </Pop>
  );
}

/** The commands and skills of the CLI. Each click checks or unchecks one, and the menu stays open; "None" unpins all. A name that the CLI no longer lists stays in the list, so the user can unpin it. */
export function SkillMenu({ anchor, commands, pinned, focus, onPick }: { anchor: RefObject<HTMLElement | null>; commands: SlashCommand[]; pinned: string[]; focus: boolean; onPick: (names: string[]) => void }) {
  const [query, setQuery] = useState("");
  const gone = pinned.filter((name) => !commands.some((command) => command.name === name)).map((name) => ({ name, description: "The CLI does not list this command now." }));
  const needle = query.trim().replace(/^\//, "");
  const shown = filterCommands([...gone, ...commands], needle);
  const toggle = (name: string) => onPick(pinned.includes(name) ? pinned.filter((other) => other !== name) : [...pinned, name]);
  return (
    <Pop anchor={anchor} className="skill-menu" label="Pinned commands and skills" focus={focus}>
      <div className="sec">Pin to every message</div>
      <MenuSearch value={query} label="Search commands and skills" onChange={setQuery} onEnter={() => shown[0] && toggle(shown[0].name)} />
      {!needle && (
        <Row on={!pinned.length} onClick={() => onPick([])}>
          <span className="grow">None</span>
        </Row>
      )}
      <div className="menu-list">
        {shown.map(({ name, description }) => (
          <Row key={name} role="menuitemcheckbox" on={pinned.includes(name)} onClick={() => toggle(name)}>
            <span className="grow">
              /{name}
              {description && <span className="d">{description}</span>}
            </span>
          </Row>
        ))}
        {!shown.length && <div className="menu-note">No commands match “{query.trim()}”.</div>}
      </div>
      <div className="menu-note">beam puts the names at the start of each message you send. A steering message keeps its text.</div>
    </Pop>
  );
}

/** A row of the `@` list. */
export type MentionEntry = ContextOption | FileAttachment;

/** A file shows its name, then its folder. A text attachment shows its label, then its detail. */
export function mentionRow(entry: MentionEntry, rootPath: string | undefined): { key: string; name: string; folder?: string } {
  if ("source" in entry) return { key: `${entry.uri}#${entry.id ?? ""}`, name: textLabel(entry.uri), folder: entry.detail };
  const relative = relativeTo(entry.path, rootPath);
  const slash = Math.max(relative.lastIndexOf("/"), relative.lastIndexOf("\\"));
  return { key: entry.path, name: relative.slice(slash + 1) + (entry.folder ? "/" : ""), folder: slash > 0 ? relative.slice(0, slash) : undefined };
}

function Marked({ text, query }: { text: string; query: string }) {
  const parts = splitMatch(text, query);
  return parts ? (
    <>
      {parts.before}
      <mark>{parts.match}</mark>
      {parts.after}
    </>
  ) : (
    <>{text}</>
  );
}

function contextIcon(entry: ContextOption): IconName {
  return entry.uri === PROBLEMS_URI ? "bug" : entry.uri === DIFF_URI ? "branch" : "terminal";
}

/** The `@` list: a "Context" section for the text attachments, then the files of the agent root. A row keeps the input box focused (`mousedown` with `preventDefault`), so the caret stays. */
export function MentionList({ entries, selected, query, rootPath, onPick, onHover }: { entries: MentionEntry[]; selected: number; query: string; rootPath: string | undefined; onPick: (entry: MentionEntry) => void; onHover: (index: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, entries]);
  const firstFile = entries.findIndex((entry) => !("source" in entry));
  const root = rootPath ? rootName(rootPath) : undefined;
  return (
    <div ref={list} className="menu up mentions" role="listbox" aria-label="Files, folders and context">
      {entries.length === 0 && <div className="menu-note">No matches</div>}
      {entries.map((entry, index) => {
        const { key, name, folder } = mentionRow(entry, rootPath);
        const context = "source" in entry;
        const inName = splitMatch(name, query) !== undefined;
        return (
          <Fragment key={key}>
            {index === 0 && context && <div className="sec">Context</div>}
            {index === firstFile && <div className="sec">{root ? `Files in ${root}` : "Files"}</div>}
            <div
              role="option"
              className={index === selected ? "mi sel" : "mi"}
              aria-selected={index === selected}
              // `mousedown`, so that the input box keeps the focus and the caret.
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(entry);
              }}
              onMouseEnter={() => onHover(index)}
            >
              {context ? <Icon name={contextIcon(entry)} size={15} className="mi-ic" /> : <FileIcon name={entry.path} folder={entry.folder} size={16} />}
              <span className="mi-name">
                <Marked text={name} query={query} />
              </span>
              {folder && (
                <span className="path grow" title={folder}>
                  {inName ? folder : <Marked text={folder} query={query} />}
                </span>
              )}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

/** The `/` list: the CLI's commands and skills that match the query. Rows keep the input box focused, like the `@` list. */
export function PromptList({ prompts, selected, onPick, onHover }: { prompts: string[]; selected: number; onPick: (text: string) => void; onHover: (index: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, prompts]);
  return (
    <div ref={list} className="menu up mentions" role="listbox" aria-label="Earlier prompts">
      {prompts.map((text, index) => (
        <div
          key={text}
          role="option"
          className={index === selected ? "mi sel" : "mi"}
          aria-selected={index === selected}
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(text);
          }}
          onMouseEnter={() => onHover(index)}
        >
          <Icon name="history" size={15} className="mi-ic" />
          <span className="mi-name prompt" title={text}>
            {text}
          </span>
        </div>
      ))}
    </div>
  );
}

export function SlashList({ commands, selected, query, onPick, onHover }: { commands: SlashCommand[]; selected: number; query: string; onPick: (command: SlashCommand) => void; onHover: (index: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, commands]);
  return (
    <div ref={list} className="menu up mentions" role="listbox" aria-label="Commands and skills">
      {commands.map((command, index) => (
        <div
          key={command.name}
          role="option"
          className={index === selected ? "mi sel" : "mi"}
          aria-selected={index === selected}
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(command);
          }}
          onMouseEnter={() => onHover(index)}
        >
          <Icon name="slash" size={15} className="mi-ic" />
          <span className="mi-name">
            /<Marked text={command.name} query={query} />
          </span>
          {command.description && (
            <span className="path grow" title={command.description}>
              {command.description}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
