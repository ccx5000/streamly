import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/stalker/stalker-client", () => ({
  fetchStalkerChannels: vi.fn(),
  fetchStalkerVodCategories: vi.fn(),
  fetchStalkerVodPage: vi.fn(),
  fetchStalkerVodItem: vi.fn(),
  fetchStalkerSeriesItem: vi.fn(),
  fetchStalkerEpg: vi.fn(),
  createStalkerLink: vi.fn(),
  parseStalkerCmd: (cmd: string) => {
    const m = /https?:\/\/\S+/i.exec(cmd);
    return m ? m[0] : null;
  },
}));

import {
  clearStalkerBridgeCaches,
  fetchStalkerBridgeJson,
  resolveStalkerStreamUrl,
  stalkerBridgeCacheKey,
} from "@/lib/stalker/stalker-bridge";
import type { XtreamCredentials } from "@/lib/xtream-types";

import {
  createStalkerLink,
  fetchStalkerChannels,
  fetchStalkerEpg,
  fetchStalkerSeriesItem,
  fetchStalkerVodPage,
} from "@/lib/stalker/stalker-client";

const creds: XtreamCredentials = {
  server: "http://portal.tld",
  username: "00:1A:79:AB:CD:EF",
  password: "",
  type: "stalker",
  mac: "00:1A:79:AB:CD:EF",
};

const conn = { portalUrl: "http://portal.tld", mac: "00:1A:79:AB:CD:EF" };

const mockedChannels = vi.mocked(fetchStalkerChannels);
const mockedVodPage = vi.mocked(fetchStalkerVodPage);
const mockedVodCategories = vi.mocked(
  (await import("@/lib/stalker/stalker-client")).fetchStalkerVodCategories
);

beforeEach(() => {
  vi.clearAllMocks();
  clearStalkerBridgeCaches();
});

describe("fetchStalkerBridgeJson", () => {
  it("returns null for non-stalker creds", async () => {
    expect(
      await fetchStalkerBridgeJson(
        { server: "http://p", username: "u", password: "p" },
        {}
      )
    ).toBeNull();
  });

  it("rejects invalid connections", async () => {
    await expect(
      fetchStalkerBridgeJson({ ...creds, mac: "nope" }, { action: "" })
    ).rejects.toThrow(/invalid stalker/i);
  });

  it("auth probes return an authenticated account payload", async () => {
    const json = (await fetchStalkerBridgeJson(creds, {})) as {
      user_info: { auth: number; username: string };
    };
    expect(json.user_info.auth).toBe(1);
    expect(json.user_info.username).toBe("00:1A:79:AB:CD:EF");
  });

  it("maps channels into Xtream live categories and streams", async () => {
    mockedChannels.mockResolvedValue([
      {
        id: 1,
        name: "Das Erste",
        tv_genre_id: 5,
        genre_name: "General",
        logo: "http://logo/1.png",
        cmd: "ffmpeg http://stream/1",
        censored: 0,
      },
      {
        id: 2,
        name: "Sport 1",
        tv_genre_id: 6,
        genre_name: "Sports",
        cmd: "http://stream/2",
      },
    ]);

    const cats = (await fetchStalkerBridgeJson(creds, {
      action: "get_live_categories",
    })) as { category_id: string; category_name: string }[];
    expect(cats.map((c) => c.category_name)).toEqual(["General", "Sports"]);

    const streams = (await fetchStalkerBridgeJson(creds, {
      action: "get_live_streams",
    })) as {
      stream_id: number;
      name: string;
      direct_source: string;
      category_id: string;
      stream_type: string;
    }[];
    expect(streams).toHaveLength(2);
    expect(streams[0]).toMatchObject({
      stream_id: 1,
      name: "Das Erste",
      stream_type: "live",
      category_id: "5",
      direct_source: "http://stream/1",
    });

    const filtered = (await fetchStalkerBridgeJson(creds, {
      action: "get_live_streams",
      category_id: "6",
    })) as { stream_id: number }[];
    expect(filtered.map((s) => s.stream_id)).toEqual([2]);
  });

  it("skips channels without a usable id", async () => {
    mockedChannels.mockResolvedValue([{ name: "broken" }]);
    const streams = (await fetchStalkerBridgeJson(creds, {
      action: "get_live_streams",
    })) as unknown[];
    expect(streams).toEqual([]);
  });

  it("maps vod pages into Xtream vod streams", async () => {
    mockedVodCategories.mockResolvedValue([
      { id: "1", title: "Movies" },
    ]);
    mockedVodPage
      .mockResolvedValueOnce({
        items: [
          {
            id: 10,
            name: "Big Film",
            year: 2020,
            poster: "http://poster/10.jpg",
            cmd: "ffmpeg http://stream/vod10",
            category_id: 1,
            rating: 7.5,
          },
        ],
        totalPages: 1,
      })
      .mockResolvedValue({ items: [], totalPages: 1 });

    const cats = (await fetchStalkerBridgeJson(creds, {
      action: "get_vod_categories",
    })) as { category_id: string }[];
    expect(cats[0].category_id).toBe("1");

    const streams = (await fetchStalkerBridgeJson(creds, {
      action: "get_vod_streams",
    })) as {
      stream_id: number;
      name: string;
      container_extension: string;
      direct_source: string;
    }[];
    expect(streams[0]).toMatchObject({
      stream_id: 10,
      name: "Big Film",
      container_extension: "mp4",
      direct_source: "http://stream/vod10",
    });
  });

  it("maps a series item into seasons + episodes with a playback cmd", async () => {
    vi.mocked(fetchStalkerSeriesItem).mockResolvedValue({
      id: 33,
      name: "Serie X",
      poster: "http://poster/33.jpg",
      series: ["ffmpeg http://stream/ep1", "ffmpeg http://stream/ep2"],
    } as Awaited<ReturnType<typeof fetchStalkerSeriesItem>>);

    const json = (await fetchStalkerBridgeJson(creds, {
      action: "get_series_info",
      series_id: "33",
    })) as {
      seasons: unknown[];
      info: { name: string };
      episodes: Record<string, { id: string; custom_sid: string }[]>;
    };
    expect(json.info.name).toBe("Serie X");
    expect(json.episodes["1"]).toHaveLength(2);
    expect(json.episodes["1"][0].custom_sid).toBe("33|ffmpeg http://stream/ep1");
  });

  it("maps stalker EPG rows into short-EPG listings", async () => {
    vi.mocked(fetchStalkerEpg).mockResolvedValue([
      {
        start: "2026-02-03 20:00:00",
        stop: "2026-02-03 21:00:00",
        name: "Tagesschau",
        descr: "Nachrichten",
      },
    ]);
    const json = (await fetchStalkerBridgeJson(creds, {
      action: "get_short_epg",
      stream_id: "1",
    })) as {
      epg_listings: { title: string; start_timestamp: number | null }[];
    };
    expect(json.epg_listings[0].title).toBe("Tagesschau");
    expect(json.epg_listings[0].start_timestamp).toBeTypeOf("number");
  });

  it("returns null for unsupported actions", async () => {
    expect(
      await fetchStalkerBridgeJson(creds, { action: "get_subtitles" })
    ).toBeNull();
  });
});

describe("resolveStalkerStreamUrl", () => {
  it("uses create_link for channel cmds", async () => {
    mockedChannels.mockResolvedValue([
      { id: 7, name: "Chan", cmd: "ffmpeg http://stream/7" },
    ]);
    vi.mocked(createStalkerLink).mockResolvedValue(
      "http://session-link.tld/7"
    );
    expect(await resolveStalkerStreamUrl(conn, "itv", "7")).toBe(
      "http://session-link.tld/7"
    );
  });

  it("falls back to the direct cmd when create_link fails", async () => {
    mockedChannels.mockResolvedValue([
      { id: 7, name: "Chan", cmd: "ffmpeg http://stream/7" },
    ]);
    vi.mocked(createStalkerLink).mockRejectedValue(new Error("portal busy"));
    expect(await resolveStalkerStreamUrl(conn, "itv", "7")).toBe(
      "http://stream/7"
    );
  });

  it("resolves an explicit episode cmd", async () => {
    expect(
      await resolveStalkerStreamUrl(
        conn,
        "series",
        "33",
        undefined,
        "ffmpeg http://stream/ep2"
      )
    ).toBe("http://stream/ep2");
  });

  it("returns null when the channel is unknown", async () => {
    mockedChannels.mockResolvedValue([]);
    expect(await resolveStalkerStreamUrl(conn, "itv", "999")).toBeNull();
  });
});

describe("stalkerBridgeCacheKey", () => {
  it("is stable per portal + mac", () => {
    expect(stalkerBridgeCacheKey(conn)).toBe(
      stalkerBridgeCacheKey({
        portalUrl: "http://PORTAL.tld",
        mac: conn.mac,
      })
    );
  });
});
