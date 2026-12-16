/**
 * Isolated Worker-thread bootstrap source for `run_code_tools` (Code Mode).
 *
 * Security invariants:
 * 1. Runs inside a dedicated `worker_threads` Worker with `env: {}` and memory resource limits,
 *    so `worker.terminate()` forcibly kills synchronous or async infinite loops without freezing
 *    the host event loop.
 * 2. Executes user code inside a V8 `vm.createContext(..., { codeGeneration: { strings: false, wasm: false } })`.
 * 3. ZERO host functions, ZERO host objects, and ZERO host Promises ever enter the VM realm.
 *    All VM <-> Worker communication uses pure VM-realm functions exchanging primitive JSON strings.
 */
export const CODE_MODE_WORKER_SOURCE = String.raw`
"use strict";
const vm = require("node:vm");
const { parentPort, workerData } = require("node:worker_threads");

const { code, syncTimeoutMs, catalogJson, catalogError } = workerData;

const sandbox = Object.create(null);
const context = vm.createContext(sandbox, {
  name: "dancoder-code-mode",
  codeGeneration: {
    strings: false,
    wasm: false,
  },
});

// Pure VM-realm runtime: contains ZERO host references.
// Returned driver methods are held only by the worker thread, never exposed to user code.
const vmBootstrap = [
  "(function() {",
  '  "use strict";',
  "  const __JSON_stringify = JSON.stringify;",
  "  const __JSON_parse = JSON.parse;",
  "  const __Promise = Promise;",
  "  const __Promise_then = Promise.prototype.then;",
  "  const __Map_get = Map.prototype.get;",
  "  const __Map_set = Map.prototype.set;",
  "  const __Map_delete = Map.prototype.delete;",
  "  const __Array_push = Array.prototype.push;",
  "  const __Array_join = Array.prototype.join;",
  "  const __Array_slice = Array.prototype.slice;",
  "  const __pending = new Map();",
  "  let __nextId = 1;",
  "  let __outbox = [];",
  "  let __catalog = [];",
  "  let __catalogError = '';",
  "  const __pushOut = function(obj) { __Array_push.call(__outbox, __JSON_stringify(obj)); };",
  "  const __safeStringify = function(val) {",
  "    if (val === undefined) return __JSON_stringify({ kind: 'undefined' });",
  "    if (typeof val === 'string') return __JSON_stringify({ kind: 'string', value: val });",
  "    try { return __JSON_stringify({ kind: 'string', value: __JSON_stringify(val, null, 2) }); }",
  "    catch { return __JSON_stringify({ kind: 'string', value: String(val) }); }",
  "  };",
  "  const __formatErr = function(err) {",
  "    const msg = err && typeof err === 'object' && typeof err.message === 'string' ? err.message : String(err);",
  "    const stack = err && typeof err === 'object' && typeof err.stack === 'string' ? err.stack : '';",
  "    return __JSON_stringify({ message: msg, stack: stack });",
  "  };",
  "  const callTool = function callTool(name, args) {",
  "    return new __Promise(function(resolve, reject) {",
  "      let argsJson;",
  "      try {",
  "        argsJson = args === undefined ? 'undefined' : __JSON_stringify(args);",
  "      } catch (err) {",
  "        reject(err);",
  "        return;",
  "      }",
  "      const id = __nextId++;",
  "      __Map_set.call(__pending, id, resolve);",
  "      __pushOut({ type: 'call', id: id, name: String(name), argsJson: argsJson });",
  "    });",
  "  };",
  "  const listTools = function listTools(query) {",
  "    if (__catalogError) throw new Error(__catalogError);",
  "    const q = query === undefined ? '' : String(query);",
  "    const tokens = q.toLowerCase().split(/\\s+/).filter(Boolean);",
  "    if (tokens.length === 0 || q.trim() === '*') {",
  "      return __catalog.map(function(x) { return Object.assign({}, x, { requiredArgs: Array.isArray(x.requiredArgs) ? __Array_slice.call(x.requiredArgs) : [] }); });",
  "    }",
  "    const scored = [];",
  "    for (let i = 0; i < __catalog.length; i++) {",
  "      const info = __catalog[i];",
  "      const nameLower = String(info.name || '').toLowerCase();",
  "      const hay = (nameLower + ' ' + String(info.description || '').toLowerCase());",
  "      let score = 0;",
  "      for (let j = 0; j < tokens.length; j++) {",
  "        const tok = tokens[j];",
  "        if (nameLower.includes(tok)) score += 3;",
  "        else if (hay.includes(tok)) score += 1;",
  "      }",
  "      if (score > 0) __Array_push.call(scored, { info: info, score: score });",
  "    }",
  "    scored.sort(function(a, b) { return b.score - a.score || String(a.info.name).localeCompare(String(b.info.name)); });",
  "    return scored.map(function(s) { return Object.assign({}, s.info, { requiredArgs: Array.isArray(s.info.requiredArgs) ? __Array_slice.call(s.info.requiredArgs) : [] }); });",
  "  };",
  "  const __emitLog = function(level, items) {",
  "    let argsJson;",
  "    try { argsJson = __JSON_stringify(items); }",
  "    catch { argsJson = __JSON_stringify(items.map(function(x) { return String(x); })); }",
  "    __pushOut({ type: 'log', level: level, argsJson: argsJson });",
  "  };",
  "  const consoleObj = Object.freeze({",
  "    log: function() { __emitLog('log', __Array_slice.call(arguments)); },",
  "    info: function() { __emitLog('info', __Array_slice.call(arguments)); },",
  "    warn: function() { __emitLog('warn', __Array_slice.call(arguments)); },",
  "    error: function() { __emitLog('error', __Array_slice.call(arguments)); },",
  "  });",
  "  const toolsProxy = new Proxy(Object.create(null), {",
  "    get: function(_target, prop) {",
  "      if (typeof prop !== 'string' || prop === 'then' || prop === 'toJSON') return undefined;",
  "      return function(args) { return callTool(prop, args === undefined ? {} : args); };",
  "    },",
  "  });",
  "  return {",
  "    initCatalog: function(rawJson, rawErr) {",
  "      __catalogError = rawErr || '';",
  "      try { __catalog = rawJson ? __JSON_parse(rawJson) : []; } catch { __catalog = []; }",
  "    },",
  "    drainOutbox: function() {",
  "      if (__outbox.length === 0) return '[]';",
  "      const batch = __outbox;",
  "      __outbox = [];",
  "      return '[' + __Array_join.call(batch, ',') + ']';",
  "    },",
  "    resolveCall: function(id, rawResultJson) {",
  "      const fn = __Map_get.call(__pending, id);",
  "      if (!fn) return;",
  "      __Map_delete.call(__pending, id);",
  "      try { fn(__JSON_parse(rawResultJson)); }",
  "      catch { fn({ ok: false, isError: true, content: 'Failed to parse tool result JSON' }); }",
  "    },",
  "    invokeUser: function(userFn) {",
  "      const p = userFn(callTool, listTools, consoleObj, toolsProxy);",
  "      __Promise_then.call(",
  "        __Promise.resolve(p),",
  "        function(val) { __pushOut({ type: 'done', ok: true, payload: __safeStringify(val) }); },",
  "        function(err) { __pushOut({ type: 'done', ok: false, payload: __formatErr(err) }); }",
  "      );",
  "    },",
  "  };",
  "})()",
].join("\n");

const driver = new vm.Script(vmBootstrap, { filename: "dancoder-code-mode-bootstrap.js" }).runInContext(context, {
  timeout: 1000,
});
driver.initCatalog(catalogJson, catalogError);

const wrappedUserSource = [
  "(function(callTool, listTools, console, tools) {",
  '  "use strict";',
  "  return (async function __userMain() {",
  code,
  "  })();",
  "})",
].join("\n");

const headerLineIdx = wrappedUserSource.split("\n").findIndex((l) => l.includes("async function __userMain()"));
let userFactoryScript;
try {
  userFactoryScript = new vm.Script(wrappedUserSource, {
    filename: "dancoder-code-mode.js",
    lineOffset: headerLineIdx >= 0 ? -(headerLineIdx + 1) : 0,
  });
} catch (err) {
  parentPort.postMessage({
    type: "syntax_error",
    message: err && err.message ? String(err.message) : String(err),
  });
  process.exit(0);
}

let finished = false;
let pumpScheduled = false;

function pumpOutbox() {
  pumpScheduled = false;
  if (finished) return;
  let raw;
  try {
    raw = driver.drainOutbox();
  } catch (err) {
    finished = true;
    parentPort.postMessage({
      type: "error",
      message: err && err.message ? String(err.message) : String(err),
      stack: err && err.stack ? String(err.stack) : "",
    });
    return;
  }
  const events = JSON.parse(raw);
  for (const ev of events) {
    if (ev.type === "done") {
      finished = true;
      parentPort.postMessage(ev);
      return;
    }
    parentPort.postMessage(ev);
  }
}

function schedulePump() {
  if (finished || pumpScheduled) return;
  pumpScheduled = true;
  setImmediate(pumpOutbox);
}

parentPort.on("message", (msg) => {
  if (finished || !msg || typeof msg !== "object") return;
  if (msg.type === "call_result") {
    try {
      driver.resolveCall(Number(msg.id), String(msg.resultJson));
    } catch (err) {
      finished = true;
      parentPort.postMessage({
        type: "error",
        message: err && err.message ? String(err.message) : String(err),
        stack: err && err.stack ? String(err.stack) : "",
      });
      return;
    }
    pumpOutbox();
    schedulePump();
  }
});

try {
  const userFactory = userFactoryScript.runInContext(context, { timeout: syncTimeoutMs });
  // Invoke user main inside vm.runInContext with syncTimeoutMs so top-level synchronous loops are bounded immediately
  const invokeScript = new vm.Script("driver.invokeUser(userFactory)", { filename: "dancoder-code-mode-run.js" });
  const runnerCtx = vm.createContext({ driver, userFactory });
  invokeScript.runInContext(runnerCtx, { timeout: syncTimeoutMs });
  pumpOutbox();
  schedulePump();
} catch (err) {
  finished = true;
  parentPort.postMessage({
    type: "error",
    message: err && err.message ? String(err.message) : String(err),
    stack: err && err.stack ? String(err.stack) : "",
  });
}
`;
