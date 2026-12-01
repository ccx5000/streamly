/**
 * Stalker Portal (Ministra / MAG middleware) types.
 *
 * A Stalker portal authenticates a device by MAC address instead of an
 * Xtream username/password pair. Streamly stores Stalker connections in the
 * same `XtreamCredentials` shape: `username` carries the normalized MAC,
 * `password` stays empty, and `type: "stalker"` selects the portal bridge.
 */

export const IPTV_PROVIDER_TYPE_XTREAM = "xtream" as const;
export const IPTV_PROVIDER_TYPE_STALKER = "stalker" as const;

export type IptvProviderType =
  | typeof IPTV_PROVIDER_TYPE_XTREAM
  | typeof IPTV_PROVIDER_TYPE_STALKER;

/** Raw Stalker handshake / profile payload (`js` envelope). */
export type StalkerTokenResponse = {
  js?: {
    token?: string;
    valid?: number | string;
    expires_at?: string;
  };
};

export type StalkerProfile = {
  js?: Record<string, unknown>;
};

export type StalkerChannel = {
  id?: number | string;
  name?: string;
  number?: number | string;
  tv_genre_id?: number | string;
  genre_name?: string;
  logo?: string;
  cmd?: string;
  base?: string;
  tv_archive?: number | string;
  tv_archive_duration?: number | string;
  censored?: number | string;
  hd?: number | string;
};

export type StalkerVodCategory = {
  id?: number | string;
  title?: string;
  alias?: string;
  censored?: number | string;
};

export type StalkerVodItem = {
  id?: number | string;
  name?: string;
  title?: string;
  o_name?: string;
  year?: string | number;
  time?: string;
  rating?: string | number;
  poster?: string;
  screenshot?: string;
  cmd?: string;
  category_id?: number | string;
  description?: string;
  director?: string;
  cast?: string;
  genres?: { title?: string }[] | string;
};

export type StalkerVodListResponse = {
  js?: {
    total_pages?: number | string;
    total_items?: number | string;
    data?: StalkerVodItem[];
  };
};

export type StalkerCategoryListResponse = {
  js?: StalkerVodCategory[];
};

export type StalkerVodItemResponse = {
  js?: StalkerVodItem & {
    series?: string[] | Record<string, string[]>;
    genres?: { title?: string }[] | string;
    director?: string;
    cast?: string;
    description?: string;
    duration_seconds?: number | string;
  };
};

export type StalkerLinkResponse = {
  js?: {
    cmd?: string;
    id?: number | string;
    status?: string;
    stream_type?: string;
  };
};

export type StalkerSeriesItem = {
  id?: number | string;
  name?: string;
  title?: string;
  o_name?: string;
  year?: string | number;
  poster?: string;
  screenshot?: string;
  cmd?: string;
  category_id?: number | string;
  description?: string;
  rating?: string | number;
};

export type StalkerEpgProgram = {
  start?: string;
  stop?: string;
  name?: string;
  title?: string;
  descr?: string;
  description?: string;
};

/** Normalized Stalker connection derived from user input or stored creds. */
export type StalkerConnection = {
  portalUrl: string;
  mac: string;
};

const MAC_SEP = ":";

function hexPair(raw: string): string | null {
  return /^[0-9a-fA-F]{2}$/.test(raw) ? raw.toUpperCase() : null;
}

/**
 * Accept common MAC spellings (`aa:bb:cc:dd:ee:ff`, `aa-bb-…`, `aabbccddeeff`)
 * and normalize to uppercase colon-separated form.
 */
export function normalizeMacAddress(input: string): string | null {
  const cleaned = input.trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return null;
  const parts = cleaned.split(/[:-]|\s+/).filter(Boolean);
  if (parts.length === 6) {
    const pairs = parts.map(hexPair);
    if (pairs.every((p): p is string => p !== null)) {
      return pairs.join(MAC_SEP);
    }
    return null;
  }
  const squeezed = cleaned.replace(/[^0-9a-fA-F]/g, "");
  if (squeezed.length === 12) {
    const pairs: string[] = [];
    for (let i = 0; i < 12; i += 2) {
      const pair = hexPair(squeezed.slice(i, i + 2));
      if (!pair) return null;
      pairs.push(pair);
    }
    return pairs.join(MAC_SEP);
  }
  return null;
}

/**
 * Normalize a portal base URL: scheme fallback, keep any sub-path (some
 * hosts serve `/stalker_portal/c/`), strip a trailing `portal.php` and
 * trailing slashes.
 */
export function normalizeStalkerPortal(input: string): string | null {
  let raw = input.trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return null;
  }
  if (!/^https?:\/\//i.test(raw)) raw = `http://${raw}`;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    let path = u.pathname.replace(/\/+$/, "");
    path = path.replace(/\/portal\.php$/i, "");
    return `${u.protocol}//${u.host}${path}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function normalizeStalkerConnection(
  portal: string,
  mac: string
): StalkerConnection | null {
  const portalUrl = normalizeStalkerPortal(portal);
  const macNorm = normalizeMacAddress(mac);
  if (!portalUrl || !macNorm) return null;
  return { portalUrl, mac: macNorm };
}

export function isStalkerCreds(
  creds: { type?: string } | null | undefined
): boolean {
  return creds?.type === IPTV_PROVIDER_TYPE_STALKER;
}
