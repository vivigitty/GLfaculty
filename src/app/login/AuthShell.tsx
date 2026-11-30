import type { ReactNode } from "react";

/** Header and centred card shared by the sign-in and password-reset pages. */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand">
            <span className="brand-mark" aria-hidden>
              RTS
            </span>
            <span>
              RTS Portal<small>Research · Teaching · Service</small>
            </span>
          </span>
        </div>
      </header>
      <div className="login-wrap">
        <div className="card login-card">
          <div className="card-body stack">{children}</div>
        </div>
      </div>
    </>
  );
}
