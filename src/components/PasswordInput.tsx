"use client";
import { useState, type InputHTMLAttributes } from "react";

/** A password field with a button that shows what is typed, so a person can check it before sending. */
export function PasswordInput({ show, hide, style, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { show: string; hide: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="pw" style={style}>
      <input {...props} type={visible ? "text" : "password"} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      <button type="button" className="pw-eye" aria-label={visible ? hide : show} title={visible ? hide : show} aria-pressed={visible}
        aria-controls={props.id} onClick={() => setVisible((v) => !v)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" />
          {visible ? <path d="M3 3l18 18" /> : null}
        </svg>
      </button>
    </span>
  );
}
