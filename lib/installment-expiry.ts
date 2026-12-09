import { createHash, randomUUID } from "node:crypto";
import { FieldPath, type DocumentData, type QueryDocumentSnapshot } from "firebase-admin/firestore";

import { db } from "@/lib/firebase/admin";
import { CalendarSyncError, syncInstallmentToCalendar } from "@/lib/calendar-sync";
import { addIsoDays, todayInSofia } from "@/lib/time";
import type { EmployeeIdentity } from "@/lib/auth-server";

const PAGE_SIZE = 100;
const LOCK_ID = "installment-expiry";
const LOCK_LEASE_MS = 15 * 60 * 1000;

export type ExpiryCandidate = {
  id: string;
  dueDate: string;
  amount: number;
  currency: string;
};

export type ExpiryResult = {
  ok: true;
  cutoff: string;
  checked: number;
  expired: number;
  skipped: number;
  databaseErrors: number;
  calendarSuccess: number;
  calendarSkipped: number;
  calendarErrors: number;
  errorCount: number;
  calendarSyncFailed: number;
  errors: Array<{ installmentId: string; category: "database" | "calendar"; message: string }>;
  candidates: ExpiryCandidate[];
  dryRun: boolean;
};

export class InstallmentExpiryError extends Error {
  constructor(
    message: string,
    readonly code: "ALREADY_RUNNING" | "INVALID_DATE",
  ) {
    super(message);
    this.name = "InstallmentExpiryError";
  }
}

function parseDueDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const localized = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(value);
  let normalized: string;

  if (iso) {
    normalized = value;
  } else if (localized) {
    normalized = `${localized[3]}-${localized[2].padStart(2, "0")}-${localized[1].padStart(2, "0")}`;
  } else {
    return null;
  }

  const [year, month, day] = normalized.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) return null;
  return normalized;
}

function auditId(installmentId: string) {
  return `installment-expired-${createHash("sha256").update(installmentId).digest("hex")}`;
}

async function acquireLock(lockId = LOCK_ID) {
  const lockRef = db.collection("scheduledJobs").doc(lockId);
  const token = randomUUID();
  const acquired = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(lockRef);
    const lockUntil = Number(snapshot.data()?.lockUntil ?? 0);
    if (lockUntil > Date.now()) return false;
    transaction.set(lockRef, {
      token,
      lockUntil: Date.now() + LOCK_LEASE_MS,
      startedAt: new Date().toISOString(),
    });
    return true;
  });
  if (!acquired) {
    throw new InstallmentExpiryError(
      "Автоматичното приключване вече се изпълнява.",
      "ALREADY_RUNNING",
    );
  }
  return { lockRef, token };
}

async function renewLock(lockRef: FirebaseFirestore.DocumentReference, token: string) {
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(lockRef);
    if (snapshot.data()?.token !== token) {
      throw new InstallmentExpiryError(
        "Заключването е изтекло или е придобито от друго изпълнение.",
        "ALREADY_RUNNING",
      );
    }
    transaction.update(lockRef, { lockUntil: Date.now() + LOCK_LEASE_MS });
  });
}

async function releaseLock(lockRef: FirebaseFirestore.DocumentReference, token: string) {
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(lockRef);
    if (snapshot.data()?.token === token) transaction.delete(lockRef);
  });
}

function buildQuery(
  cutoff: string,
  scope?: Pick<EmployeeIdentity, "uid" | "role" | "locationId">,
) {
  let isoQuery = db.collection("installments")
    .where("paymentStatus", "==", "pending")
    .where("dueDate", "<=", cutoff)
    .orderBy("dueDate", "asc");
  let legacyDayQuery = db.collection("installments")
    .where("paymentStatus", "==", "pending")
    .where("dueDate", ">=", "01")
    .where("dueDate", "<", "32")
    .orderBy("dueDate", "asc");
  if (scope) {
    isoQuery = isoQuery.where("locationId", "==", scope.locationId);
    legacyDayQuery = legacyDayQuery.where("locationId", "==", scope.locationId);
    if (scope.role === "employee") {
      isoQuery = isoQuery.where("employeeId", "==", scope.uid);
      legacyDayQuery = legacyDayQuery.where("employeeId", "==", scope.uid);
    }
  }
  return [isoQuery, legacyDayQuery];
}

export async function expirePendingInstallments(options: {
  dryRun?: boolean;
  scope?: Pick<EmployeeIdentity, "uid" | "role" | "locationId">;
} = {}): Promise<ExpiryResult> {
  const dryRun = options.dryRun ?? false;
  const cutoff = addIsoDays(todayInSofia(), -15);
  const result: ExpiryResult = {
    ok: true,
    cutoff,
    checked: 0,
    expired: 0,
    skipped: 0,
    databaseErrors: 0,
    calendarSuccess: 0,
    calendarSkipped: 0,
    calendarErrors: 0,
    errorCount: 0,
    calendarSyncFailed: 0,
    errors: [],
    candidates: [],
    dryRun,
  };
  const lock = dryRun ? null : await acquireLock();

  try {
    const seenIds = new Set<string>();
    for (const baseQuery of buildQuery(cutoff, options.scope)) {
      let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
      while (true) {
        if (lock) await renewLock(lock.lockRef, lock.token);
        let query = baseQuery.limit(PAGE_SIZE);
        if (cursor) query = query.startAfter(cursor);
        let page;
        try {
          page = await query.get();
        } catch (error) {
          result.databaseErrors++;
          result.errorCount++;
          result.errors.push({
            installmentId: "*",
            category: "database",
            message: error instanceof Error ? error.message : "Неуспешно зареждане на вноските от базата.",
          });
          break;
        }
        if (page.empty) break;
        cursor = page.docs[page.docs.length - 1];

        const expiredInPage: Array<{
          id: string;
          installment: DocumentData;
        }> = [];
        for (const candidate of page.docs) {
          if (seenIds.has(candidate.id)) continue;
          seenIds.add(candidate.id);
          result.checked++;
          const installment = candidate.data();
          const dueDate = parseDueDate(installment.dueDate);
          if (!dueDate) {
            result.skipped++;
            result.databaseErrors++;
            result.errorCount++;
            result.errors.push({
              installmentId: candidate.id,
              category: "database",
              message: "Невалиден формат на падежа.",
            });
            continue;
          }
          if (dueDate > cutoff || installment.autoExpiryExcluded === true) {
            result.skipped++;
            continue;
          }

          if (dryRun) {
            result.candidates.push({
              id: candidate.id,
              dueDate,
              amount: Number(installment.amount ?? 0),
              currency: String(installment.currency ?? ""),
            });
            continue;
          }

          try {
            const didExpire = await db.runTransaction(async (transaction) => {
              const current = await transaction.get(candidate.ref);
              if (!current.exists) return false;
              const currentData = current.data()!;
              const currentDueDate = parseDueDate(currentData.dueDate);
              if (
                currentData.paymentStatus !== "pending" ||
                currentData.autoExpiryExcluded === true ||
                !currentDueDate ||
                currentDueDate > cutoff
              ) return false;

              const expiredAt = new Date().toISOString();
              transaction.update(candidate.ref, {
                paymentStatus: "expired",
                expiredAt,
                expiredBy: "system",
                updatedAt: expiredAt,
                updatedBy: "system",
              });
              transaction.set(db.collection("auditLogs").doc(auditId(candidate.id)), {
                actorUid: "system",
                actorEmail: "scheduled-task",
                action: "Автоматично приключена вноска",
                entityType: "installment",
                entityId: candidate.id,
                subjectClientId: currentData.clientId,
                before: { paymentStatus: "pending", dueDate: currentData.dueDate },
                after: { paymentStatus: "expired", expiredAt },
                createdAt: expiredAt,
                locationId: currentData.locationId,
                employeeId: currentData.employeeId,
                createdBy: "system",
              });
              return true;
            });

            if (didExpire) {
              result.expired++;
              expiredInPage.push({ id: candidate.id, installment });
            } else {
              result.skipped++;
            }
          } catch (error) {
            result.errorCount++;
            result.databaseErrors++;
            result.errors.push({
              installmentId: candidate.id,
              category: "database",
              message: error instanceof Error ? error.message : "Неизвестна грешка при запис.",
            });
          }
        }

        for (let offset = 0; offset < expiredInPage.length; offset += 5) {
          await Promise.all(expiredInPage.slice(offset, offset + 5).map(async (item) => {
            const employee: EmployeeIdentity = {
              uid: String(item.installment.employeeId),
              email: "",
              role: "employee",
              locationId: String(item.installment.locationId),
              active: true,
            };
            if (
              typeof item.installment.googleEventId !== "string" ||
              !item.installment.googleEventId
            ) {
              result.calendarSkipped++;
              return;
            }
            try {
              const syncResult = await syncInstallmentToCalendar(item.id, employee, {
                existingEventOnly: true,
              });
              if (syncResult.status === "synced") result.calendarSuccess++;
              else result.calendarSkipped++;
            } catch (error) {
              result.errorCount++;
              if (error instanceof CalendarSyncError && error.category === "database") {
                result.databaseErrors++;
              } else {
                result.calendarErrors++;
                result.calendarSyncFailed++;
              }
              result.errors.push({
                installmentId: item.id,
                category: error instanceof CalendarSyncError && error.category === "database"
                  ? "database"
                  : "calendar",
                message: error instanceof Error
                  ? `Google Calendar: ${error.message}`
                  : "Google Calendar синхронизацията не бе успешна.",
              });
            }
          }));
        }
      }
    }
    return result;
  } finally {
    if (lock) await releaseLock(lock.lockRef, lock.token);
  }
}

export type CalendarRetryResult = {
  ok: true;
  checked: number;
  synced: number;
  skipped: number;
  databaseErrors: number;
  calendarSuccess: number;
  calendarSkipped: number;
  calendarErrors: number;
  errorCount: number;
  calendarSyncFailed: number;
  errors: Array<{ installmentId: string; category: "database" | "calendar"; message: string }>;
};

function buildCalendarRetryQuery(
  scope?: Pick<EmployeeIdentity, "uid" | "role" | "locationId">,
) {
  let query = db.collection("installments")
    .where("paymentStatus", "in", ["closed", "expired"])
    .where("calendarSyncStatus", "==", "error")
    .orderBy(FieldPath.documentId());
  if (scope) {
    query = query.where("locationId", "==", scope.locationId);
    if (scope.role === "employee") {
      query = query.where("employeeId", "==", scope.uid);
    }
  }
  return query;
}

export async function retryClosedInstallmentCalendarSync(options: {
  scope?: Pick<EmployeeIdentity, "uid" | "role" | "locationId">;
} = {}): Promise<CalendarRetryResult> {
  const result: CalendarRetryResult = {
    ok: true,
    checked: 0,
    synced: 0,
    skipped: 0,
    databaseErrors: 0,
    calendarSuccess: 0,
    calendarSkipped: 0,
    calendarErrors: 0,
    errorCount: 0,
    calendarSyncFailed: 0,
    errors: [],
  };
  const lock = await acquireLock("installment-calendar-retry");

  try {
    let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
    while (true) {
      await renewLock(lock.lockRef, lock.token);
      let query = buildCalendarRetryQuery(options.scope).limit(PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);
      let page;
      try {
        page = await query.get();
      } catch (error) {
        result.databaseErrors++;
        result.errorCount++;
        result.errors.push({
          installmentId: "*",
          category: "database",
          message: error instanceof Error ? error.message : "Неуспешно зареждане на вноските от базата.",
        });
        break;
      }
      if (page.empty) break;
      cursor = page.docs[page.docs.length - 1];

      for (let offset = 0; offset < page.docs.length; offset += 5) {
        await Promise.all(page.docs.slice(offset, offset + 5).map(async (candidate) => {
          result.checked++;
          const installment = candidate.data();
          const eventId =
            typeof installment.googleEventId === "string" && installment.googleEventId
              ? installment.googleEventId
              : null;
          if (!eventId) {
            try {
              await candidate.ref.update({
                calendarSyncStatus: "not_synced",
                calendarSyncError: null,
                updatedAt: new Date().toISOString(),
              });
              result.skipped++;
              result.calendarSkipped++;
            } catch (error) {
              result.errorCount++;
              result.databaseErrors++;
              result.errors.push({
                installmentId: candidate.id,
                category: "database",
                message: error instanceof Error ? error.message : "Неуспешно изчистване на остарелия Calendar статус.",
              });
            }
            return;
          }

          const employee: EmployeeIdentity = {
            uid: String(installment.employeeId),
            email: "",
            role: "employee",
            locationId: String(installment.locationId),
            active: true,
          };
          try {
            const syncResult = await syncInstallmentToCalendar(candidate.id, employee, {
              existingEventOnly: true,
            });
            if (syncResult.status === "synced") {
              result.synced++;
              result.calendarSuccess++;
            } else {
              result.skipped++;
              result.calendarSkipped++;
            }
          } catch (error) {
            result.errorCount++;
            if (error instanceof CalendarSyncError && error.category === "database") {
              result.databaseErrors++;
            } else {
              result.calendarErrors++;
              result.calendarSyncFailed++;
            }
            result.errors.push({
              installmentId: candidate.id,
              category: error instanceof CalendarSyncError && error.category === "database"
                ? "database"
                : "calendar",
              message: error instanceof Error ? error.message : "Google Calendar повторната синхронизация не бе успешна.",
            });
          }
        }));
      }
    }
    return result;
  } finally {
    await releaseLock(lock.lockRef, lock.token);
  }
}
