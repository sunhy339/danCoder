import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface TimelineItemBoundaryProps {
  itemId: string;
  children: React.ReactNode;
}

interface TimelineItemBoundaryState {
  failed: boolean;
  errorMessage: string;
}

/**
 * Isolates rendering errors to a single timeline row so one malformed record,
 * broken Markdown AST, or corrupted legacy entry never white-screens the app.
 */
export class TimelineItemBoundary extends React.Component<
  TimelineItemBoundaryProps,
  TimelineItemBoundaryState
> {
  state: TimelineItemBoundaryState = { failed: false, errorMessage: "" };

  static getDerivedStateFromError(error: unknown): TimelineItemBoundaryState {
    return {
      failed: true,
      errorMessage: error instanceof Error ? error.message : String(error ?? "Render error"),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    // Keep failure observable in developer console without crashing parent tree
    console.error(`[TimelineItemBoundary] row ${this.props.itemId} failed:`, error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ failed: false, errorMessage: "" });
  };

  render(): React.ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="my-2 flex items-center justify-between gap-3 rounded-xl border border-amber-200/80 bg-amber-50/50 px-3.5 py-2 text-[12px] text-amber-800">
        <span className="inline-flex min-w-0 items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span className="truncate">
            该条消息渲染异常，已隔离以保障会话正常使用
            {this.state.errorMessage ? `（${this.state.errorMessage.slice(0, 80)}）` : ""}
          </span>
        </span>
        <button
          type="button"
          onClick={this.handleRetry}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-200 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-50 cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" /> 重试
        </button>
      </div>
    );
  }
}
