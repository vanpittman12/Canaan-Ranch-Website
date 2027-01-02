import { fwcClosedResponse, fwcLookupAuthorized } from "@/lib/fwc/auth";
import { listPermitsForLookup } from "@/lib/fwc/service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!(await fwcLookupAuthorized(request))) {
    return fwcClosedResponse();
  }
  const refresh = new URL(request.url).searchParams.get("refresh");
  const body = await listPermitsForLookup({
    refresh: refresh === "1" || refresh === "true",
  });
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
