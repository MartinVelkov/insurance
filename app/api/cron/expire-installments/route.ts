import { timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";

import {
  InstallmentExpiryError,
  expirePendingInstallments,
} from "@/lib/installment-expiry";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isAuthorized(request: NextRequest) {
  const secret = process.env.INSTALLMENT_EXPIRY_CRON_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  if (!secret || !authorization.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authorization.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export async function POST(request: NextRequest) {
  if (!process.env.INSTALLMENT_EXPIRY_CRON_SECRET) {
    return Response.json({ error: "Ежедневната задача не е конфигурирана." }, { status: 503 });
  }
  if (!isAuthorized(request)) {
    return Response.json({ error: "Неоторизирана заявка." }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const result = await expirePendingInstallments({ dryRun: body?.dryRun === true });
    return Response.json(result);
  } catch (error) {
    if (error instanceof InstallmentExpiryError && error.code === "ALREADY_RUNNING") {
      return Response.json({ error: error.message }, { status: 409 });
    }
    console.error("Daily installment expiry job failed:", error);
    return Response.json(
      { error: error instanceof Error ? error.message : "Грешка при обработка на вноските." },
      { status: 500 },
    );
  }
}
