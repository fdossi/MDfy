import { describe, expect, it, vi } from "vitest";
import {
  COUNTER_API_BASE,
  CounterService,
  formatCounterValue,
  LOCAL_FILES_KEY,
  LOCAL_VISITORS_KEY,
  SESSION_COUNTED_KEY,
  type StorageLike,
} from "../app/lib/counter-service";

function makeStorage(initial: Record<string, string> = {}): StorageLike {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

describe("CounterService (mdfy-metrics)", () => {
  it("increments visitors on first session load and reads files-converted without leaking metadata", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/visitors/up")) {
        return new Response(JSON.stringify({ count: 1248 }), { status: 200 });
      }
      if (url.endsWith("/files-converted/get")) {
        return new Response(JSON.stringify({ count: 3910 }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });

    const session = makeStorage();
    const local = makeStorage();
    const service = new CounterService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      sessionStorageImpl: session,
      localStorageImpl: local,
    });

    const snapshot = await service.initMetrics();

    expect(snapshot).toEqual({
      visitors: 1248,
      filesConverted: 3910,
      source: "global",
    });
    expect(session.getItem(SESSION_COUNTED_KEY)).toBe("true");
    expect(calls.map((c) => c.url)).toEqual([
      `${COUNTER_API_BASE}/visitors/up`,
      `${COUNTER_API_BASE}/files-converted/get`,
    ]);
    for (const call of calls) {
      expect(call.init?.method).toBe("GET");
      expect(call.init?.credentials).toBe("omit");
      expect(call.init?.referrerPolicy).toBe("no-referrer");
      expect(call.init?.body).toBeUndefined();
    }
  });

  it("uses /visitors/get instead of /visitors/up on page refresh within the same session", async () => {
    const calledUrls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calledUrls.push(url);
      if (url.endsWith("/visitors/get")) {
        return new Response(JSON.stringify({ count: 1248 }), { status: 200 });
      }
      if (url.endsWith("/files-converted/get")) {
        return new Response(JSON.stringify({ count: 3910 }), { status: 200 });
      }
      return new Response("unexpected", { status: 500 });
    });

    const session = makeStorage({ [SESSION_COUNTED_KEY]: "true" });
    const service = new CounterService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      sessionStorageImpl: session,
      localStorageImpl: makeStorage(),
    });

    const snapshot = await service.initMetrics();

    expect(snapshot.visitors).toBe(1248);
    expect(calledUrls).toEqual([
      `${COUNTER_API_BASE}/visitors/get`,
      `${COUNTER_API_BASE}/files-converted/get`,
    ]);
  });

  it("calls /files-converted/up on successful file conversion", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(`${COUNTER_API_BASE}/files-converted/up`);
      return new Response(JSON.stringify({ count: 3911 }), { status: 200 });
    });

    const service = new CounterService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      sessionStorageImpl: makeStorage(),
      localStorageImpl: makeStorage(),
    });

    const result = await service.incrementConvertedFiles();
    expect(result).toEqual({ count: 3911, source: "global" });
  });

  it("falls back silently to localStorage when api.counterapi.dev is blocked or offline", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchMock = vi.fn(async () => {
      throw new TypeError("Failed to fetch (blocked by privacy shield)");
    });

    const session = makeStorage();
    const local = makeStorage();
    const service = new CounterService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      sessionStorageImpl: session,
      localStorageImpl: local,
    });

    const first = await service.initMetrics();
    expect(first).toEqual({ visitors: 1, filesConverted: 0, source: "local" });
    expect(local.getItem(LOCAL_VISITORS_KEY)).toBe("1");

    // Second load in same session should NOT increment local visitors again
    const second = await service.initMetrics();
    expect(second).toEqual({ visitors: 1, filesConverted: 0, source: "local" });

    // Converting a file increments local files-converted cleanly
    const inc = await service.incrementConvertedFiles();
    expect(inc).toEqual({ count: 1, source: "local" });
    expect(local.getItem(LOCAL_FILES_KEY)).toBe("1");
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it("formats values with pt-BR thousands separators", () => {
    expect(formatCounterValue(1248, "pt-BR")).toBe("1.248");
    expect(formatCounterValue(3910, "pt-BR")).toBe("3.910");
  });
});
