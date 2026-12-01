import "server-only";

import type {
  StalkerChannel,
  StalkerEpgProgram,
  StalkerLinkResponse,
  StalkerProfile,
  StalkerTokenResponse,
  StalkerVodItemResponse,
  StalkerVodListResponse,
  StalkerConnection,
} from "./stalker-types";

const STALKER_UA =
  "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3";
const STALKER_DEVICE_UA = "Model: MAG250; Link: WiFi";
const HANDSHAKE_TIMEOUT_MS = 12_000;
const REQUEST_TIMEOUT_MS = 18_000;
/** Portal tokens are typically valid ~10 h; refresh early. */
const TOKEN_TTL_MS = 4 * 60 * 60 * 1000;

type CachedToken = { token: string; createdAt: number };

const tokenCache = new Map<string, CachedToken>();

function cacheKey(conn: StalkerConnection): string {
  return `${conn.portalUrl.toLowerCase()}\n${conn.mac}`;
}

/** MAC cookie + device headers every Stalker portal request must carry. */
export function buildStalkerHeaders(
  conn: StalkerConnection,
  token?: string | null
): Record<string, string> {
  const headers: Record<string, string> = {
    Cookie: `mac=${conn.mac}; stb_lang=en; timezone=UTC`,
    "User-Agent": STALKER_UA,
    "X-User-Agent": STALKER_DEVICE_UA,
    Accept: "application/json,text/plain,*/*",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function buildPortalUrl(
  conn: StalkerConnection,
  type: string,
  action: string,
  params: Record<string, string | number | undefined>
): string {
  const base = /\/c$/i.test(conn.portalUrl)
    ? `${conn.portalUrl}/portal.php`
    : `${conn.portalUrl}/c/portal.php`;
  const url = new URL(base);
  url.searchParams.set("type", type);
  url.searchParams.set("action", action);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

async function stalkerFetchJson(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<unknown> {
  const res = await fetch(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`stalker upstream ${res.status}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("stalker json parse failed");
  }
}

/** Perform the MAC handshake and cache the session token per portal + MAC. */
export async function stalkerHandshake(conn: StalkerConnection): Promise<string> {
  const url = buildPortalUrl(conn, "stb", "handshake", { token: "" });
  const raw = await stalkerFetchJson(
    url,
    buildStalkerHeaders(conn, null),
    HANDSHAKE_TIMEOUT_MS
  );
  const payload = raw as StalkerTokenResponse;
  const token = payload?.js?.token;
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("stalker handshake rejected this MAC address");
  }
  return token;
}

export function clearStalkerToken(conn: StalkerConnection): void {
  tokenCache.delete(cacheKey(conn));
}

/**
 * Get a valid session token: cached when fresh, handshake otherwise.
 * `force` re-handshakes (used when a portal answers 401 for a stale token).
 */
export async function getStalkerToken(
  conn: StalkerConnection,
  force = false
): Promise<string> {
  const key = cacheKey(conn);
  const cached = tokenCache.get(key);
  if (!force && cached && Date.now() - cached.createdAt < TOKEN_TTL_MS) {
    return cached.token;
  }
  const token = await stalkerHandshake(conn);
  tokenCache.set(key, { token, createdAt: Date.now() });
  return token;
}

async function requestWithToken(
  conn: StalkerConnection,
  type: string,
  action: string,
  params: Record<string, string | number | undefined>
): Promise<unknown> {
  const token = await getStalkerToken(conn);
  const url = buildPortalUrl(conn, type, action, params);
  try {
    return await stalkerFetchJson(
      url,
      buildStalkerHeaders(conn, token),
      REQUEST_TIMEOUT_MS
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "stalker upstream 401" || msg === "stalker upstream 403") {
      clearStalkerToken(conn);
      const fresh = await getStalkerToken(conn, true);
      return await stalkerFetchJson(
        url,
        buildStalkerHeaders(conn, fresh),
        REQUEST_TIMEOUT_MS
      );
    }
    throw e;
  }
}

/** Authenticated portal request returning the `js` envelope (or null). */
export async function stalkerRequestJs(
  conn: StalkerConnection,
  type: string,
  action: string,
  params: Record<string, string | number | undefined> = {}
): Promise<Record<string, unknown> | unknown[] | null> {
  const raw = (await requestWithToken(conn, type, action, params)) as {
    js?: unknown;
  } | null;
  if (raw === null || typeof raw !== "object") return null;
  const js = (raw as { js?: unknown }).js;
  if (js === null || js === undefined) return null;
  if (typeof js === "object" || Array.isArray(js)) {
    return js as Record<string, unknown> | unknown[];
  }
  return null;
}

/** Verify a MAC can open a portal session (used by login / save-account flows). */
export async function verifyStalkerConnection(
  conn: StalkerConnection
): Promise<boolean> {
  try {
    const profile = (await stalkerRequestJs(
      conn,
      "stb",
      "get_profile"
    )) as StalkerProfile | null;
    return profile !== null;
  } catch {
    return false;
  }
}

export async function fetchStalkerChannels(
  conn: StalkerConnection
): Promise<StalkerChannel[]> {
  const js = await stalkerRequestJs(conn, "itv", "get_all_channels", {
    p: 1,
    P: 1,
  });
  const data = js && !Array.isArray(js) ? (js as { data?: unknown }).data : js;
  return Array.isArray(data) ? (data as StalkerChannel[]) : [];
}

export type StalkerCategoryEntry = { id: string; title: string };

export async function fetchStalkerVodCategories(
  conn: StalkerConnection,
  kind: "vod" | "series"
): Promise<StalkerCategoryEntry[]> {
  const js = await stalkerRequestJs(conn, kind, "get_categories");
  if (!Array.isArray(js)) return [];
  return (js as NonNullable<StalkerVodListResponse["js"]> & unknown[]).map(
    (entry) => {
      const c = entry as { id?: unknown; title?: unknown; alias?: unknown };
      return {
        id: String(c.id ?? ""),
        title: String(c.title ?? c.alias ?? "").trim(),
      };
    }
  );
}

export async function fetchStalkerVodPage(
  conn: StalkerConnection,
  kind: "vod" | "series",
  page: number
): Promise<{
  items: NonNullable<StalkerVodListResponse["js"]>["data"];
  totalPages: number;
}> {
  const js = await stalkerRequestJs(conn, kind, "get_all_vod", { p: page });
  if (!js || Array.isArray(js)) {
    return { items: [], totalPages: page };
  }
  const data = (js as { data?: unknown }).data;
  const totalPagesRaw = (js as { total_pages?: unknown }).total_pages;
  const totalPages = Number(totalPagesRaw);
  return {
    items: Array.isArray(data)
      ? (data as NonNullable<StalkerVodListResponse["js"]>["data"])
      : [],
    totalPages:
      Number.isFinite(totalPages) && totalPages > 0 ? totalPages : page,
  };
}

export async function fetchStalkerVodItem(
  conn: StalkerConnection,
  id: string
): Promise<StalkerVodItemResponse["js"] | null> {
  const js = await stalkerRequestJs(conn, "vod", "get_item", { id });
  if (!js || Array.isArray(js)) return null;
  return js as StalkerVodItemResponse["js"];
}

export async function fetchStalkerSeriesItem(
  conn: StalkerConnection,
  id: string
): Promise<StalkerVodItemResponse["js"] | null> {
  const js = await stalkerRequestJs(conn, "series", "get_item", { id });
  if (!js || Array.isArray(js)) return null;
  return js as StalkerVodItemResponse["js"];
}

/**
 * Resolve a playback `cmd` into a direct URL via `create_link`.
 * Returns null when the portal only returns the same cmd back.
 */
export async function createStalkerLink(
  conn: StalkerConnection,
  kind: "itv" | "vod" | "series",
  cmd: string
): Promise<string | null> {
  const js = await stalkerRequestJs(conn, kind, "create_link", { cmd });
  if (!js || Array.isArray(js)) return null;
  const resolved = (js as StalkerLinkResponse["js"])?.cmd;
  if (typeof resolved !== "string" || resolved.trim().length === 0) {
    return null;
  }
  return parseStalkerCmd(resolved);
}

export async function fetchStalkerEpg(
  conn: StalkerConnection,
  channelId: string,
  period: number
): Promise<StalkerEpgProgram[]> {
  const js = await stalkerRequestJs(conn, "itv", "get_epg_info", {
    channel_id: channelId,
    period,
  });
  if (!js || Array.isArray(js)) return [];
  const data = (js as { data?: unknown }).data;
  if (Array.isArray(data)) return data as StalkerEpgProgram[];
  if (data && typeof data === "object") {
    const first = Object.values(data as Record<string, unknown>)[0];
    if (Array.isArray(first)) return first as StalkerEpgProgram[];
  }
  return [];
}

/**
 * Stalker `cmd` values wrap the stream URL with a loader prefix
 * (`ffmpeg <url>`, `auto <url>`, `mediaurl <url>`). Extract the URL.
 */
export function parseStalkerCmd(cmd: string): string | null {
  let value = cmd.trim();
  if (!value) return null;
  const prefixMatch = /^(ffmpeg|auto|mediaurl|ffrt)\s+/i.exec(value);
  if (prefixMatch) {
    value = value.slice(prefixMatch[0].length).trim();
  }
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  if (/^dvb:\/\//i.test(value)) {
    return null;
  }
  const embedded = /https?:\/\/\S+/i.exec(value);
  return embedded ? embedded[0] : null;
}
