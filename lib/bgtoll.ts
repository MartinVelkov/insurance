import { FieldValue } from "firebase-admin/firestore";
import { z } from "zod";

import { authErrorResponse, requireAccessibleDocument, type EmployeeIdentity } from "@/lib/auth-server";
import { db } from "@/lib/firebase/admin";
import { normalizeRegistrationNumber } from "@/lib/normalizers";

const vignetteSchema = z.object({
  validityDateFrom: z.string().min(1),
  validityDateTo: z.string().min(1),
  price: z.union([
    z.number().finite().nonnegative(),
    z.string().regex(/^\d+(?:\.\d+)?$/),
  ]),
  currency: z.string().min(1).max(8),
  vignetteNumber: z.string().min(1).max(100),
  status: z.string().min(1).max(100),
  statusBoolean: z.boolean(),
});

export class VignetteCheckError extends Error {
  constructor(
    message: string,
    readonly code: "IN_PROGRESS" | "UPSTREAM" | "INVALID_RESPONSE" | "NOT_FOUND",
  ) {
    super(message);
    this.name = "VignetteCheckError";
  }
}

function isValidDateTime(value: string) {
  return /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value) && !Number.isNaN(Date.parse(value));
}

export async function checkAndSaveVignette(
  vehicleId: string,
  employee: EmployeeIdentity,
) {
  const vehicleRef = db.collection("vehicles").doc(vehicleId);
  const vehicleSnap = await requireAccessibleDocument("vehicles", vehicleId, employee);
  const vehicle = vehicleSnap.data()!;
  const registrationNumber = normalizeRegistrationNumber(String(vehicle.registrationNumber ?? ""));
  if (!registrationNumber) throw new VignetteCheckError("Липсва регистрационен номер.", "INVALID_RESPONSE");

  const lockToken = `${Date.now()}-${crypto.randomUUID()}`;
  const acquired = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(vehicleRef);
    if (!snapshot.exists) throw new VignetteCheckError("Автомобилът не е намерен.", "NOT_FOUND");
    const currentLock = snapshot.get("vignetteCheckLock");
    const lockTime = typeof currentLock === "string" ? Number(currentLock.split("-")[0]) : 0;
    if (Number.isFinite(lockTime) && lockTime > Date.now() - 30_000) return false;
    transaction.update(vehicleRef, { vignetteCheckLock: lockToken });
    return true;
  });
  if (!acquired) {
    throw new VignetteCheckError("Проверката на винетката вече се изпълнява.", "IN_PROGRESS");
  }

  try {
    let response: Response;
    try {
      response = await fetch(
        `https://check.bgtoll.bg/check/vignette/plate/BG/${encodeURIComponent(registrationNumber)}`,
        { signal: AbortSignal.timeout(7_000), headers: { Accept: "application/json" } },
      );
    } catch {
      throw new VignetteCheckError("BGTOLL временно не е достъпен.", "UPSTREAM");
    }

    if (!response.ok) {
      throw new VignetteCheckError(`BGTOLL върна HTTP ${response.status}.`, "UPSTREAM");
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new VignetteCheckError("BGTOLL върна невалиден JSON отговор.", "INVALID_RESPONSE");
    }

    if (!payload || typeof payload !== "object" || !("vignette" in payload)) {
      throw new VignetteCheckError("Отговорът на BGTOLL е с неочакван формат.", "INVALID_RESPONSE");
    }

    const rawVignette = (payload as { vignette: unknown }).vignette;
    const checkedAt = new Date().toISOString();
    const auditRef = db.collection("auditLogs").doc();
    let result: { status: "active" | "no_active"; checkedAt: string };

    if (rawVignette === null) {
      result = { status: "no_active", checkedAt };
      await db.runTransaction(async (transaction) => {
        const current = await transaction.get(vehicleRef);
        if (current.get("vignetteCheckLock") !== lockToken) {
          throw new VignetteCheckError("Проверката е изместена от по-нова заявка.", "IN_PROGRESS");
        }
        transaction.update(vehicleRef, {
          vignetteStartDate: FieldValue.delete(),
          vignetteEndDate: FieldValue.delete(),
          vignetteValidityDateFrom: FieldValue.delete(),
          vignetteValidityDateTo: FieldValue.delete(),
          vignettePrice: FieldValue.delete(),
          vignetteCurrency: FieldValue.delete(),
          vignetteNumber: FieldValue.delete(),
          vignetteStatus: "Няма активна винетка",
          vignetteStatusBoolean: false,
          vignetteCheckStatus: "no_active",
          vignetteCheckedAt: checkedAt,
          vignetteCheckLock: FieldValue.delete(),
          updatedAt: checkedAt,
          updatedBy: employee.uid,
        });
        transaction.set(auditRef, {
          locationId: employee.locationId,
          employeeId: employee.uid,
          createdBy: employee.uid,
          actorUid: employee.uid,
          actorEmail: employee.email,
          action: "Проверена винетка — няма активна",
          entityType: "vehicle",
          entityId: vehicleId,
          subjectClientId: vehicle.clientId,
          after: { vignetteCheckStatus: "no_active", checkedAt },
          createdAt: checkedAt,
        });
      });
    } else {
      const parsed = vignetteSchema.safeParse(rawVignette);
      if (
        !parsed.success ||
        !isValidDateTime(parsed.data.validityDateFrom) ||
        !isValidDateTime(parsed.data.validityDateTo) ||
        Date.parse(parsed.data.validityDateFrom) > Date.parse(parsed.data.validityDateTo)
      ) {
        throw new VignetteCheckError("Отговорът на BGTOLL не съдържа валидни данни за винетката.", "INVALID_RESPONSE");
      }

      const vignette = parsed.data;
      const price = Number(vignette.price);
      const status = vignette.statusBoolean ? "active" : "no_active";
      result = { status, checkedAt };
      await db.runTransaction(async (transaction) => {
        const current = await transaction.get(vehicleRef);
        if (current.get("vignetteCheckLock") !== lockToken) {
          throw new VignetteCheckError("Проверката е изместена от по-нова заявка.", "IN_PROGRESS");
        }
        transaction.update(vehicleRef, {
          vignetteStartDate: vignette.validityDateFrom.slice(0, 10),
          vignetteEndDate: vignette.validityDateTo.slice(0, 10),
          vignetteValidityDateFrom: vignette.validityDateFrom,
          vignetteValidityDateTo: vignette.validityDateTo,
          vignettePrice: price,
          vignetteCurrency: vignette.currency,
          vignetteNumber: vignette.vignetteNumber,
          vignetteStatus: vignette.status,
          vignetteStatusBoolean: vignette.statusBoolean,
          vignetteCheckStatus: status,
          vignetteCheckedAt: checkedAt,
          vignetteCheckLock: FieldValue.delete(),
          updatedAt: checkedAt,
          updatedBy: employee.uid,
        });
        transaction.set(auditRef, {
          locationId: employee.locationId,
          employeeId: employee.uid,
          createdBy: employee.uid,
          actorUid: employee.uid,
          actorEmail: employee.email,
          action: "Проверена винетка",
          entityType: "vehicle",
          entityId: vehicleId,
          subjectClientId: vehicle.clientId,
          after: { vignetteCheckStatus: status, vignetteStatus: vignette.status, checkedAt },
          createdAt: checkedAt,
        });
      });
    }
    return result;
  } finally {
    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(vehicleRef);
      if (current.exists && current.get("vignetteCheckLock") === lockToken) {
        transaction.update(vehicleRef, { vignetteCheckLock: FieldValue.delete() });
      }
    });
  }
}

export function vignetteCheckErrorResponse(error: unknown) {
  if (error instanceof VignetteCheckError) {
    const status = error.code === "IN_PROGRESS" ? 409 : error.code === "NOT_FOUND" ? 404 : 502;
    return Response.json({ error: error.message, code: error.code }, { status });
  }
  return authErrorResponse(error);
}
