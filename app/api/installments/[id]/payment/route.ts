import { NextRequest } from "next/server";
import { z } from "zod";

import {
  authErrorResponse,
  canAccessInstallment,
  employeeRecordFields,
  requireEmployee,
} from "@/lib/auth-server";
import { syncInstallmentToCalendar } from "@/lib/calendar-sync";
import { db } from "@/lib/firebase/admin";

const requestSchema = z.union([
  z.object({ paid: z.boolean() }),
  z.object({ action: z.literal("close"), reason: z.string().trim().min(1).max(500) }),
  z.object({ action: z.literal("reopen") }),
]);

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const employee = await requireEmployee(request);
    const { id } = await params;
    const body = requestSchema.parse(await request.json());
    const installmentRef = db.collection("installments").doc(id);
    const now = new Date().toISOString();
    const auditRef = db.collection("auditLogs").doc();
    let existingEventOnly = false;

    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(installmentRef);
      if (!current.exists) throw new Error("NOT_FOUND");
      const before = current.data()!;
      if (!canAccessInstallment(employee, before)) throw new Error("FORBIDDEN");
      let updates: Record<string, unknown>;
      let action: string;
      let after: Record<string, unknown>;

      if ("paid" in body) {
        const status = before.paymentStatus;
        if (body.paid && status !== "pending") {
          throw new Error("INVALID_INSTALLMENT_TRANSITION");
        }
        if (!body.paid && status !== "paid") {
          throw new Error("INVALID_INSTALLMENT_TRANSITION");
        }
        updates = {
          paymentStatus: body.paid ? "paid" : "pending",
          paidAt: body.paid ? now : null,
          updatedAt: now,
          updatedBy: employee.uid,
          autoExpiryExcluded: false,
        };
        action = body.paid ? "Отбелязана платена вноска" : "Отменено плащане";
      } else if (body.action === "close") {
        if (before.paymentStatus !== "pending") {
          throw new Error("INVALID_INSTALLMENT_TRANSITION");
        }
        updates = {
          paymentStatus: "closed",
          closedAt: now,
          closedBy: employee.uid,
          closeReason: body.reason,
          paidAt: null,
          updatedAt: now,
          updatedBy: employee.uid,
        };
        action = "Приключена вноска";
        existingEventOnly = true;
      } else {
        if (before.paymentStatus !== "closed" && before.paymentStatus !== "expired") {
          throw new Error("INVALID_INSTALLMENT_TRANSITION");
        }
        updates = {
          paymentStatus: "pending",
          closedAt: null,
          closedBy: null,
          closeReason: null,
          expiredAt: null,
          expiredBy: null,
          paidAt: null,
          autoExpiryExcluded: true,
          updatedAt: now,
          updatedBy: employee.uid,
        };
        action = "Възстановена вноска";
      }

      after = { ...updates };
      transaction.update(installmentRef, updates);
      transaction.set(auditRef, {
        ...employeeRecordFields(employee),
        actorUid: employee.uid,
        actorEmail: employee.email,
        action,
        entityType: "installment",
        entityId: id,
        subjectClientId: before.clientId,
        before: {
          paymentStatus: before.paymentStatus,
          paidAt: before.paidAt ?? null,
          closedAt: before.closedAt ?? null,
          closeReason: before.closeReason ?? null,
          expiredAt: before.expiredAt ?? null,
        },
        after,
        createdAt: now,
      });
    });

    let calendarSyncStatus: "synced" | "error" = "synced";
    try {
      await syncInstallmentToCalendar(id, employee, { existingEventOnly });
    } catch (error) {
      calendarSyncStatus = "error";
      console.error(`Calendar sync failed after installment status change (${id}):`, error);
    }

    return Response.json({ ok: true, calendarSyncStatus });
  } catch (error) {
    const auth = authErrorResponse(error);
    if (auth) return auth;
    if (error instanceof z.ZodError) {
      return Response.json({ error: "Невалидни данни за промяна на статуса." }, { status: 400 });
    }
    if (error instanceof Error && error.message === "INVALID_INSTALLMENT_TRANSITION") {
      return Response.json({ error: "Статусът на вноската вече е променен. Обновете досието." }, { status: 409 });
    }
    return Response.json(
      { error: error instanceof Error ? error.message : "Грешка при промяна на статуса." },
      { status: 500 },
    );
  }
}
