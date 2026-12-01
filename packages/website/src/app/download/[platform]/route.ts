import { NextResponse } from "next/server";

import { INSTALL_GUIDE_PATTERN } from "@stella/contracts/install-source";
import { LATER_ASSETS, RELEASE_ASSETS } from "@/lib/downloads";

const ASSETS: Record<string, string> = {
  ...RELEASE_ASSETS,
  mac: RELEASE_ASSETS["mac-arm64"],
  macos: RELEASE_ASSETS["mac-arm64"],
  win: RELEASE_ASSETS.windows,
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ platform: string }> },
): Promise<Response> {
  const { platform } = await params;
  const target = ASSETS[platform.toLowerCase()];

  if (!target) {
    return NextResponse.redirect(new URL("/download", request.url), 302);
  }
  if (LATER_ASSETS.has(target)) {
    const published = await fetch(target, { method: "HEAD" }).then((response) => response.ok, () => false);
    if (!published) return NextResponse.redirect(new URL("/download#linux", request.url), 302);
  }

  // The guide the visitor was reading rides on the launcher's URL; the browser
  // records that URL on the downloaded file, and the app reads it at first run.
  const from = new URL(request.url).searchParams.get("from")?.trim().toLowerCase();
  if (from && INSTALL_GUIDE_PATTERN.test(from)) {
    const url = new URL(target);
    url.searchParams.set("from", from);
    return NextResponse.redirect(url, 302);
  }
  return NextResponse.redirect(target, 302);
}
