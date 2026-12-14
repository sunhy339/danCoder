import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type OfficialAuthProviderId = "chatgpt" | "github-copilot" | "qwen" | "openrouter";

export interface OfficialAuthCredential {
  providerId: OfficialAuthProviderId;
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds when accessToken expires (undefined = non-expiring API key). */
  expiresAt?: number;
  /** Optional short-lived session token (e.g. GitHub Copilot API token). */
  sessionToken?: string;
  sessionExpiresAt?: number;
  /** Provider-supplied API base URL (e.g. Qwen resource_url or Copilot endpoint). */
  resourceUrl?: string;
  /** Display label such as email, GitHub login, or key label. */
  accountLabel?: string;
  obtainedAt: number;
}

interface StoredCredentialsFile {
  version: 1;
  credentials: Partial<Record<OfficialAuthProviderId, OfficialAuthCredential>>;
}

export function getOfficialAuthStorePath(): string {
  const customDir = process.env.DANCODER_HOME?.trim();
  const baseDir = customDir ? path.resolve(customDir) : path.join(os.homedir(), ".dancoder");
  return path.join(baseDir, "oauth-credentials.json");
}

function readStoreFile(filePath: string): StoredCredentialsFile {
  if (!fs.existsSync(filePath)) {
    return { version: 1, credentials: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<StoredCredentialsFile>;
    if (parsed && typeof parsed === "object" && parsed.credentials && typeof parsed.credentials === "object") {
      return {
        version: 1,
        credentials: parsed.credentials as Partial<Record<OfficialAuthProviderId, OfficialAuthCredential>>,
      };
    }
  } catch {
    // Ignore corrupted store and start fresh
  }
  return { version: 1, credentials: {} };
}

function writeStoreFileAtomic(filePath: string, data: StoredCredentialsFile): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

export class OAuthCredentialStore {
  constructor(private readonly filePath: string = getOfficialAuthStorePath()) {}

  get(providerId: OfficialAuthProviderId): OfficialAuthCredential | null {
    const store = readStoreFile(this.filePath);
    return store.credentials[providerId] ?? null;
  }

  list(): OfficialAuthCredential[] {
    const store = readStoreFile(this.filePath);
    return Object.values(store.credentials).filter((c): c is OfficialAuthCredential => Boolean(c));
  }

  save(cred: OfficialAuthCredential): void {
    const store = readStoreFile(this.filePath);
    store.credentials[cred.providerId] = { ...cred };
    writeStoreFileAtomic(this.filePath, store);
  }

  remove(providerId: OfficialAuthProviderId): boolean {
    const store = readStoreFile(this.filePath);
    if (!store.credentials[providerId]) return false;
    delete store.credentials[providerId];
    writeStoreFileAtomic(this.filePath, store);
    return true;
  }
}

export const defaultOAuthStore = new OAuthCredentialStore();

export const OAUTH_KEY_PREFIX = "oauth:";

export function makeOAuthApiKeyRef(providerId: OfficialAuthProviderId): string {
  return `${OAUTH_KEY_PREFIX}${providerId}`;
}

export function parseOAuthApiKeyRef(apiKey: string | undefined): OfficialAuthProviderId | null {
  if (!apiKey) return null;
  const trimmed = apiKey.trim();
  if (!trimmed.startsWith(OAUTH_KEY_PREFIX)) return null;
  const id = trimmed.slice(OAUTH_KEY_PREFIX.length).trim();
  if (id === "chatgpt" || id === "github-copilot" || id === "qwen" || id === "openrouter") {
    return id;
  }
  return null;
}
