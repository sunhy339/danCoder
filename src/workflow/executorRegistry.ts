import type { AcpNodeRunResult, AcpWorkflowNode, AcpWorkflowNodeKind } from "./types.js";

/**
 * Standard execution context passed into every pluggable workflow node executor.
 * Adding a new node kind (e.g. audio_gen, video_gen, db_query) only requires
 * implementing `WorkflowNodeExecutor` and registering it in `NodeExecutorRegistry`.
 */
export interface NodeExecutionContext {
  runId: string;
  node: AcpWorkflowNode;
  goal: string;
  deps: readonly string[];
  outputsById: ReadonlyMap<string, string>;
  structuredOutputsById: ReadonlyMap<string, Record<string, unknown>>;
  inputs?: Readonly<Record<string, string>>;
  sysContext?: { workspace: string; branch: string; changedFiles: string[]; files?: string[]; chatSummary?: string };
  abortSignal?: AbortSignal;
  emitProgress: (message: string, meta?: { iteration?: number; maxIterations?: number }) => void;
  setRenderedInput: (input: string) => void;
}

export type WorkflowNodeExecutor = (ctx: NodeExecutionContext) => Promise<AcpNodeRunResult>;

export class NodeExecutorRegistry {
  private readonly executors = new Map<string, WorkflowNodeExecutor>();

  register(kind: AcpWorkflowNodeKind | string, executor: WorkflowNodeExecutor): this {
    this.executors.set(kind, executor);
    return this;
  }

  get(kind: AcpWorkflowNodeKind | string): WorkflowNodeExecutor | undefined {
    return this.executors.get(kind);
  }

  has(kind: AcpWorkflowNodeKind | string): boolean {
    return this.executors.has(kind);
  }

  listKinds(): string[] {
    return [...this.executors.keys()];
  }
}
