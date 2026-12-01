import { NextRequest, NextResponse } from "next/server";

import { resolveStalkerStreamUrl } from "@/lib/stalker/stalker-bridge";
import {
  normalizeMacAddress,
  normalizeStalkerPortal,
} from "@/lib/stalker/stalker-types";
import { recordIptvApiError } from "@/lib/iptv-api-error-metrics";
import { inferStreamProxyType } from "@/lib/xtream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = new Set(["itv", "vod", "series"]);

/**
 * Resolve a Stalker portal playback `cmd` (MAC-authenticated, token-bound)
 * into a direct URL and hand it to the stream proxy via redirect.
 */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const portal = normalizeStalkerPortal(url.searchParams.get("portal") ?? "");
  const mac = normalizeMacAddress(url.searchParams.get("mac") ?? "");
  const kind = url.searchParams.get("kind") ?? "";
  const id = url.searchParams.get("id") ?? "";
  const cmd = url.searchParams.get("cmd") ?? undefined;
  const epRaw = url.searchParams.get("ep");
  const ep = epRaw === null ? undefined : Number(epRaw);

  if (!portal || !mac || !KINDS.has(kind)) {
    return NextResponse.json(
      { error: "Missing or invalid stalker portal parameters." },
      { status: 400 }
    );
  }

  try {
    const resolved = await resolveStalkerStreamUrl(
      { portalUrl: portal, mac },
      kind as "itv" | "vod" | "series",
      id,
      Number.isFinite(ep) ? ep : undefined,
      cmd || undefined
    );
    if (!resolved) {
      recordIptvApiError("stalker_link_unresolved");
      return NextResponse.json(
        { error: "Portal did not return a playable stream link." },
        { status: 502 }
      );
    }
    const params = new URLSearchParams({
      u: resolved,
      type: kind === "itv" ? "hls" : inferStreamProxyType(resolved),
    });
    return NextResponse.redirect(
      new URL(`/api/stream?${params.toString()}`, req.url),
      { status: 302, headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    recordIptvApiError("stalker_link_error");
    return NextResponse.json(
      {
        error:
          e instanceof Error
            ? `Stalker portal link failed: ${e.message}`
            : "Stalker portal link failed.",
      },
      { status: 502 }
    );
  }
}
