import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon, type IconName } from "./icons";

const ITEMS = '[role="menuitem"]:not(:disabled)';

interface HeaderMenuProps {
  icon: IconName;
  size?: number;
  label: string;
  description?: string;
  badge?: number;
  className: string;
  /** The menu is open when this is true, and `onOpenChange` asks for a change. Without it, the menu keeps its own state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The element that gets the focus when the menu opens: the current item, else the first one. A menu with a search field names it here. */
  initialFocus?: string;
  children: (close: () => void) => ReactNode;
}

/** An icon button in the header and the menu below it. The menu closes on a click outside, on Escape (the focus goes back to the button) and on Tab. Up, Down, Home and End move between the items; in a text field only Down leaves it for the first item, and Up on the first item goes back to the field. */
export function HeaderMenu({ icon, size, label, description, badge, className, open: controlled, onOpenChange, initialFocus, children }: HeaderMenuProps) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const change = useRef(setOpen);
  change.current = setOpen;

  useEffect(() => {
    if (!open) return;
    const start = (initialFocus && menu.current?.querySelector<HTMLElement>(initialFocus)) || menu.current?.querySelector<HTMLElement>('[aria-current="true"]') || menu.current?.querySelector<HTMLElement>(ITEMS);
    start?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) change.current(false);
    };
    // In the capture phase, so that the input box does not also act on this Escape.
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      change.current(false);
      button.current?.focus();
    };
    // A click in the editor does not reach the webview, but it takes the focus away from it.
    const onWindowBlur = () => change.current(false);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [open, initialFocus]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
    const field = menu.current?.querySelector<HTMLElement>("input");
    const inField = document.activeElement === field && !!field;
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (inField) {
      if (event.key !== "ArrowDown" || !items.length) return;
      event.preventDefault();
      items[0]?.focus();
      return;
    }
    if (event.key === "ArrowUp" && index === 0 && field) {
      event.preventDefault();
      field.focus();
      return;
    }
    const next = event.key === "ArrowDown" ? (index + 1) % items.length : event.key === "ArrowUp" ? (index - 1 + items.length) % items.length : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
    if (next < 0 || !items.length) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <div ref={wrapper} className="header-menu">
      <button ref={button} className={open ? "icon-btn active" : "icon-btn"} title={label} aria-label={description ?? label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={icon} size={size} />
        {!!badge && <span className="badge">{badge}</span>}
      </button>
      {open && (
        <div ref={menu} className={`menu ${className}`} role="menu" aria-label={label} onKeyDown={onMenuKeyDown}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
