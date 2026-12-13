import React, { memo } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import { HLJS_LANGUAGES } from "../lib/hljsCore";

const remarkPlugins = [remarkGfm, remarkMath];
const streamingPlugins: React.ComponentProps<typeof Markdown>["rehypePlugins"] = [
  [rehypeKatex, { strict: false, throwOnError: false }],
];
const finalPlugins: typeof streamingPlugins = [
  ...streamingPlugins,
  [rehypeHighlight, { languages: HLJS_LANGUAGES, detect: true, ignoreMissing: true }],
];

export default memo(function MarkdownRenderer({ streaming, components, children }: {
  streaming: boolean; components: Components; children: string;
}) {
  return <Markdown remarkPlugins={remarkPlugins} rehypePlugins={streaming ? streamingPlugins : finalPlugins}
    components={components}>{children}</Markdown>;
});
