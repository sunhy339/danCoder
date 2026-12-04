/**
 * Minimal fallback page shown only when `dist/desktop-ui/index.html` has not been built yet.
 * Run `npm run build` to build the full React + Vite Desktop UI.
 */
export function renderDesktopHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>DanCoder Desktop</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #fafafa; color: #18181b; }
    .card { max-width: 440px; padding: 28px 32px; background: #fff; border: 1px solid #e4e4e7; border-radius: 16px; box-shadow: 0 4px 16px rgba(0,0,0,0.05); }
    code { background: #f4f4f5; padding: 2px 6px; border-radius: 6px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <h2 style="margin:0 0 8px">DanCoder Desktop UI 尚未构建</h2>
    <p style="margin:0;color:#52525b;font-size:14px;line-height:1.6">
      请先在项目根目录运行 <code>npm run build</code> 构建前端静态资源，然后刷新本页面。
    </p>
  </div>
</body>
</html>`;
}
