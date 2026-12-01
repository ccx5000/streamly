import "server-only";

import type {
  Category,
  LiveStream,
  SeriesEpisode,
  SeriesItem,
  VodStream,
  XtreamCredentials,
} from "@/lib/xtream-types";

import {
  createStalkerLink,
  fetchStalkerChannels,
  fetchStalkerEpg,
  fetchStalkerSeriesItem,
  fetchStalkerVodCategories,
  fetchStalkerVodItem,
  fetchStalkerVodPage,
  parseStalkerCmd,
} from "./stalker-client";
import {
  isStalkerCreds,
  normalizeMacAddress,
  normalizeStalkerPortal,
  type StalkerChannel,
  type StalkerConnection,
  type StalkerVodItem,
} from "./stalker-types";

const CHANNELS_CACHE_TTL_MS = 60_000;
const LIST_CACHE_TTL_MS = 5 * 60_000;
const MAX_VOD_PAGES = 25;
const VOD_PAGE_FETCH_CONCURRENCY = 4;

type CacheEntry<T> = { value: T; expiresAt: number };

const channelsCache = new Map<string, CacheEntry<StalkerChannel[]>>();
const listCache = new Map<
  string,
  CacheEntry<{ categories: Category[]; items: (VodStream | SeriesItem)[] }>
>();

function connFromCreds(creds: XtreamCredentials): StalkerConnection | null {
  const portalUrl = normalizeStalkerPortal(creds.server);
  const mac = normalizeMacAddress(creds.mac || creds.username);
  if (!portalUrl || !mac) return null;
  return { portalUrl, mac };
}

export function stalkerBridgeCacheKey(conn: StalkerConnection): string {
  return `${conn.portalUrl.toLowerCase()}\n${conn.mac}`;
}

/** Drop memoized portal catalogs (token loss, tests, manual refresh). */
export function clearStalkerBridgeCaches(): void {
  channelsCache.clear();
  listCache.clear();
}

async function loadChannels(
  conn: StalkerConnection
): Promise<StalkerChannel[]> {
  const key = stalkerBridgeCacheKey(conn);
  const cached = channelsCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }
  const channels = await fetchStalkerChannels(conn);
  channelsCache.set(key, {
    value: channels,
    expiresAt: Date.now() + CHANNELS_CACHE_TTL_MS,
  });
  return channels;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    (async () => {
      while (next < items.length) {
        const idx = next++;
        results[idx] = await fn(items[idx]);
      }
    })()
  );
  await Promise.all(workers);
  return results;
}

function channelCategoryMap(
  channels: StalkerChannel[]
): Map<string, string> {
  const map = new Map<string, string>();
  for (const ch of channels) {
    const id = ch.tv_genre_id === undefined ? null : String(ch.tv_genre_id);
    if (id === null || id === "" || map.has(id)) continue;
    map.set(id, String(ch.genre_name ?? "").trim() || `Genre ${id}`);
  }
  return map;
}

function channelToLiveStream(ch: StalkerChannel): LiveStream | null {
  const rawId = ch.id;
  const streamId = Number(rawId);
  if (!Number.isFinite(streamId) || streamId <= 0) return null;
  const direct = parseStalkerCmd(String(ch.cmd ?? "")) ?? "";
  return {
    num: Number(ch.number ?? streamId) || streamId,
    name: String(ch.name ?? `Channel ${streamId}`).trim(),
    stream_type: "live",
    stream_id: streamId,
    stream_icon: String(ch.logo ?? ""),
    epg_channel_id: String(rawId),
    added: "",
    is_adult: Number(ch.censored) === 1 ? 1 : 0,
    category_id: String(ch.tv_genre_id ?? "0"),
    tv_archive: Number(ch.tv_archive) === 1 ? 1 : 0,
    direct_source: direct,
    tv_archive_duration: Number(ch.tv_archive_duration) || 0,
  };
}

function stalkerItemToVodStream(item: StalkerVodItem): VodStream | null {
  const streamId = Number(item.id);
  if (!Number.isFinite(streamId) || streamId <= 0) return null;
  return {
    num: streamId,
    name: String(item.name ?? item.o_name ?? item.title ?? `Movie ${streamId}`),
    title: String(item.name ?? item.o_name ?? item.title ?? ""),
    year: item.year === undefined ? undefined : String(item.year),
    stream_type: "movie",
    stream_id: streamId,
    stream_icon: String(item.poster ?? item.screenshot ?? ""),
    rating: item.rating === undefined ? undefined : String(item.rating),
    added: "",
    is_adult: 0,
    category_id: String(item.category_id ?? "0"),
    container_extension: "mp4",
    direct_source: parseStalkerCmd(String(item.cmd ?? "")) ?? "",
  };
}

function stalkerItemToSeriesItem(item: StalkerVodItem): SeriesItem | null {
  const seriesId = Number(item.id);
  if (!Number.isFinite(seriesId) || seriesId <= 0) return null;
  const genreText = Array.isArray(item.genres)
    ? item.genres
        .map((g) => String(g?.title ?? ""))
        .filter(Boolean)
        .join(", ")
    : typeof item.genres === "string"
      ? item.genres
      : "";
  return {
    num: seriesId,
    name: String(item.name ?? item.o_name ?? item.title ?? `Series ${seriesId}`),
    title: String(item.name ?? item.o_name ?? item.title ?? ""),
    year: item.year === undefined ? undefined : String(item.year),
    series_id: seriesId,
    cover: String(item.poster ?? item.screenshot ?? ""),
    plot: String(item.description ?? ""),
    cast: String(item.cast ?? ""),
    director: String(item.director ?? ""),
    genre: genreText,
    releaseDate: item.year === undefined ? undefined : String(item.year),
    rating: item.rating === undefined ? undefined : String(item.rating),
    category_id: String(item.category_id ?? "0"),
  };
}

async function loadVodList(
  conn: StalkerConnection,
  kind: "vod" | "series"
): Promise<{ categories: Category[]; items: (VodStream | SeriesItem)[] }> {
  const key = `${stalkerBridgeCacheKey(conn)}|${kind}`;
  const cached = listCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }
  const categoriesRaw = await fetchStalkerVodCategories(conn, kind);
  const categories: Category[] = categoriesRaw
    .filter((c) => c.id !== "" && c.title !== "")
    .map((c) => ({
      category_id: c.id,
      category_name: c.title,
      parent_id: 0,
    }));

  const first = await fetchStalkerVodPage(conn, kind, 1);
  const pages = Math.min(first.totalPages, MAX_VOD_PAGES);
  const rest = pages > 1
    ? await mapWithConcurrency(
        Array.from({ length: pages - 1 }, (_, i) => i + 2),
        VOD_PAGE_FETCH_CONCURRENCY,
        (page) => fetchStalkerVodPage(conn, kind, page)
      )
    : [];
  const rawItems = [first, ...rest].flatMap((r) => r.items ?? []);
  const items = rawItems
    .map((item) =>
      kind === "vod"
        ? stalkerItemToVodStream(item as StalkerVodItem)
        : stalkerItemToSeriesItem(item as StalkerVodItem)
    )
    .filter((v): v is VodStream | SeriesItem => v !== null);

  const value = { categories, items };
  listCache.set(key, { value, expiresAt: Date.now() + LIST_CACHE_TTL_MS });
  return value;
}

function stalkerAccountInfo(
  conn: StalkerConnection,
  status: string
): Record<string, unknown> {
  let host = conn.portalUrl;
  let protocol = "http";
  let port = "80";
  try {
    const u = new URL(conn.portalUrl);
    host = u.hostname;
    protocol = u.protocol.replace(":", "");
    port = u.port || (protocol === "https" ? "443" : "80");
  } catch {
    /* keep defaults */
  }
  return {
    user_info: {
      username: conn.mac,
      password: "",
      message: "Stalker portal",
      auth: 1,
      status,
      exp_date: null,
      is_trial: "0",
      active_cons: "0",
      created_at: "0",
      max_connections: "1",
      allowed_output_formats: ["m3u8", "ts"],
    },
    server_info: {
      url: host,
      port,
      https_port: protocol === "https" ? port : "443",
      server_protocol: protocol,
      rtmp_port: "1935",
      timezone: "UTC",
      timestamp_now: Math.floor(Date.now() / 1000),
      time_now: new Date().toISOString(),
    },
  };
}

function stalkerShortEpg(listings: Awaited<ReturnType<typeof fetchStalkerEpg>>) {
  const epg_listings = listings.map((p, i) => {
    const startMs = Date.parse(String(p.start ?? "").replace(" ", "T"));
    const stopMs = Date.parse(String(p.stop ?? "").replace(" ", "T"));
    const start =
      Number.isFinite(startMs) ? Math.floor(startMs / 1000) : null;
    const stop = Number.isFinite(stopMs) ? Math.floor(stopMs / 1000) : null;
    return {
      id: String(i + 1),
      title: String(p.name ?? p.title ?? ""),
      lang: "en",
      start,
      end: stop,
      start_timestamp: start,
      stop_timestamp: stop,
      description: String(p.descr ?? p.description ?? ""),
    };
  });
  return { epg_listings };
}

/**
 * Serve the subset of the Xtream `player_api.php` surface the Streamly app
 * consumes, backed by a Stalker portal session for the given MAC.
 * Returns null for unsupported actions so callers can fall through to a 501.
 */
export async function fetchStalkerBridgeJson(
  creds: XtreamCredentials,
  params: Record<string, string>
): Promise<Record<string, unknown> | unknown[] | null> {
  if (!isStalkerCreds(creds)) return null;
  const conn = connFromCreds(creds);
  if (!conn) {
    throw new Error("invalid stalker portal url or mac address");
  }
  const action = params.action ?? "";
  const categoryId = params.category_id ?? "";

  switch (action) {
    case "":
    case "get_account_info":
      return stalkerAccountInfo(conn, "Active");

    case "get_live_categories": {
      const channels = await loadChannels(conn);
      const genres = channelCategoryMap(channels);
      return [...genres.entries()]
        .filter(([id, name]) => id !== "" && name !== "")
        .map(([id, name]) => ({
          category_id: id,
          category_name: name,
          parent_id: 0,
        }));
    }

    case "get_live_streams": {
      const channels = await loadChannels(conn);
      const streams = channels
        .map(channelToLiveStream)
        .filter((v): v is LiveStream => v !== null);
      if (categoryId) {
        return streams.filter((s) => s.category_id === categoryId);
      }
      return streams;
    }

    case "get_vod_categories":
      return (await loadVodList(conn, "vod")).categories;

    case "get_vod_streams": {
      const { items } = await loadVodList(conn, "vod");
      const vod = items.filter((i): i is VodStream => "stream_id" in i);
      if (categoryId) {
        return vod.filter((s) => s.category_id === categoryId);
      }
      return vod;
    }

    case "get_series_categories":
      return (await loadVodList(conn, "series")).categories;

    case "get_series": {
      const { items } = await loadVodList(conn, "series");
      const series = items.filter((i): i is SeriesItem => "series_id" in i);
      if (categoryId) {
        return series.filter((s) => s.category_id === categoryId);
      }
      return series;
    }

    case "get_vod_info": {
      const itemId = params.item_id ?? params.vod_id ?? "";
      const item = await fetchStalkerVodItem(conn, itemId);
      if (!item) {
        throw new Error("stalker vod item not found");
      }
      const movie = stalkerItemToVodStream(item);
      const genreText = Array.isArray(item.genres)
        ? item.genres
            .map((g) => String(g?.title ?? ""))
            .filter(Boolean)
            .join(", ")
        : typeof item.genres === "string"
          ? item.genres
          : "";
      return {
        info: {
          movie_image: String(item.poster ?? item.screenshot ?? ""),
          name: String(item.name ?? item.o_name ?? item.title ?? ""),
          o_name: String(item.o_name ?? item.name ?? ""),
          plot: String(item.description ?? ""),
          cast: String(item.cast ?? ""),
          director: String(item.director ?? ""),
          genre: genreText,
          rating: item.rating === undefined ? undefined : String(item.rating),
          releasedate:
            item.year === undefined ? undefined : String(item.year),
          release_date:
            item.year === undefined ? undefined : String(item.year),
          duration: item.time === undefined ? undefined : String(item.time),
          container_extension: "mp4",
        },
        movie_data: movie
          ? {
              stream_id: movie.stream_id,
              name: movie.name,
              category_id: movie.category_id,
              container_extension: "mp4",
            }
          : { stream_id: Number(itemId) || 0, name: "" },
      };
    }

    case "get_series_info": {
      const seriesId = params.series_id ?? "";
      const item = await fetchStalkerSeriesItem(conn, seriesId);
      if (!item) {
        throw new Error("stalker series item not found");
      }
      const seriesObj = item.series;
      const episodes: SeriesEpisode[] = [];
      if (Array.isArray(seriesObj)) {
        seriesObj.forEach((cmd, i) => {
          episodes.push(stalkerEpisode(seriesId, 1, i + 1, cmd));
        });
      } else if (seriesObj && typeof seriesObj === "object") {
        const seasons = Object.entries(seriesObj as Record<string, string[]>);
        for (const [seasonKey, cmds] of seasons) {
          const season = Number(seasonKey.replace(/\D/g, "")) || 1;
          (Array.isArray(cmds) ? cmds : []).forEach((cmd, i) => {
            episodes.push(stalkerEpisode(seriesId, season, i + 1, cmd));
          });
        }
      }
      const genreText = Array.isArray(item.genres)
        ? item.genres
            .map((g) => String(g?.title ?? ""))
            .filter(Boolean)
            .join(", ")
        : typeof item.genres === "string"
          ? item.genres
          : "";
      return {
        seasons: [
          {
            air_date: "",
            episode_count: episodes.length,
            id: 1,
            name: "Season 1",
            season_number: 1,
            cover: String(item.poster ?? ""),
            cover_big: String(item.poster ?? ""),
          },
        ],
        info: {
          name: String(item.name ?? item.o_name ?? item.title ?? ""),
          cover: String(item.poster ?? item.screenshot ?? ""),
          plot: String(item.description ?? ""),
          cast: String(item.cast ?? ""),
          director: String(item.director ?? ""),
          genre: genreText,
          releaseDate: item.year === undefined ? undefined : String(item.year),
          release_date:
            item.year === undefined ? undefined : String(item.year),
          rating: item.rating === undefined ? undefined : String(item.rating),
          category_id: String(item.category_id ?? "0"),
        },
        episodes: { "1": episodes },
      };
    }

    case "get_short_epg":
    case "get_simple_data_table": {
      const channelId = params.stream_id ?? "";
      const period = action === "get_simple_data_table" ? 7 * 24 : 12;
      const listings = await fetchStalkerEpg(conn, channelId, period);
      return stalkerShortEpg(listings);
    }

    default:
      return null;
  }
}

function stalkerEpisode(
  seriesId: string,
  season: number,
  episodeNum: number,
  cmd: unknown
): SeriesEpisode {
  const cmdText = String(cmd ?? "");
  return {
    id: String(episodeNum),
    episode_num: episodeNum,
    title: `Episode ${episodeNum}`,
    container_extension: "mp4",
    season,
    custom_sid: `${seriesId}|${cmdText}`,
    direct_source: parseStalkerCmd(cmdText) ?? undefined,
  };
}

/**
 * Playback route helper: resolve any Stalker item to a direct stream URL.
 * `cmd` (series episodes) short-circuits the item lookup — the portal
 * `create_link` handshake is applied to it directly.
 */
export async function resolveStalkerStreamUrl(
  conn: StalkerConnection,
  kind: "itv" | "vod" | "series",
  id: string,
  episodeIndex?: number,
  cmd?: string
): Promise<string | null> {
  if (cmd) {
    const direct = parseStalkerCmd(cmd);
    if (direct) return direct;
    return createStalkerLink(conn, kind, cmd);
  }
  if (kind === "itv") {
    const channels = await loadChannels(conn);
    const channel = channels.find((c) => String(c.id ?? "") === id);
    const cmd = String(channel?.cmd ?? "");
    if (!cmd) return null;
    const direct = parseStalkerCmd(cmd);
    if (direct) {
      const viaLink = await createStalkerLink(conn, "itv", cmd).catch(
        () => null
      );
      return viaLink ?? direct;
    }
    return createStalkerLink(conn, "itv", cmd);
  }

  if (kind === "vod") {
    const item = await fetchStalkerVodItem(conn, id);
    const cmd = String(item?.cmd ?? "");
    if (!cmd) return null;
    const direct = parseStalkerCmd(cmd);
    if (direct) return direct;
    return createStalkerLink(conn, "vod", cmd);
  }

  const item = await fetchStalkerSeriesItem(conn, id);
  const seriesObj = item?.series;
  let cmds: string[] = [];
  if (Array.isArray(seriesObj)) {
    cmds = seriesObj.map(String);
  } else if (seriesObj && typeof seriesObj === "object") {
    for (const seasonCmds of Object.values(
      seriesObj as Record<string, string[]>
    )) {
      if (Array.isArray(seasonCmds)) cmds.push(...seasonCmds.map(String));
    }
  }
  const idx = Number(episodeIndex);
  const episodeCmd =
    Number.isFinite(idx) && idx >= 0 ? cmds[idx] : undefined;
  if (!episodeCmd) return null;
  const direct = parseStalkerCmd(episodeCmd);
  if (direct) return direct;
  return createStalkerLink(conn, "series", episodeCmd);
}
