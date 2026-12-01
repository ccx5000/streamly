import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { recordIptvApiError } from "@/lib/iptv-api-error-metrics";
import type { XtreamCredentials } from "@/lib/xtream-types";
import {
  normalizeMacAddress,
  normalizeStalkerPortal,
} from "@/lib/stalker/stalker-types";
import { normalizeServer } from "@/lib/utils";

/** Read Xtream/Stalker creds from inbound proxy headers (`x-iptv-*`). */
export function readIptvCredsFromRequest(
  req: NextRequest
): XtreamCredentials | null {
  const serverRaw = req.headers.get("x-iptv-server");
  if (!serverRaw?.trim()) return null;
  const type = req.headers.get("x-iptv-type")?.trim();
  if (type === "stalker") {
    const portal = normalizeStalkerPortal(serverRaw);
    const mac = normalizeMacAddress(
      req.headers.get("x-iptv-mac") ??
        req.headers.get("x-iptv-username") ??
        ""
    );
    if (!portal || !mac) return null;
    return {
      server: portal,
      username: mac,
      password: "",
      type: "stalker",
      mac,
    };
  }
  const username = req.headers.get("x-iptv-username");
  const password = req.headers.get("x-iptv-password");
  if (!username?.trim() || password === null) return null;
  return {
    server: normalizeServer(serverRaw),
    username: username.trim(),
    password,
  };
}

/** Like {@link readIptvCredsFromRequest} but records metrics and returns a 400 response when missing. */
export function requireIptvCredsFromRequest(
  req: NextRequest
): XtreamCredentials | NextResponse {
  const creds = readIptvCredsFromRequest(req);
  if (!creds) {
    recordIptvApiError("missing_credentials");
    return NextResponse.json({ error: "Missing credentials" }, { status: 400 });
  }
  return creds;
}
