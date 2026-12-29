import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { ADMIN_COOKIE, verifyAdminSession } from "@/lib/auth";
import { qboSetupEnabled } from "@/lib/feature-flags";
import { finishQboConnect, startQboConnect } from "@/lib/agent/service";
import { qboEnvironment } from "@/lib/qbo/config";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!qboSetupEnabled()) {
    return new Response("Not found.", { status: 404 });
  }
  const jar = await cookies();
  if (!(await verifyAdminSession(jar.get(ADMIN_COOKIE)?.value))) {
    return NextResponse.redirect(new URL("/admin/login", request.url));
  }
  const url = new URL(request.url);
  if (url.searchParams.get("mock") === "1" && qboEnvironment() === "mock") {
    const authorize = await startQboConnect();
    const state = new URL(authorize).searchParams.get("state") ?? "";
    await finishQboConnect({ code: "mock-code", state, realmId: "mock-realm" });
    return NextResponse.redirect(new URL("/admin/quickbooks", request.url));
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const realmId = url.searchParams.get("realmId");
  if (!code || !state || !realmId) {
    return NextResponse.redirect(new URL("/admin/quickbooks?error=missing", request.url));
  }
  try {
    await finishQboConnect({ code, state, realmId });
  } catch {
    return NextResponse.redirect(new URL("/admin/quickbooks?error=connect", request.url));
  }
  return NextResponse.redirect(new URL("/admin/quickbooks", request.url));
}
