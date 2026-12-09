import { NextRequest } from "next/server";

import { authErrorResponse, requireEmployee } from "@/lib/auth-server";
import {
  InstallmentExpiryError,
  expirePendingInstallments,
} from "@/lib/installment-expiry";

export async function POST(request: NextRequest) {
  try {
    const employee = await requireEmployee(request);
    const body = await request.json().catch(() => ({}));
    const result = await expirePendingInstallments({
      dryRun: body?.dryRun === true,
      scope: employee,
    });
    return Response.json(result);
  } catch (error) {
    const auth = authErrorResponse(error);
    if (auth) return auth;
    if (error instanceof InstallmentExpiryError && error.code === "ALREADY_RUNNING") {
      return Response.json({ error: error.message }, { status: 409 });
    }
    console.error("Manual installment expiry action failed:", error);
    return Response.json(
      { error: error instanceof Error ? error.message : "Грешка при обработка на вноските." },
      { status: 500 },
    );
  }
}
