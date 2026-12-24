import { renderMobileRuntimeScript } from "./mobileRuntimeScript.js";
import { renderMobileH5Styles } from "./mobileH5Styles.js";
import { renderMobileH5Markup } from "./mobileH5Markup.js";
import { renderMobileH5ToolHelpers } from "./mobileH5ToolHelpers.js";
import { renderMobileH5CoreScript } from "./mobileH5CoreScript.js";
import { renderMobileH5EventsScript } from "./mobileH5EventsScript.js";

export function renderMobileH5Html(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
  <title>DanCoder Mobile</title>
  <style>
${renderMobileH5Styles()}
  </style>
</head>
<body>
${renderMobileH5Markup()}
  <script>
${renderMobileH5ToolHelpers()}
${renderMobileH5CoreScript()}
${renderMobileH5EventsScript()}
    ${renderMobileRuntimeScript()}
    hydrate().then(connectSse);
  </script>
</body>
</html>`;
}
