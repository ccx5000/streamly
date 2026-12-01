import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  normalizeMacAddress,
  normalizeStalkerPortal,
} from "@/lib/stalker/stalker-types";
import { parseStalkerCmd } from "@/lib/stalker/stalker-client";

describe("normalizeMacAddress", () => {
  it("normalizes colon separated MACs", () => {
    expect(normalizeMacAddress("00:1a:79:ab:cd:ef")).toBe("00:1A:79:AB:CD:EF");
  });

  it("accepts dash and bare forms", () => {
    expect(normalizeMacAddress("00-1a-79-ab-cd-ef")).toBe("00:1A:79:AB:CD:EF");
    expect(normalizeMacAddress("001a79abcdef")).toBe("00:1A:79:AB:CD:EF");
  });

  it("rejects invalid input", () => {
    expect(normalizeMacAddress("")).toBeNull();
    expect(normalizeMacAddress("hello")).toBeNull();
    expect(normalizeMacAddress("00:1A:79:AB:CD")).toBeNull();
    expect(normalizeMacAddress("zz:1a:79:ab:cd:ef")).toBeNull();
  });
});

describe("normalizeStalkerPortal", () => {
  it("keeps scheme + host and portal path", () => {
    expect(normalizeStalkerPortal("http://portal.tld/c/portal.php")).toBe(
      "http://portal.tld/c"
    );
  });

  it("preserves sub-path installs", () => {
    expect(normalizeStalkerPortal("http://host.tld/stalker_portal/c/")).toBe(
      "http://host.tld/stalker_portal/c"
    );
  });

  it("defaults to http", () => {
    expect(normalizeStalkerPortal("portal.tld:8080/c/")).toBe(
      "http://portal.tld:8080/c"
    );
  });

  it("rejects non-http schemes and junk", () => {
    expect(normalizeStalkerPortal("ftp://portal.tld")).toBeNull();
    expect(normalizeStalkerPortal("")).toBeNull();
    expect(normalizeStalkerPortal("not a url")).toBeNull();
  });
});

describe("parseStalkerCmd", () => {
  it("strips the ffmpeg loader prefix", () => {
    expect(parseStalkerCmd("ffmpeg http://stream.tld/live/ch1")).toBe(
      "http://stream.tld/live/ch1"
    );
  });

  it("passes plain URLs through", () => {
    expect(parseStalkerCmd("https://stream.tld/vod/movie.mp4")).toBe(
      "https://stream.tld/vod/movie.mp4"
    );
  });

  it("extracts embedded URLs", () => {
    expect(parseStalkerCmd("auto http://stream.tld/a.m3u8?x=1")).toBe(
      "http://stream.tld/a.m3u8?x=1"
    );
  });

  it("rejects dvb sources and empty cmds", () => {
    expect(parseStalkerCmd("dvb://adapter0/frontend0")).toBeNull();
    expect(parseStalkerCmd("")).toBeNull();
  });
});
