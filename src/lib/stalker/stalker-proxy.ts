import "server-only";

import { NextResponse } from "next/server";

import {
  fetchStalkerBridgeJson,
} from "./stalker-bridge";
import type { XtreamCredentials } from "@/lib/xtream-types";
import {
  isXtreamCatalogCacheAction,
  xtreamCatalogCacheControlHeader,
} from "@/lib/xtream-catalog-cache";

/**
 * Serve an `/api/xtream`-style request from the Stalker bridge. Returns null
 * when the creds are not stalker-type so callers keep their Xtream path.
 */
export async function tryHandleStalkerProxyRequest(
  creds: XtreamCredentials,
  params: Record<string, string>
): Promise<NextResponse | null> {
  if (creds.type !== "stalker") return null;
  const action = params.action ?? "";
  try {
    const json = await fetchStalkerBridgeJson(creds, params);
    if (json === null) {
      return NextResponse.json(
        {
          error: `Stalker portals do not support the "${action}" request.`,
        },
        { status: 501 }
      );
    }
    const headers = new Headers();
    if (isXtreamCatalogCacheAction(action)) {
      headers.set("Cache-Control", xtreamCatalogCacheControlHeader());
    }
    headers.set("X-Xtream-Cache", "stalker-bridge");
    return NextResponse.json(json, { headers });
  } catch (e) {
    return NextResponse.json(
      {
        error:
          e instanceof Error
            ? `Stalker portal request failed: ${e.message}`
            : "Stalker portal request failed.",
      },
      { status: 502 }
    );
  }
}
