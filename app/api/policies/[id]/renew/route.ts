import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";

import {
  authErrorResponse,
  employeeRecordFields,
  requireAccessibleDocument,
  requireEmployee,
} from "@/lib/auth-server";
import { checkAndSaveVignette } from "@/lib/bgtoll";
import { syncInstallmentToCalendar } from "@/lib/calendar-sync";
import { db } from "@/lib/firebase/admin";
import { normalizePolicyNumber } from "@/lib/normalizers";
import { getOneYearEndDate } from "@/lib/time";
import { sumInstallments } from "@/lib/installments";

function isCurrencyAmount(value: number) {
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-8;
}

const installmentSchema = z.object({
  sequence: z.number().int().positive(),
  totalCount: z.number().int().positive(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => Boolean(getOneYearEndDate(value))),
  amount: z.number().positive().finite().refine(isCurrencyAmount),
  currency: z.enum(["EUR", "BGN"]),
});

const renewalSchema = z.object({
  policyNumber: z.string().trim().min(1).max(200),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => Boolean(getOneYearEndDate(value))),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => Boolean(getOneYearEndDate(value))),
  totalAmount: z.number().positive().finite().refine(isCurrencyAmount),
  installmentCount: z.number().int().min(1).max(24),
  periodMonths: z.number().int().min(1).max(24),
  installments: z.array(installmentSchema).min(1).max(24),
});

function renewalDocumentId(previousPolicyId: string, normalizedPolicyNumber: string) {
  return `renewal-${createHash("sha256")
    .update(`${previousPolicyId}:${normalizedPolicyNumber}`)
    .digest("hex")}`;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const employee = await requireEmployee(request);
    const { id: previousPolicyId } = await params;
    const previousPolicySnap = await requireAccessibleDocument("policies", previousPolicyId, employee);
    const previousPolicy = previousPolicySnap.data()!;
    await requireAccessibleDocument("clients", String(previousPolicy.clientId), employee);
    await requireAccessibleDocument("vehicles", String(previousPolicy.vehicleId), employee);
    const input = renewalSchema.parse(await request.json());

    const expectedEnd = getOneYearEndDate(input.startDate);
    if (!expectedEnd || input.endDate !== expectedEnd) {
      return Response.json({ error: "Невалидна крайна дата на полицата." }, { status: 400 });
    }
    if (input.installments.length !== input.installmentCount) {
      return Response.json({ error: "Броят на вноските не съвпада." }, { status: 400 });
    }
    if (Math.abs(sumInstallments(input.installments) - input.totalAmount) > 0.001) {
      return Response.json({ error: "Сборът на вноските не съвпада с общата стойност." }, { status: 400 });
    }
    if (input.installments.some((item, index) =>
      item.sequence !== index + 1 ||
      item.totalCount !== input.installmentCount ||
      item.currency !== previousPolicy.currency ||
      item.dueDate < input.startDate ||
      item.dueDate > input.endDate ||
      (index > 0 && item.dueDate <= input.installments[index - 1].dueDate)
    )) {
      return Response.json({ error: "Невалидни падежи или стойности на вноските." }, { status: 400 });
    }

    const policyNumber = input.policyNumber.trim();
    const policyNumberNormalized = normalizePolicyNumber(policyNumber);
    const newPolicyRef = db.collection("policies").doc(
      renewalDocumentId(previousPolicyId, policyNumberNormalized),
    );
    const now = new Date().toISOString();
    let installmentIds: string[] = [];
    let alreadyExists = false;

    await db.runTransaction(async (transaction) => {
      const currentPrevious = await transaction.get(previousPolicySnap.ref);
      if (!currentPrevious.exists) throw new Error("NOT_FOUND");
      const existingRenewal = await transaction.get(newPolicyRef);
      if (existingRenewal.exists) {
        alreadyExists = true;
        return;
      }

      const duplicateQuery = db.collection("policies")
        .where("locationId", "==", employee.locationId)
        .where("policyNumberNormalized", "==", policyNumberNormalized)
        .limit(1);
      const duplicate = await transaction.get(duplicateQuery);
      if (!duplicate.empty) throw new Error("DUPLICATE_POLICY_NUMBER");

      transaction.create(newPolicyRef, {
        ...employeeRecordFields(employee),
        clientId: previousPolicy.clientId,
        vehicleId: previousPolicy.vehicleId,
        policyNumber,
        policyNumberNormalized,
        startDate: input.startDate,
        endDate: input.endDate,
        totalAmount: input.totalAmount,
        currency: previousPolicy.currency,
        installmentCount: input.installmentCount,
        periodMonths: input.periodMonths,
        previousPolicyId,
        createdAt: now,
        updatedAt: now,
        updatedBy: employee.uid,
      });

      installmentIds = input.installments.map((item) => {
        const installmentRef = db.collection("installments").doc();
        transaction.create(installmentRef, {
          ...employeeRecordFields(employee),
          policyId: newPolicyRef.id,
          clientId: previousPolicy.clientId,
          vehicleId: previousPolicy.vehicleId,
          sequence: item.sequence,
          totalCount: item.totalCount,
          dueDate: item.dueDate,
          amount: item.amount,
          currency: previousPolicy.currency,
          paymentStatus: "pending",
          paidAt: null,
          autoExpiryExcluded: false,
          googleEventId: null,
          googleCalendarId: null,
          calendarSyncStatus: "not_synced",
          calendarSyncError: null,
          createdAt: now,
          updatedAt: now,
          updatedBy: employee.uid,
        });
        return installmentRef.id;
      });

      const auditId = `policy-renewal-${createHash("sha256").update(newPolicyRef.id).digest("hex")}`;
      transaction.set(db.collection("auditLogs").doc(auditId), {
        ...employeeRecordFields(employee),
        actorUid: employee.uid,
        actorEmail: employee.email,
        action: "Подновена полица",
        entityType: "policy",
        entityId: newPolicyRef.id,
        subjectClientId: previousPolicy.clientId,
        before: { previousPolicyId, policyNumber: previousPolicy.policyNumber },
        after: { policyNumber, startDate: input.startDate, endDate: input.endDate, totalAmount: input.totalAmount },
        createdAt: now,
      });
    });

    if (alreadyExists) {
      return Response.json({ ok: true, alreadyExists: true, policyId: newPolicyRef.id }, { status: 200 });
    }

    const [connectionSnap, employeeSnap] = await Promise.all([
      db.collection("googleConnections").doc(employee.uid).get(),
      db.collection("employees").doc(employee.uid).get(),
    ]);
    const canSync = connectionSnap.exists &&
      connectionSnap.data()?.reauthorizationRequired !== true &&
      Boolean(connectionSnap.data()?.calendarId ?? employeeSnap.data()?.calendarSettings?.calendarId);
    let synced = 0;
    let failed = 0;
    if (canSync) {
      for (const installmentId of installmentIds) {
        try {
          await syncInstallmentToCalendar(installmentId, employee);
          synced++;
        } catch (error) {
          failed++;
          console.error(`Calendar sync failed for renewed policy installment (${installmentId}):`, error);
        }
      }
    }

    let vignetteCheck: "active" | "no_active" | "error" = "error";
    try {
      vignetteCheck = (await checkAndSaveVignette(String(previousPolicy.vehicleId), employee)).status;
    } catch (error) {
      console.error(`BGTOLL check failed after policy renewal (${previousPolicy.vehicleId}):`, error);
    }

    return Response.json({
      ok: true,
      alreadyExists: false,
      policyId: newPolicyRef.id,
      calendar: { synced, failed, skipped: canSync ? 0 : installmentIds.length },
      vignetteCheck,
    }, { status: 201 });
  } catch (error) {
    const auth = authErrorResponse(error);
    if (auth) return auth;
    if (error instanceof z.ZodError) {
      return Response.json({ error: "Невалидни данни за подновяване на полицата." }, { status: 400 });
    }
    if (error instanceof Error && error.message === "DUPLICATE_POLICY_NUMBER") {
      return Response.json({ error: "Вече съществува полица с този номер." }, { status: 409 });
    }
    return Response.json(
      { error: error instanceof Error ? error.message : "Грешка при подновяване на полицата." },
      { status: 500 },
    );
  }
}
