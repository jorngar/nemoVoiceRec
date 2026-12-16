import React, { useEffect, useRef, useState } from "react";
import { LayoutGrid } from "lucide-react";
import { account, type Person } from "./hosted";

// Odoo's own bar, as far as it makes sense here: the way back to the other apps. Links open in
// this tab like in Odoo; App asks before a recording in progress is left.
export function OdooBar({ home, person }: { home: string; person: Person }) {
  const [apps, setApps] = useState<{ name: string; url: string }[]>([]),
    [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  // Without the list, "All Apps" still leads back.
  useEffect(() => void account.apps().then(setApps, () => {}), []);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <header className="odoo-bar">
      <div ref={menu}>
        <button aria-label="Odoo apps" title="Odoo apps" aria-expanded={open} onClick={() => setOpen(!open)}>
          <LayoutGrid size={17} />
        </button>
        {open && (
          <nav aria-label="Odoo apps">
            <a className="odoo-all" href={home}>
              <LayoutGrid size={14} /> All Apps
            </a>
            {apps.map((app) => (
              <a key={app.url} href={app.url}>
                {app.name}
              </a>
            ))}
          </nav>
        )}
      </div>
      <span className="odoo-bar-app">Voices</span>
      <span className="odoo-bar-person">{person.name}</span>
    </header>
  );
}
