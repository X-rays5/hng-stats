import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("UI crashed:", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto max-w-[720px] px-4 py-16">
          <div className="border-2 border-[var(--border-hard)] bg-[var(--surface)] p-6 shadow-[4px_4px_0_var(--shadow-hard)]">
            <div className="brut-tag">// UI ERROR</div>
            <h1 className="mt-4 text-xl font-black uppercase">
              Something broke while rendering this page.
            </h1>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              Reload to fetch the latest frontend assets (this also recovers stale chunks after a
              deploy).
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 border-2 border-[var(--border-hard)] bg-[var(--accent)] px-4 py-2 font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-[var(--accent-fg)] shadow-[2px_2px_0_var(--shadow-hard)]"
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
