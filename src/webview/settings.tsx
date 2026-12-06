import { useEffect, useRef, useState, type CSSProperties, type KeyboardEventHandler, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Account, ModelCatalog, RootInfo, Settings, ToWebview } from "../protocol";
import { ACCENT_PRESETS, DEFAULT_ACCENT, hexToHs, wheelColor } from "./accent-lib";
import { rootTip } from "./composer-lib";
import { ModelMenu } from "./composer-menus";
import { credentialsLabel } from "./header-status";
import { Icon } from "./icons";
import { post } from "./vscode";

/** No row opens an effort flyout: `beam.model` holds a plain model name, and the effort stays per chat. */
const NO_CATALOG: ModelCatalog = {};

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="settings-group">
      <h3 className="sec">{title}</h3>
      <div className="settings-list">{children}</div>
    </div>
  );
}

/** A row: the name and the hint on the left, the row's own controls on the right. A narrow panel wraps the controls under the text. */
function Row({ name, hint, className, onKeyDown, children }: { name: string; hint: ReactNode; className?: string; onKeyDown?: KeyboardEventHandler; children?: ReactNode }) {
  return (
    <div className={className ? `setting ${className}` : "setting"} onKeyDown={onKeyDown}>
      <span className="setting-text">
        <span className="setting-name">{name}</span>
        <span className="setting-hint">{hint}</span>
      </span>
      <span className="setting-control">{children}</span>
    </div>
  );
}

/** Saves on blur or Enter, and only when the text changed. Escape closes the screen and drops the edit. `key` remounts the input when the extension sends another value. */
function TextSetting({ name, hint, field, value, placeholder }: { name: string; hint: ReactNode; field: "agentPath"; value: string; placeholder?: string }) {
  return (
    <Row name={name} hint={hint} className="setting-field">
      <input
        key={value}
        className="setting-input"
        defaultValue={value}
        placeholder={placeholder}
        aria-label={name}
        spellCheck={false}
        autoComplete="off"
        onBlur={(event) => {
          const next = event.target.value.trim();
          if (next !== value) post({ type: "set-setting", key: field, value: next });
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </Row>
  );
}

/** Preset swatches and a hue/saturation wheel. The wheel shows the color under the pointer while you drag and saves once, on release, so one pick writes one setting. The swatches are the keyboard way. */
function AccentSetting({ value }: { value: string }) {
  const wheel = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState("");
  // The saved value arrives after the release; until then the dragged color stays on screen.
  useEffect(() => setDrag(""), [value]);
  const shown = drag || value;
  const [hue, sat] = hexToHs(shown || DEFAULT_ACCENT);
  const pick = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = wheel.current!.getBoundingClientRect();
    const radius = box.width / 2;
    return wheelColor(event.clientX - box.left - radius, event.clientY - box.top - radius, radius);
  };
  return (
    <Row name="Accent color" hint="Color of buttons, highlights and the beam logo. Pick one that reads on your color theme.">
      <span className="setting-actions accent-picker">
        <span className="accent-swatches" role="radiogroup" aria-label="Preset accent colors">
          {ACCENT_PRESETS.map((color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={(shown || DEFAULT_ACCENT) === color}
              aria-label={color === DEFAULT_ACCENT ? "beam teal (default)" : color}
              title={color}
              className="accent-swatch"
              style={{ "--swatch": color } as CSSProperties}
              onClick={() => post({ type: "set-setting", key: "accentColor", value: color === DEFAULT_ACCENT ? "" : color })}
            />
          ))}
        </span>
        <div
          ref={wheel}
          className="accent-wheel"
          title="Drag to pick a color"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            setDrag(pick(event));
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setDrag(pick(event));
          }}
          onPointerUp={(event) => post({ type: "set-setting", key: "accentColor", value: pick(event) })}
        >
          <span
            className="accent-dot"
            style={{ left: `${50 + Math.sin((hue * Math.PI) / 180) * sat * 0.5}%`, top: `${50 - Math.cos((hue * Math.PI) / 180) * sat * 0.5}%`, "--dot": shown || DEFAULT_ACCENT } as CSSProperties}
          />
        </div>
      </span>
    </Row>
  );
}

/** The model picker of the plan card, without effort: the rows are the active chat's models, and an empty value resets `beam.model`. The screen is outside the composer, so the menu closes itself: a click elsewhere or Escape. */
function ModelSetting({ value, models }: { value: string; models: Array<{ value: string; name: string }> }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-menu-root]")) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);
  const label = value ? (models.find((row) => row.value === value)?.name ?? value) : "CLI default";
  return (
    <Row
      name="Default model"
      className="setting-pick"
      hint={`Model for a new chat in a workspace where you have not picked one yet. Once you pick a model in the panel, beam remembers it for the workspace.${models.length ? "" : " The list loads with the first chat."}`}
      onKeyDown={(event) => {
        // Escape closes the menu only; the screen's own handler is further up.
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        data-menu-root
        className={open ? "btn pick-btn open" : "btn pick-btn"}
        title={`Default model: ${label}`}
        aria-label={`Default model: ${label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={models.length === 0}
        onClick={() => setOpen(!open)}
      >
        <span className="lbl">{label}</span>
        <Icon name="chevDown" size={12} className="chev" />
      </button>
      {open && (
        <ModelMenu
          anchor={button}
          rows={[{ value: "", name: "CLI default" }, ...models]}
          title="Default model"
          current={value}
          catalog={NO_CATALOG}
          focus
          onPick={(next) => {
            setOpen(false);
            post({ type: "set-setting", key: "model", value: next });
          }}
        />
      )}
    </Row>
  );
}

function SwitchRow({ name, hint, checked, onToggle }: { name: string; hint: ReactNode; checked: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="setting" role="switch" aria-checked={checked} onClick={onToggle}>
      <span className="setting-text">
        <span className="setting-name">{name}</span>
        <span className="setting-hint">{hint}</span>
      </span>
      <span className={checked ? "switch on" : "switch"} />
    </button>
  );
}

/** A full-panel screen over the chat. The chat stays mounted behind it, so its scroll position and open folds survive. */
export function SettingsScreen({ settings, root, apiKey, models, onClose }: { settings: Settings; root: RootInfo | null; apiKey: boolean; models: Array<{ value: string; name: string }>; onClose: () => void }) {
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus(), []);
  // `agent status` knows only the saved login, so with an API key from beam there is no user to show.
  const [account, setAccount] = useState<Account | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent<ToWebview>) => {
      if (event.data?.type === "account") setAccount(event.data.account);
    };
    window.addEventListener("message", onMessage);
    if (!apiKey) post({ type: "get-account" });
    return () => window.removeEventListener("message", onMessage);
  }, [apiKey]);
  const user = apiKey ? ["The CLI does not say which account a key belongs to."] : account ? [[account.name, account.email].filter(Boolean).join(" · "), account.team && `Team: ${account.team}`].filter(Boolean) : [];
  return (
    <section
      className="settings"
      aria-label="Settings"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="settings-head">
        <div className="settings-head-inner">
          <button ref={back} className="icon-btn" title="Back to chat" aria-label="Back to chat" onClick={onClose}>
            <Icon name="chevLeft" />
          </button>
          <h2>Settings</h2>
        </div>
      </div>
      <div className="settings-body">
        <Group title="Agent">
          <Row name="Agent root" hint={root ? rootTip(root).replace(/^Agent root: /, "") : "No folder open"}>
            <button className="btn small" onClick={() => post({ type: "pick-root" })}>Change…</button>
          </Row>
          <ModelSetting value={settings.model} models={models} />
          <TextSetting name="Cursor CLI path" field="agentPath" value={settings.agentPath} placeholder="agent" hint="Path to the Cursor CLI binary. A change restarts beam and closes every open chat." />
        </Group>
        <Group title="Appearance">
          <AccentSetting value={settings.accentColor} />
          <SwitchRow
            name="Doodle companion"
            hint="Show the wandering doodle companion above the input box."
            checked={settings.doodle}
            onToggle={() => post({ type: "set-setting", key: "doodle", value: !settings.doodle })}
          />
          <SwitchRow
            name="Whip"
            hint="Show the whip handle next to the input box on wide panels. Cracking it during a running turn silently nudges the agent to work faster."
            checked={settings.whip}
            onToggle={() => post({ type: "set-setting", key: "whip", value: !settings.whip })}
          />
        </Group>
        <Group title="Account">
          <Row name="Cursor login" hint={[credentialsLabel(apiKey), ...user].join("\n")}>
            <span className="setting-actions">
              <button className="btn small primary" onClick={() => post({ type: "sign-in" })}>Sign in with Cursor</button>
              <button className="btn small ghost" onClick={() => post({ type: "set-api-key" })}>Set API key…</button>
              {apiKey && <button className="btn small ghost" onClick={() => post({ type: "clear-api-key" })}>Remove API key</button>}
            </span>
          </Row>
        </Group>
        <Group title="Git">
          <SwitchRow
            name="Cursor as co-author on commits"
            hint={
              <>
                Adds <code>Co-authored-by: Cursor</code> to the commits that the agent makes. Off removes it. A change reaches chats that open afterwards; open chats keep their value until the agent restarts.
              </>
            }
            checked={settings.coauthorCommits}
            onToggle={() => post({ type: "set-coauthor", commits: !settings.coauthorCommits })}
          />
        </Group>
      </div>
    </section>
  );
}
