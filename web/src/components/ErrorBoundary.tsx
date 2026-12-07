import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scope?: string;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error || "未知渲染异常"),
    };
  }

  componentDidCatch(error: unknown): void {
    // Keep error visible in DevTools without taking down the entire desktop window
    console.error(`[ErrorBoundary:${this.props.scope ?? "app"}]`, error);
  }

  handleRecover = () => {
    this.setState({ hasError: false, errorMessage: "" });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[var(--dc-bg)] p-6 text-center">
        <div className="max-w-md rounded-2xl border border-[var(--dc-border)] bg-[var(--dc-surface)] p-5 shadow-sm">
          <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--dc-er-soft)] text-[var(--dc-er-ink)]">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="text-[14px] font-semibold text-[var(--dc-text)]">
            {this.props.scope ? `${this.props.scope}渲染异常` : "页面渲染异常"}
          </div>
          <p className="mt-1.5 break-words font-mono text-[12px] text-[var(--dc-muted)]">
            {this.state.errorMessage}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dc-border-strong)] bg-[var(--dc-surface)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--dc-text)] hover:bg-[var(--dc-hover)] cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>返回并重试</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
