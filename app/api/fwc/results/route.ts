import { fwcClosedResponse, fwcLookupAuthorized } from "@/lib/fwc/auth";
import { applyFwcResult } from "@/lib/fwc/service";
import { FwcValidationError, parseFwcPostedResult, readFwcResultBody } from "@/lib/fwc/validate";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!(await fwcLookupAuthorized(request))) {
    return fwcClosedResponse();
  }
  try {
    const posted = parseFwcPostedResult(await readFwcResultBody(request));
    const outcome = await applyFwcResult(posted);
    return Response.json(outcome, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof FwcValidationError) {
      return Response.json(
        { accepted: false, error: error.message },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    throw error;
  }
}
