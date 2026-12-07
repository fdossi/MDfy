export const COUNTER_API_BASE = "https://api.counterapi.dev/v1/mdfy-metrics";
export const SESSION_COUNTED_KEY = "mdfy_session_counted";
export const LOCAL_VISITORS_KEY = "mdfy_local_visitors";
export const LOCAL_FILES_KEY = "mdfy_local_files_converted";

export type CounterSource = "global" | "local";

export interface CounterSnapshot {
  visitors: number;
  filesConverted: number;
  source: CounterSource;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface CounterServiceOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sessionStorageImpl?: StorageLike | null;
  localStorageImpl?: StorageLike | null;
}

interface CounterApiPayload {
  count?: number;
  value?: number;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function getSafeBrowserStorage(kind: "sessionStorage" | "localStorage"): StorageLike {
  try {
    if (typeof window !== "undefined" && window[kind]) {
      const storage = window[kind];
      const probe = "__mdfy_probe__";
      storage.setItem(probe, "1");
      storage.removeItem(probe);
      return storage;
    }
  } catch {
    // Fallback to ephemeral in-memory storage when cookies/storage are disabled
  }
  return createMemoryStorage();
}

function readInt(storage: StorageLike, key: string): number {
  try {
    const raw = storage.getItem(key);
    const parsed = raw ? Number.parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeInt(storage: StorageLike, key: string, value: number): void {
  try {
    storage.setItem(key, String(Math.max(0, Math.floor(value))));
  } catch {
    // Ignore storage quota or security errors silently
  }
}

function parseCounterCount(payload: unknown): number | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as CounterApiPayload;
  const candidate = typeof record.count === "number" ? record.count : record.value;
  if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
    return Math.floor(candidate);
  }
  return null;
}

export function formatCounterValue(value: number, locale = "pt-BR"): string {
  const safe = Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  return new Intl.NumberFormat(locale).format(safe);
}

export class CounterService {
  private readonly baseUrl: string;
  private readonly fetchImpl?: typeof fetch;
  private readonly sessionStorage: StorageLike;
  private readonly localStorage: StorageLike;

  constructor(options: CounterServiceOptions = {}) {
    this.baseUrl = (options.baseUrl ?? COUNTER_API_BASE).replace(/\/+$/, "");
    this.fetchImpl =
      options.fetchImpl ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
    this.sessionStorage =
      options.sessionStorageImpl === undefined
        ? getSafeBrowserStorage("sessionStorage")
        : (options.sessionStorageImpl ?? createMemoryStorage());
    this.localStorage =
      options.localStorageImpl === undefined
        ? getSafeBrowserStorage("localStorage")
        : (options.localStorageImpl ?? createMemoryStorage());
  }

  private async requestCount(path: string): Promise<number | null> {
    if (!this.fetchImpl) return null;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}/${path}`, {
        method: "GET",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        cache: "no-store",
      });
      if (!response.ok) return null;
      const data: unknown = await response.json();
      return parseCounterCount(data);
    } catch {
      // Blocked by ad-blocker, privacy shields, or offline — fail silently
      return null;
    }
  }

  private hasSessionCounted(): boolean {
    try {
      return this.sessionStorage.getItem(SESSION_COUNTED_KEY) === "true";
    } catch {
      return false;
    }
  }

  private markSessionCounted(): void {
    try {
      this.sessionStorage.setItem(SESSION_COUNTED_KEY, "true");
    } catch {
      // Ignore storage errors
    }
  }

  async initMetrics(): Promise<CounterSnapshot> {
    const alreadyCounted = this.hasSessionCounted();
    const visitorsPath = alreadyCounted ? "visitors/get" : "visitors/up";

    const [remoteVisitors, remoteFiles] = await Promise.all([
      this.requestCount(visitorsPath),
      this.requestCount("files-converted/get"),
    ]);

    if (remoteVisitors !== null && remoteFiles !== null) {
      if (!alreadyCounted) {
        this.markSessionCounted();
      }
      return {
        visitors: remoteVisitors,
        filesConverted: remoteFiles,
        source: "global",
      };
    }

    // Partial or full fallback when blocked/offline or counter uninitialized
    let localVisitors = readInt(this.localStorage, LOCAL_VISITORS_KEY);
    if (!alreadyCounted) {
      localVisitors += 1;
      writeInt(this.localStorage, LOCAL_VISITORS_KEY, localVisitors);
      this.markSessionCounted();
    } else if (localVisitors === 0) {
      localVisitors = 1;
      writeInt(this.localStorage, LOCAL_VISITORS_KEY, localVisitors);
    }

    const localFiles = readInt(this.localStorage, LOCAL_FILES_KEY);

    return {
      visitors: remoteVisitors ?? localVisitors,
      filesConverted: remoteFiles ?? localFiles,
      source: remoteVisitors !== null || remoteFiles !== null ? "global" : "local",
    };
  }

  async incrementConvertedFiles(): Promise<{ count: number; source: CounterSource }> {
    const remoteCount = await this.requestCount("files-converted/up");
    const nextLocal = readInt(this.localStorage, LOCAL_FILES_KEY) + 1;
    writeInt(this.localStorage, LOCAL_FILES_KEY, nextLocal);

    if (remoteCount !== null) {
      return { count: remoteCount, source: "global" };
    }
    return { count: nextLocal, source: "local" };
  }
}

export const defaultCounterService = new CounterService();
