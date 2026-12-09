import { NextRequest } from "next/server";

import { authErrorResponse, requireEmployee } from "@/lib/auth-server";
import {
  InstallmentExpiryError,
  retryClosedInstallmentCalendarSync,
} from "@/lib/installment-expiry";

export async function POST(request: NextRequest) {
  try {
    const employee = await requireEmployee(request);
    const result = await retryClosedInstallmentCalendarSync({ scope: employee });
    return Response.json(result);
  } catch (error) {
    const auth = authErrorResponse(error);
    if (auth) return auth;
    if (error instanceof InstallmentExpiryError && error.code === "ALREADY_RUNNING") {
      return Response.json({ error: error.message }, { status: 409 });
    }
    console.error("Closed installment Calendar retry failed:", error);
    return Response.json(
      { error: error instanceof Error ? error.message : "Грешка при повторна синхронизация с Google Calendar." },
      { status: 500 },
    );
  }
}
