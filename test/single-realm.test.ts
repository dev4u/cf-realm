import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { SingleRealm, timingSafeEqual, type Env } from "../src/index";

const REALM_ID = "example";
const REALM_TOKEN = "realm-token";
const NONCE = "00112233445566778899aabbccddeeff";
const OBFS = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

class MemoryStorage {
  private values = new Map<string, unknown>();
  alarmAt: number | null = null;

  async get<T>(key: string): Promise<T | undefined> {
    return this.values.get(key) as T | undefined;
  }

  async put(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }

  async setAlarm(value: number): Promise<void> {
    this.alarmAt = value;
  }

  async deleteAlarm(): Promise<void> {
    this.alarmAt = null;
  }
}

function createRealm(storage = new MemoryStorage(), envOverrides: Partial<Env> = {}): SingleRealm {
  const ctx = { storage } as unknown as DurableObjectState;
  const env = {
    REALM: {} as DurableObjectNamespace<SingleRealm>,
    REALM_ID,
    REALM_TOKEN,
    DEBUG: "false",
    ...envOverrides,
  } satisfies Env;
  return new SingleRealm(ctx, env);
}

function auth(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}` };
}

function request(method: string, path: string, token = REALM_TOKEN, body?: unknown): Request {
  return new Request(`https://realm.test${path}`, {
    method,
    headers: {
      ...auth(token),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

async function register(realm: SingleRealm, addresses = ["203.0.113.10:4433"]): Promise<string> {
  const response = await realm.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, { addresses }));
  expect(response.status).toBe(200);
  const body = await json<{ session_id: string }>(response);
  return body.session_id;
}

describe("SingleRealm protocol", () => {
  it("returns 400 instead of throwing for malformed realm names", async () => {
    const realm = createRealm();

    const response = await realm.fetch(request("POST", "/v1/%E0%A4%A", REALM_TOKEN, {
      addresses: ["203.0.113.10:4433"],
    }));
    const body = await json<{ error: string; message: string }>(response);

    expect(response.status).toBe(400);
    expect(body).toEqual({ error: "bad_request", message: "invalid realm name" });
  });

  it("returns 405 for known paths with unsupported methods", async () => {
    const realm = createRealm();

    const response = await realm.fetch(request("POST", `/v1/${REALM_ID}/events`));
    const body = await json<{ error: string; message: string }>(response);

    expect(response.status).toBe(405);
    expect(body).toEqual({ error: "bad_request", message: "method not allowed" });
  });

  it("updates cached addresses through heartbeat and returns them on connect fallback", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-30T00:00:00.000Z"));
    try {
      const realm = createRealm();
      const sessionId = await register(realm);

      const heartbeat = await realm.fetch(request("POST", `/v1/${REALM_ID}/heartbeat`, sessionId, {
        addresses: ["203.0.113.11:4433"],
      }));
      expect(heartbeat.status).toBe(200);

      const connect = realm.fetch(request("POST", `/v1/${REALM_ID}/connect`, REALM_TOKEN, {
        addresses: ["198.51.100.20:4433"],
        nonce: NONCE,
        obfs: OBFS,
      }));

      await vi.advanceTimersByTimeAsync(10_000);

      const response = await connect;
      const body = await json<{ addresses: string[]; nonce: string; obfs: string }>(response);

      expect(response.status).toBe(200);
      expect(body).toEqual({
        addresses: ["203.0.113.11:4433"],
        nonce: NONCE,
        obfs: OBFS,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for connect-response and returns fresh addresses", async () => {
    const realm = createRealm();
    const sessionId = await register(realm, ["203.0.113.10:4433"]);

    const connect = realm.fetch(request("POST", `/v1/${REALM_ID}/connect`, REALM_TOKEN, {
      addresses: ["198.51.100.20:4433"],
      nonce: NONCE,
      obfs: OBFS,
    }));

    await vi.waitFor(async () => {
      const response = await realm.fetch(request("POST", `/v1/${REALM_ID}/connects/${NONCE}`, sessionId, {
        addresses: ["198.51.100.1:9999"],
      }));
      expect(response.status).toBe(204);
    });

    const response = await connect;
    const body = await json<{ addresses: string[]; nonce: string; obfs: string }>(response);

    expect(response.status).toBe(200);
    expect(body).toEqual({
      addresses: ["198.51.100.1:9999"],
      nonce: NONCE,
      obfs: OBFS,
    });
  });

  it("rejects unknown connect-response nonces", async () => {
    const realm = createRealm();
    const sessionId = await register(realm);

    const response = await realm.fetch(request("POST", `/v1/${REALM_ID}/connects/${NONCE}`, sessionId, {
      addresses: ["198.51.100.1:9999"],
    }));
    const body = await json<{ error: string }>(response);

    expect(response.status).toBe(403);
    expect(body.error).toBe("attempt_not_found");
  });

  it("allows duplicate registration when no event stream is attached", async () => {
    const realm = createRealm();
    await register(realm);

    const response = await realm.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, {
      addresses: ["203.0.113.11:4433"],
    }));

    expect(response.status).toBe(200);
  });

  it("replaces an active session when registering with the realm token", async () => {
    const realm = createRealm();
    const sessionId = await register(realm);
    const events = await realm.fetch(request("GET", `/v1/${REALM_ID}/events`, sessionId));
    expect(events.status).toBe(200);

    const response = await realm.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, {
      addresses: ["203.0.113.11:4433"],
    }));
    const body = await json<{ session_id: string }>(response);

    expect(response.status).toBe(200);
    expect(body.session_id).not.toBe(sessionId);

    const heartbeat = await realm.fetch(request("POST", `/v1/${REALM_ID}/heartbeat`, sessionId, {
      addresses: ["203.0.113.10:4433"],
    }));
    expect(heartbeat.status).toBe(401);
    await events.body?.cancel();
  });

  it("cancels in-flight connects when a new registration replaces the session", async () => {
    const realm = createRealm();
    await register(realm);

    const connect = realm.fetch(request("POST", `/v1/${REALM_ID}/connect`, REALM_TOKEN, {
      addresses: ["198.51.100.20:4433"],
      nonce: NONCE,
      obfs: OBFS,
    }));

    const registerResponse = await realm.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, {
      addresses: ["203.0.113.11:4433"],
    }));
    expect(registerResponse.status).toBe(200);

    const response = await connect;
    const body = await json<{ error: string; message: string }>(response);

    expect(response.status).toBe(403);
    expect(body).toEqual({ error: "realm_not_found", message: "realm not registered" });
  });

  it("does not restore sessions from Durable Object storage after a new instance starts", async () => {
    const storage = new MemoryStorage();
    const firstRealm = createRealm(storage);
    await register(firstRealm, ["203.0.113.10:4433"]);

    const restartedRealm = createRealm(storage);
    const response = await restartedRealm.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, {
      addresses: ["203.0.113.11:4433"],
    }));

    expect(response.status).toBe(200);
  });

  it("rejects non-object JSON bodies with 400", async () => {
    const realm = createRealm();
    await register(realm);

    for (const raw of ["null", "123", "[]", "\"text\""]) {
      const response = await realm.fetch(new Request(`https://realm.test/v1/${REALM_ID}`, {
        method: "POST",
        headers: {
          ...auth(REALM_TOKEN),
          "Content-Type": "application/json",
        },
        body: raw,
      }));
      const body = await json<{ error: string; message: string }>(response);

      expect(response.status).toBe(400);
      expect(body).toEqual({ error: "bad_request", message: "request body must be a json object" });
    }
  });

  it("does not let a stale heartbeat overwrite a newly registered session", async () => {
    const realm = createRealm();
    const oldSession = await register(realm, ["203.0.113.10:4433"]);

    const heartbeatRequest = request("POST", `/v1/${REALM_ID}/heartbeat`, oldSession, {
      addresses: ["203.0.113.12:4433"],
    });
    let releaseBody!: () => void;
    const bodyGate = new Promise<void>((resolve) => {
      releaseBody = resolve;
    });
    let markBodyReadStarted!: () => void;
    const bodyReadStarted = new Promise<void>((resolve) => {
      markBodyReadStarted = resolve;
    });
    const originalArrayBuffer = heartbeatRequest.arrayBuffer.bind(heartbeatRequest);
    heartbeatRequest.arrayBuffer = async () => {
      markBodyReadStarted();
      await bodyGate;
      return originalArrayBuffer();
    };

    const heartbeatPromise = realm.fetch(heartbeatRequest);
    await bodyReadStarted;

    const newSession = await register(realm, ["203.0.113.11:4433"]);
    expect(newSession).not.toBe(oldSession);
    releaseBody();

    const heartbeat = await heartbeatPromise;
    expect(heartbeat.status).toBe(401);

    const newHeartbeat = await realm.fetch(request("POST", `/v1/${REALM_ID}/heartbeat`, newSession));
    expect(newHeartbeat.status).toBe(200);
  });

  it("keeps the new event stream keepalive after an old stream aborts", async () => {
    vi.useFakeTimers();
    try {
      const realm = createRealm();
      const sessionId = await register(realm);
      const firstAbort = new AbortController();
      const first = await realm.fetch(new Request(`https://realm.test/v1/${REALM_ID}/events`, {
        headers: auth(sessionId),
        signal: firstAbort.signal,
      }));
      expect(first.status).toBe(200);

      const secondAbort = new AbortController();
      const second = await realm.fetch(new Request(`https://realm.test/v1/${REALM_ID}/events`, {
        headers: auth(sessionId),
        signal: secondAbort.signal,
      }));
      expect(second.status).toBe(200);

      const reader = second.body!.getReader();
      const decoder = new TextDecoder();
      const connected = await reader.read();
      expect(decoder.decode(connected.value)).toContain("connected");

      firstAbort.abort();
      const keepaliveRead = reader.read();
      await vi.advanceTimersByTimeAsync(15_000);
      let resolved = false;
      keepaliveRead.then(() => {
        resolved = true;
      });
      await Promise.resolve();

      expect(resolved).toBe(true);
      const keepalive = await keepaliveRead;
      expect(decoder.decode(keepalive.value)).toContain("keepalive");

      secondAbort.abort();
      await reader.cancel();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the keepalive timer when writing to the event stream fails", async () => {
    vi.useFakeTimers();
    try {
      const realm = createRealm();
      const sessionId = await register(realm);
      const events = await realm.fetch(request("GET", `/v1/${REALM_ID}/events`, sessionId));
      const reader = events.body!.getReader();
      await reader.cancel();

      await vi.advanceTimersByTimeAsync(15_000);
      await Promise.resolve();
      await Promise.resolve();

      const internals = realm as unknown as { eventWriter: unknown; eventKeepalive: unknown };
      expect(internals.eventWriter).toBeNull();
      expect(internals.eventKeepalive).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not create an event stream for an already aborted request", async () => {
    const realm = createRealm();
    const sessionId = await register(realm);
    const abortController = new AbortController();
    const abortedRequest = new Request(`https://realm.test/v1/${REALM_ID}/events`, {
      headers: auth(sessionId),
      signal: abortController.signal,
    });
    abortController.abort();

    const response = await realm.fetch(abortedRequest);
    const body = await json<{ error: string; message: string }>(response);

    expect(response.status).toBe(499);
    expect(body).toEqual({ error: "client_closed_request", message: "client disconnected" });
    const internals = realm as unknown as { eventWriter: unknown; eventKeepalive: unknown };
    expect(internals.eventWriter).toBeNull();
    expect(internals.eventKeepalive).toBeNull();
  });

  it("returns 500 internal_error when required configuration is empty", async () => {
    const noToken = createRealm(new MemoryStorage(), { REALM_TOKEN: "" });
    const tokenResponse = await noToken.fetch(request("POST", `/v1/${REALM_ID}`, "anything", {
      addresses: ["203.0.113.10:4433"],
    }));
    const tokenBody = await json<{ error: string; message: string }>(tokenResponse);

    expect(tokenResponse.status).toBe(500);
    expect(tokenBody.error).toBe("internal_error");
    expect(tokenBody.message).toContain("REALM_TOKEN");

    const noId = createRealm(new MemoryStorage(), { REALM_ID: "" });
    const idResponse = await noId.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, {
      addresses: ["203.0.113.10:4433"],
    }));
    const idBody = await json<{ error: string; message: string }>(idResponse);

    expect(idResponse.status).toBe(500);
    expect(idBody.error).toBe("internal_error");
    expect(idBody.message).toContain("REALM_ID");

    const unknownRouteResponse = await noId.fetch(request("GET", "/unknown"));
    const unknownRouteBody = await json<{ error: string; message: string }>(unknownRouteResponse);
    expect(unknownRouteResponse.status).toBe(500);
    expect(unknownRouteBody.error).toBe("internal_error");
    expect(unknownRouteBody.message).toContain("REALM_ID");
  });

  it("enforces a custom REALM_NAME_PATTERN and rejects an invalid regex", async () => {
    const patterned = createRealm(new MemoryStorage(), { REALM_NAME_PATTERN: "^[a-z]+$" });

    const rejected = await patterned.fetch(request("POST", "/v1/UPPER", REALM_TOKEN, {
      addresses: ["203.0.113.10:4433"],
    }));
    expect(rejected.status).toBe(400);
    expect((await json<{ error: string }>(rejected)).error).toBe("bad_request");

    const mismatched = await patterned.fetch(request("POST", "/v1/other", REALM_TOKEN, {
      addresses: ["203.0.113.10:4433"],
    }));
    expect(mismatched.status).toBe(403);

    const invalid = createRealm(new MemoryStorage(), { REALM_NAME_PATTERN: "[" });
    const invalidResponse = await invalid.fetch(request("POST", `/v1/${REALM_ID}`, REALM_TOKEN, {
      addresses: ["203.0.113.10:4433"],
    }));
    const invalidBody = await json<{ error: string; message: string }>(invalidResponse);

    expect(invalidResponse.status).toBe(500);
    expect(invalidBody.error).toBe("internal_error");
    expect(invalidBody.message).toContain("REALM_NAME_PATTERN");

    const unknownRouteResponse = await invalid.fetch(request("GET", "/unknown"));
    const unknownRouteBody = await json<{ error: string; message: string }>(unknownRouteResponse);
    expect(unknownRouteResponse.status).toBe(500);
    expect(unknownRouteBody.error).toBe("internal_error");
    expect(unknownRouteBody.message).toContain("REALM_NAME_PATTERN");
  });

  it("rejects oversized bodies from Content-Length without buffering the body", async () => {
    const realm = createRealm();
    const oversized = new Request(`https://realm.test/v1/${REALM_ID}`, {
      method: "POST",
      headers: {
        ...auth(REALM_TOKEN),
        "Content-Type": "application/json",
        "Content-Length": "5000",
      },
      body: "x".repeat(5000),
    });
    oversized.arrayBuffer = async () => {
      throw new Error("arrayBuffer must not be called for a Content-Length overflow");
    };

    const response = await realm.fetch(oversized);
    const body = await json<{ error: string; message: string }>(response);

    expect(response.status).toBe(400);
    expect(body).toEqual({ error: "bad_request", message: "request body too large" });
  });

  it("removes the pending connect attempt when the request is aborted", async () => {
    const realm = createRealm();
    const sessionId = await register(realm);
    const pendingMap = (realm as unknown as { pending: Map<string, unknown> }).pending;

    const abortController = new AbortController();
    const abortedConnect = realm.fetch(new Request(`https://realm.test/v1/${REALM_ID}/connect`, {
      method: "POST",
      headers: { ...auth(REALM_TOKEN), "Content-Type": "application/json" },
      body: JSON.stringify({
        addresses: ["198.51.100.20:4433"],
        nonce: NONCE,
        obfs: OBFS,
      }),
      signal: abortController.signal,
    }));

    await vi.waitFor(() => {
      expect(pendingMap.size).toBe(1);
    });
    abortController.abort();

    const abortedResponse = await abortedConnect;
    const abortedBody = await json<{ error: string; message: string }>(abortedResponse);
    expect(abortedResponse.status).toBe(499);
    expect(abortedBody).toEqual({ error: "client_closed_request", message: "client disconnected" });
    expect(pendingMap.size).toBe(0);

    const retryConnect = realm.fetch(request("POST", `/v1/${REALM_ID}/connect`, REALM_TOKEN, {
      addresses: ["198.51.100.20:4433"],
      nonce: NONCE,
      obfs: OBFS,
    }));

    await vi.waitFor(async () => {
      const response = await realm.fetch(request("POST", `/v1/${REALM_ID}/connects/${NONCE}`, sessionId, {
        addresses: ["198.51.100.1:9999"],
      }));
      expect(response.status).toBe(204);
    });

    const retryResponse = await retryConnect;
    const body = await json<{ addresses: string[] }>(retryResponse);

    expect(retryResponse.status).toBe(200);
    expect(body.addresses).toEqual(["198.51.100.1:9999"]);
  });

  it("does not queue a punch event for an already aborted connect", async () => {
    const realm = createRealm();
    await register(realm);
    const eventQueue = (realm as unknown as { eventQueue: string[] }).eventQueue;

    const abortController = new AbortController();
    const abortedRequest = new Request(`https://realm.test/v1/${REALM_ID}/connect`, {
      method: "POST",
      headers: { ...auth(REALM_TOKEN), "Content-Type": "application/json" },
      body: JSON.stringify({
        addresses: ["198.51.100.20:4433"],
        nonce: NONCE,
        obfs: OBFS,
      }),
      signal: abortController.signal,
    });
    const bytes = await abortedRequest.arrayBuffer();
    abortedRequest.arrayBuffer = async () => bytes;
    abortController.abort();

    const response = await realm.fetch(abortedRequest);
    const body = await json<{ error: string; message: string }>(response);

    expect(response.status).toBe(499);
    expect(body).toEqual({ error: "client_closed_request", message: "client disconnected" });
    expect(eventQueue).toEqual([]);
  });

  it("does not send a canceled punch when its nonce is reused", async () => {
    const realm = createRealm();
    const sessionId = await register(realm);
    const pendingMap = (realm as unknown as { pending: Map<string, unknown> }).pending;
    const startConnect = (address: string, signal: AbortSignal): Promise<Response> => realm.fetch(new Request(`https://realm.test/v1/${REALM_ID}/connect`, {
      method: "POST",
      headers: { ...auth(REALM_TOKEN), "Content-Type": "application/json" },
      body: JSON.stringify({ addresses: [address], nonce: NONCE, obfs: OBFS }),
      signal,
    }));

    const firstController = new AbortController();
    const firstConnect = startConnect("198.51.100.20:4433", firstController.signal);
    await vi.waitFor(() => {
      expect(pendingMap.has(NONCE)).toBe(true);
    });
    firstController.abort();
    expect((await firstConnect).status).toBe(499);

    const retryController = new AbortController();
    const retryConnect = startConnect("198.51.100.21:4433", retryController.signal);
    await vi.waitFor(() => {
      expect(pendingMap.has(NONCE)).toBe(true);
    });

    const events = await realm.fetch(request("GET", `/v1/${REALM_ID}/events`, sessionId));
    expect(events.status).toBe(200);
    const reader = events.body!.getReader();
    try {
      const decoder = new TextDecoder();
      const connected = await reader.read();
      expect(decoder.decode(connected.value)).toContain("connected");
      const punch = await reader.read();
      const payload = decoder.decode(punch.value);
      expect(payload).toContain("event: punch");
      expect(payload).toContain("198.51.100.21:4433");
      expect(payload).not.toContain("198.51.100.20:4433");
    } finally {
      retryController.abort();
      await retryConnect;
      await reader.cancel();
    }
  });

  it("does not let canceled punches consume the whole event buffer", async () => {
    const realm = createRealm();
    await register(realm);
    const pendingMap = (realm as unknown as { pending: Map<string, unknown> }).pending;
    const startConnect = (nonce: string, signal: AbortSignal): Promise<Response> => realm.fetch(new Request(`https://realm.test/v1/${REALM_ID}/connect`, {
      method: "POST",
      headers: { ...auth(REALM_TOKEN), "Content-Type": "application/json" },
      body: JSON.stringify({
        addresses: ["198.51.100.20:4433"],
        nonce,
        obfs: OBFS,
      }),
      signal,
    }));

    for (let index = 0; index < 16; index += 1) {
      const nonce = index.toString(16).padStart(32, "0");
      const controller = new AbortController();
      const connect = startConnect(nonce, controller.signal);
      await vi.waitFor(() => {
        expect(pendingMap.has(nonce)).toBe(true);
      });
      controller.abort();
      expect((await connect).status).toBe(499);
    }
    expect(pendingMap.size).toBe(0);

    const nonce = "ff".repeat(16);
    const controller = new AbortController();
    let settled = false;
    const connect = startConnect(nonce, controller.signal).then((response) => {
      settled = true;
      return response;
    });
    await vi.waitFor(() => {
      expect(pendingMap.has(nonce) || settled).toBe(true);
    });
    if (pendingMap.has(nonce)) {
      controller.abort();
    }

    const response = await connect;
    expect(response.status).toBe(499);
    expect(pendingMap.size).toBe(0);
  });
});

describe("deployment configuration", () => {
  it("does not require generated realm credentials as secrets", () => {
    const config = JSON.parse(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8")) as {
      secrets?: { required?: string[] };
    };

    expect(config.secrets?.required ?? []).not.toContain("REALM_ID");
    expect(config.secrets?.required ?? []).not.toContain("REALM_TOKEN");
  });
});

describe("timingSafeEqual", () => {
  it("returns true only for equal strings", () => {
    expect(timingSafeEqual("session-token", "session-token")).toBe(true);
    expect(timingSafeEqual("session-token", "session-tokeN")).toBe(false);
    expect(timingSafeEqual("session-token", "session-toke")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
    expect(timingSafeEqual("", "a")).toBe(false);
  });
});
