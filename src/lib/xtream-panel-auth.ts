import "server-only";

import { tryHandleReviewPanelRequest } from "@/lib/review-panel/handler";
import type { AuthResponse, XtreamCredentials } from "@/lib/xtream-types";
import { tryParseHttpUrl } from "@/lib/utils";
import { fetchXtreamPanelWithRetry } from "@/lib/xtream-upstream-fetch";
import {
  normalizeMacAddress,
  normalizeStalkerPortal,
} from "@/lib/stalker/stalker-types";
import { verifyStalkerConnection } from "@/lib/stalker/stalker-client";

const XTREAM_UA =
  "Mozilla/5.0 (Linux; Android 9; SM-G960F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 IPTVSmartersPlayer/3.1.5";

/**
 * Authenticate directly against the user&apos;s IPTV provider (server-side).
 * Dispatches to the Stalker MAC handshake for portal connections.
 */
export async function authenticateIptvProvider(
  creds: XtreamCredentials,
  signal?: AbortSignal
): Promise<AuthResponse> {
  if (creds.type === "stalker") {
    const portal = normalizeStalkerPortal(creds.server);
    const mac = normalizeMacAddress(creds.mac || creds.username);
    const host = portal ? new URL(portal).hostname : creds.server;
    const port = portal ? new URL(portal).port || "80" : "80";
    const protocol = portal?.startsWith("https") ? "https" : "http";
    const accepted =
      portal !== null &&
      mac !== null &&
      (await verifyStalkerConnection({ portalUrl: portal, mac }));
    return {
      user_info: {
        username: mac ?? creds.username,
        password: "",
        auth: accepted ? 1 : 0,
        status: accepted ? "Active" : "Rejected",
        message: accepted
          ? "Stalker portal"
          : "Portal did not accept this MAC address",
      },
      server_info: { url: host, port, server_protocol: protocol },
    } as unknown as AuthResponse;
  }
  return authenticateXtreamPanel(creds, signal);
}

/**
 * Authenticate directly against the user&apos;s Xtream panel (server-side).
 * Used by API routes so we don't require Turnstile on internal hops through `/api/xtream`.
 */
export async function authenticateXtreamPanel(
  creds: XtreamCredentials,
  signal?: AbortSignal
): Promise<AuthResponse> {
  const review = tryHandleReviewPanelRequest(creds, {});
  if (review) {
    return review as AuthResponse;
  }

  const serverUrl = tryParseHttpUrl(creds.server);
  if (!serverUrl) {
    throw new Error("invalid xtream server url");
  }
  const upstream = new URL("player_api.php", serverUrl);
  upstream.searchParams.set("username", creds.username);
  upstream.searchParams.set("password", creds.password);

  const res = await fetchXtreamPanelWithRetry(
    upstream.toString(),
    {
      method: "GET",
      headers: {
        "User-Agent": XTREAM_UA,
        Accept: "application/json,text/plain,*/*",
      },
      cache: "no-store",
      signal: signal ?? AbortSignal.timeout(18_000),
    }
  );

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Xtream panel HTTP ${res.status}`);
  }

  let json: AuthResponse;
  try {
    json = JSON.parse(text) as AuthResponse;
  } catch {
    throw new Error("Xtream panel returned non-JSON");
  }
  return json;
}
