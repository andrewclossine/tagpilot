"use client";
import { useEffect, useRef, useState } from "react";

/** Signed in but untouched for this long, a person is asked whether they are still there… */
const IDLE_MS = 5 * 60 * 1000;
/** …and signed out if nothing happens in this many seconds. */
const WARN_S = 30;
const ACTIVE = "tagpilot:active", SIGNED_OUT = "tagpilot:signed-out";
const EVENTS = ["mousemove", "mousedown", "keydown", "wheel", "scroll", "touchstart", "pointerdown"] as const;

/**
 * Signs a person out after five minutes without using the system, after a 30-second countdown that any
 * mouse move, key or touch stops. Every open tab of the site counts: working in one keeps the others signed in,
 * and signing out in one signs out all of them.
 */
export function IdleSignOut({ action, loginPath, labels }: {
  /** The server action that ends the session; it receives the field idle=1. */
  action: (fd: FormData) => Promise<void>; loginPath: string;
  labels: { title: string; body: string; stay: string; signOut: string };
}) {
  const [left, setLeft] = useState<number | null>(null); // seconds before signing out, while the warning shows
  const form = useRef<HTMLFormElement>(null);
  const gone = useRef(false);

  useEffect(() => {
    let last = Date.now(), written = 0;
    const read = () => { const v = Number(localStorage.getItem(ACTIVE)); return Number.isFinite(v) && v > last ? v : last; };
    const touch = () => {
      if (gone.current) return;
      last = Date.now();
      // Other tabs learn of it through storage, at most every few seconds.
      if (last - written > 3000) { written = last; try { localStorage.setItem(ACTIVE, String(last)); } catch { /* this tab only */ } }
    };
    const out = () => {
      if (gone.current) return;
      gone.current = true;
      try { localStorage.setItem(SIGNED_OUT, String(Date.now())); } catch { /* the other tabs find out on their next page */ }
      form.current?.requestSubmit();
    };
    const tick = () => {
      if (gone.current) return;
      try { last = read(); } catch { /* this tab only */ }
      const idle = Date.now() - last;
      if (idle < IDLE_MS) { setLeft(null); return; }
      const s = Math.ceil((IDLE_MS + WARN_S * 1000 - idle) / 1000);
      if (s <= 0) out(); else setLeft(s);
    };
    const other = (e: StorageEvent) => {
      if (e.key === SIGNED_OUT && e.newValue && !gone.current) { gone.current = true; window.location.href = `${loginPath}?idle=1`; }
      if (e.key === ACTIVE) tick();
    };
    touch();
    for (const ev of EVENTS) window.addEventListener(ev, touch, { passive: true, capture: true });
    window.addEventListener("storage", other);
    // A computer that slept, or a tab the browser slowed down, is checked again as soon as it is seen.
    document.addEventListener("visibilitychange", tick);
    const id = window.setInterval(tick, 1000);
    return () => {
      for (const ev of EVENTS) window.removeEventListener(ev, touch, { capture: true });
      window.removeEventListener("storage", other);
      document.removeEventListener("visibilitychange", tick);
      window.clearInterval(id);
    };
  }, [loginPath]);

  return (
    <form ref={form} action={action} hidden={left === null}>
      <input type="hidden" name="idle" value="1" />
      {left !== null ? (
        <div className="idle-back" role="alertdialog" aria-modal="true" aria-labelledby="idle-title" aria-describedby="idle-body">
          <div className="idle-box panel stack">
            <h2 id="idle-title" style={{ margin: 0 }}>{labels.title}</h2>
            <p id="idle-body" style={{ margin: 0 }}>{labels.body.replace("{n}", String(left))}</p>
            <div className="idle-count" aria-hidden="true">{left}</div>
            <div className="row" style={{ gap: 10, justifyContent: "flex-end" }}>
              <button type="submit" className="btn" id="idle-out">{labels.signOut}</button>
              {/* Any move already keeps the session; the button says so for a person who reads first. */}
              <button type="button" className="btn primary" id="idle-stay" autoFocus onClick={() => setLeft(null)}>{labels.stay}</button>
            </div>
          </div>
        </div>
      ) : null}
    </form>
  );
}
