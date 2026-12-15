import { afterEach, expect, it, vi } from "vitest";
import { createSceneSync } from "./spatialSceneSync";
import { getSpatialStorageKey, loadProjectSpatialScene } from "./spatialPersistence";

const root = "/one/app";
const empty = { windows: [], edges: [] };
const response = (body: object, status = 200) => Response.json({ ok: status === 200, ...body }, { status });
const missing = () => response({ workspaceRoot: root, found: false, scene: null });
function setup() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() { return map.size; },
    clear: () => map.clear(),
    key: i => [...map.keys()][i] ?? null,
    removeItem: k => map.delete(k),
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
  };
  const callbacks = { apply: vi.fn(), warn: vi.fn(), failure: vi.fn() };
  const requests = vi.fn();
  vi.stubGlobal("fetch", requests);
  return { storage, callbacks, requests, sync: createSceneSync(root, storage, callbacks) };
}
afterEach(() => vi.unstubAllGlobals());

it("never writes initial defaults; late hydration cannot replace a new empty edit", async () => {
  const {sync, requests, callbacks, storage} = setup();
  requests.mockResolvedValueOnce(response({workspaceRoot: root, found: true,
    scene: { ...sync.initial.scene, updatedAt: 10 }}));
  sync.start();
  sync.edit(empty);
  expect(await sync.beforeSwitch()).toBe(false);
  expect(requests).toHaveBeenCalledTimes(1);
  expect(callbacks.apply).not.toHaveBeenCalled();
  expect(loadProjectSpatialScene(storage, root).scene).toMatchObject({...empty, pending:true});
  expect(callbacks.failure).toHaveBeenCalledWith(expect.stringContaining("草稿"));
});

it("serializes edits and waits for the latest version before switching", async () => {
  const { sync, requests, storage } = setup();
  let resolve!: (value: Response) => void;
  requests.mockResolvedValueOnce(missing()).mockReturnValueOnce(new Promise<Response>(r => {resolve = r;}))
    .mockResolvedValueOnce(response({updatedAt: 12}));
  sync.start();
  await sync.flush();
  expect(requests).toHaveBeenCalledTimes(1);
  sync.edit({windows: sync.initial.scene.windows, edges: []});
  const switched = sync.beforeSwitch();
  sync.edit(empty);
  expect(requests).toHaveBeenCalledTimes(2);
  resolve(response({updatedAt: 11}));
  expect(await switched).toBe(true);
  expect(JSON.parse(requests.mock.calls[1][1].body)).toMatchObject({workspaceRoot:root, expectedUpdatedAt:0});
  expect(JSON.parse(requests.mock.calls[2][1].body)).toMatchObject({...empty, workspaceRoot:root, expectedUpdatedAt:11});
  expect(loadProjectSpatialScene(storage, root).scene).toMatchObject({...empty,pending:false,diskRevision:12});
});

it("rejects foreign reads and keeps drafts across failed PUT and retry", async () => {
  const {sync, requests, storage, callbacks} = setup();
  requests.mockResolvedValueOnce(response({workspaceRoot: "/other/app", found:false, scene:null}))
    .mockResolvedValueOnce(missing()).mockResolvedValueOnce(response({error:"disk full"},500))
    .mockResolvedValueOnce(response({updatedAt:1}));
  sync.start();
  expect(await sync.flush()).toBe(false);
  sync.edit(empty);
  expect(await sync.beforeSwitch()).toBe(false);
  expect(callbacks.failure).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  expect(loadProjectSpatialScene(storage,root).scene.pending).toBe(true);
  expect(storage.getItem(getSpatialStorageKey("/other/app"))).toBeNull();
  expect(await sync.beforeSwitch()).toBe(true);
});

it("does not overwrite corrupt local data or disk on initial read", async () => {
  const {storage, requests, callbacks} = setup();
  const key = getSpatialStorageKey(root);
  storage.setItem(key, "{");
  requests.mockResolvedValueOnce(missing());
  const sync = createSceneSync(root, storage, callbacks);
  sync.start();
  sync.edit(sync.initial.scene);
  await sync.flush();
  expect(callbacks.warn).toHaveBeenCalled();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(storage.getItem(key)).toBe("{");
});
