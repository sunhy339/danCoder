import { useEffect, useState, type ReactNode } from 'react';
import type { TimelineItem } from '../../types';
import { MediaAttachmentList } from './MediaAttachmentPreview';

type Tool = Extract<TimelineItem, { kind: 'tool' }>;

export function ToolDetail({ item, children }: { item: Tool; children: (tool: Tool) => ReactNode }) {
  const url = item.detailUrl;
  const [detail, setDetail] = useState<Pick<Tool, 'output' | 'diff'>>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!url) return;
    const request = new AbortController();
    fetch(url, { signal: request.signal, cache: 'no-store' }).then(async res => {
      if (!res.ok) throw new Error('Tool output unavailable');
      const { output, diff } = await res.json();
      if (typeof output !== 'string' || (diff !== undefined && typeof diff !== 'string')) throw new Error('Invalid tool output');
      if (!request.signal.aborted) setDetail({ output, diff });
    }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [url, attempt]);
  if (!url) return <>{children(item)}<MediaAttachmentList items={item.images} compact /></>;
  if (detail) return <>{children({ ...item, ...detail })}<MediaAttachmentList items={item.images} compact /></>;
  return <div className="text-xs text-zinc-500">
    <pre className="whitespace-pre-wrap break-all">{item.output}</pre>
    {failed ? <button onClick={() => { setFailed(false); retry(n => n + 1); }}>完整输出加载失败，点击重试</button> : '正在加载完整输出…'}
  </div>;
}
