import crypto from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { addDays, format, parseISO } from "date-fns";
import {
  calendarApi,
  getAuthorizedGoogleClient,
  getGoogleConnection,
  GoogleIntegrationError,
  googleHttpStatus,
  isGoogleReauthorizationError,
  markGoogleReauthorizationRequired,
} from "@/lib/google-calendar";
import { db } from "@/lib/firebase/admin";
import { requireAccessibleDocument, type EmployeeIdentity } from "@/lib/auth-server";

export type CalendarSyncResult =
  | { status: "synced"; eventId: string | null }
  | { status: "skipped"; reason: "no_existing_event" };

export class CalendarSyncError extends Error {
  constructor(
    message: string,
    readonly category: "calendar" | "database",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "CalendarSyncError";
  }
}

async function confirmCalendarAccessible(
  calendar: ReturnType<typeof calendarApi>,
  calendarId: string,
) {
  await calendar.calendars.get({ calendarId });
}

async function isMissingCalendarEvent(error: unknown, calendarId: string, calendar: ReturnType<typeof calendarApi>) {
  const status = googleHttpStatus(error);
  if (status !== 404 && status !== 410) return false;
  try {
    await confirmCalendarAccessible(calendar, calendarId);
  } catch (calendarError) {
    throw new CalendarSyncError(
      "Google Calendar или календарното събитие не са достъпни; синхронизацията ще бъде повторена.",
      "calendar",
      { cause: calendarError },
    );
  }
  return true;
}

export async function syncInstallmentToCalendar(
  installmentId: string,
  employee: EmployeeIdentity,
  options: { existingEventOnly?: boolean } = {},
): Promise<CalendarSyncResult> {
  const installmentRef = db.collection("installments").doc(installmentId);
  let installmentSnap;
  try {
    installmentSnap = await requireAccessibleDocument("installments", installmentId, employee);
  } catch (error) {
    throw new CalendarSyncError(
      error instanceof Error ? error.message : "Неуспешно зареждане на вноската.",
      "database",
      { cause: error },
    );
  }
  const installment = installmentSnap.data()!;
  const existingEventId =
    typeof installment.googleEventId === "string" && installment.googleEventId
      ? installment.googleEventId
      : null;
  if (!existingEventId && options.existingEventOnly) {
    if (installment.calendarSyncStatus === "error") {
      try {
        await installmentRef.update({
          calendarSyncStatus: "not_synced",
          calendarSyncError: null,
          updatedAt: new Date().toISOString(),
        });
      } catch (error) {
        throw new CalendarSyncError("Неуспешно обновяване на статуса за Google Calendar.", "database", { cause: error });
      }
    }
    return { status: "skipped", reason: "no_existing_event" };
  }

  let policySnap;
  let clientSnap;
  let vehicleSnap;
  let employeeSnap;
  let connection;
  try {
    [policySnap, clientSnap, vehicleSnap, employeeSnap, connection] = await Promise.all([
      requireAccessibleDocument("policies", installment.policyId, employee),
      requireAccessibleDocument("clients", installment.clientId, employee),
      requireAccessibleDocument("vehicles", installment.vehicleId, employee),
      db.collection("employees").doc(employee.uid).get(),
      getGoogleConnection(employee.uid),
    ]);
  } catch (error) {
    throw new CalendarSyncError(
      error instanceof Error ? error.message : "Неуспешно зареждане на свързаните данни.",
      "database",
      { cause: error },
    );
  }

  if (!policySnap.exists || !clientSnap.exists || !vehicleSnap.exists) {
    throw new Error("Липсват свързани данни за календарната синхронизация.");
  }

  const policy = policySnap.data()!;
  const client = clientSnap.data()!;
  const vehicle = vehicleSnap.data()!;
  const legacySettings = employeeSnap.data()?.calendarSettings ?? {};
  const calendarId = connection.data?.calendarId ?? legacySettings.calendarId;
  const configuredReminders: unknown =
    connection.data?.reminderMinutes ?? legacySettings.reminderMinutes ?? [1440];
  const reminderMinutes = Array.isArray(configuredReminders)
    ? configuredReminders.filter(
        (value): value is number =>
          Number.isInteger(value) && value >= 0 && value <= 40320,
      ).slice(0, 5)
    : [1440];
  if (!calendarId && !existingEventId) {
    if (installment.calendarSyncStatus === "error") {
      try {
        await installmentRef.update({
          calendarSyncStatus: "not_synced",
          calendarSyncError: null,
          updatedAt: new Date().toISOString(),
        });
      } catch (error) {
        throw new CalendarSyncError("Неуспешно обновяване на статуса за Google Calendar.", "database", { cause: error });
      }
    }
    return { status: "skipped", reason: "no_existing_event" };
  }

  let eventId = existingEventId;
  let calendarIdForUpdate: string | null = null;
  let calendar: ReturnType<typeof calendarApi> | null = null;
  try {
    if (!calendarId) {
      throw new GoogleIntegrationError(
        "NOT_CONNECTED",
        "Не е избран Google календар.",
        409,
      );
    }
    calendarIdForUpdate = calendarId;
    const oauth = await getAuthorizedGoogleClient(employee.uid);
    calendar = calendarApi(oauth);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Google Calendar конфигурацията липсва.";
    try {
      await installmentRef.update({
        calendarSyncStatus: "error",
        calendarSyncError: message,
        updatedAt: new Date().toISOString(),
      });
    } catch (databaseError) {
      throw new CalendarSyncError("Неуспешно запазване на грешката за Google Calendar.", "database", { cause: databaseError });
    }
    throw new CalendarSyncError(message, "calendar", { cause: error });
  }

  const activeCalendar = calendar!;
  const activeCalendarId = calendarIdForUpdate!;
  const isPaid = installment.paymentStatus === "paid";
  const isClosed = installment.paymentStatus === "closed";
  const isExpired = installment.paymentStatus === "expired";
  const titlePrefix = isPaid
    ? "ПЛАТЕНО — "
    : isClosed
      ? "ПРИКЛЮЧЕНА — "
      : isExpired
        ? "ИЗТЕКЛА — "
        : "";
  const summary = `${titlePrefix}Вноска ${installment.sequence}/${installment.totalCount} — ${vehicle.registrationNumber} — Полица №${policy.policyNumber}`;
  const description = [
    `Телефон: ${client.phone}`,
    `Регистрационен номер: ${vehicle.registrationNumber}`,
    `Полица №${policy.policyNumber}`,
    `Вноска: ${installment.sequence}/${installment.totalCount}`,
    `Сума: ${Number(installment.amount).toFixed(2)} ${installment.currency}`,
    `Падеж: ${installment.dueDate}`,
    `Валидност: ${policy.startDate} – ${policy.endDate}`,
    `Статус: ${
      isPaid
        ? `Платена${installment.paidAt ? ` на ${String(installment.paidAt).slice(0, 10)}` : ""}`
        : isClosed
          ? `Ръчно приключена${installment.closedAt ? ` на ${String(installment.closedAt).slice(0, 10)}` : ""}${installment.closeReason ? ` — ${installment.closeReason}` : ""}`
          : isExpired
            ? `Автоматично приключена${installment.expiredAt ? ` на ${String(installment.expiredAt).slice(0, 10)}` : ""}`
            : "Неплатена"
    }`,
  ].join("\n");

  const event = {
    summary,
    description,
    start: { date: installment.dueDate },
    end: { date: format(addDays(parseISO(installment.dueDate), 1), "yyyy-MM-dd") },
    reminders: {
      useDefault: false,
      overrides: isClosed || isExpired
        ? []
        : reminderMinutes.map((minutes) => ({ method: "popup" as const, minutes })),
    },
  };

  try {
    const previousCalendarId =
      typeof installment.googleCalendarId === "string"
        ? installment.googleCalendarId
        : typeof connection.data?.previousCalendarId === "string"
          ? connection.data.previousCalendarId
          : null;

    if (eventId && previousCalendarId && previousCalendarId !== activeCalendarId) {
      try {
        await activeCalendar.events.delete({
          calendarId: previousCalendarId,
          eventId,
        });
      } catch (error) {
        if (!await isMissingCalendarEvent(error, previousCalendarId, activeCalendar)) {
          throw error;
        }
      }
      eventId = null;
    }

    if (eventId) {
      try {
        await activeCalendar.events.update({ calendarId: activeCalendarId, eventId, requestBody: event });
      } catch (error) {
        if (!await isMissingCalendarEvent(error, activeCalendarId, activeCalendar)) {
          throw error;
        }
        eventId = null;
        if (isClosed || isExpired) {
          try {
            await installmentRef.update({
              googleEventId: null,
              googleCalendarId: null,
              calendarSyncStatus: "synced",
              calendarSyncError: null,
              updatedAt: new Date().toISOString(),
            });
          } catch (databaseError) {
            throw new CalendarSyncError("Събитието липсва, но остарелият идентификатор не беше изчистен.", "database", { cause: databaseError });
          }
          return { status: "synced", eventId: null };
        }
      }
    }

    if (!eventId && (isClosed || isExpired)) {
      try {
        await installmentRef.update({
          googleEventId: null,
          googleCalendarId: null,
          calendarSyncStatus: "synced",
          calendarSyncError: null,
          updatedAt: new Date().toISOString(),
        });
      } catch (databaseError) {
        throw new CalendarSyncError("Остарелият идентификатор не беше изчистен.", "database", { cause: databaseError });
      }
      return { status: "synced", eventId: null };
    }

    if (!eventId) {
      const deterministicEventId = crypto
        .createHash("sha256")
        .update(`insurance-installment:${installmentId}`)
        .digest("hex");
      try {
        const inserted = await activeCalendar.events.insert({
          calendarId: activeCalendarId,
          requestBody: { ...event, id: deterministicEventId },
        });
        eventId = inserted.data.id ?? deterministicEventId;
      } catch (error) {
        if (googleHttpStatus(error) !== 409) throw error;
        await activeCalendar.events.update({
          calendarId: activeCalendarId,
          eventId: deterministicEventId,
          requestBody: event,
        });
        eventId = deterministicEventId;
      }
    }

    try {
      await installmentRef.update({
        googleEventId: eventId,
        googleCalendarId: activeCalendarId,
        calendarSyncStatus: "synced",
        calendarSyncError: null,
        updatedAt: new Date().toISOString(),
        lastCalendarSyncAt: FieldValue.serverTimestamp(),
      });
    } catch (databaseError) {
      throw new CalendarSyncError("Google Calendar беше обновен, но резултатът не се запази във Firestore.", "database", { cause: databaseError });
    }
    return { status: "synced", eventId };
  } catch (error) {
    const needsReconnect = isGoogleReauthorizationError(error);
    if (needsReconnect) await markGoogleReauthorizationRequired(employee.uid);
    const message = needsReconnect
      ? "Google достъпът е изтекъл или е отнет. Свържете акаунта отново."
      : "Google Calendar синхронизацията не бе успешна.";
    if (error instanceof CalendarSyncError && error.category === "database") throw error;
    try {
      await installmentRef.update({
        calendarSyncStatus: "error",
        calendarSyncError: message,
        updatedAt: new Date().toISOString(),
      });
    } catch (databaseError) {
      throw new CalendarSyncError("Неуспешно запазване на статуса за повторна синхронизация.", "database", { cause: databaseError });
    }
    if (needsReconnect) {
      throw new CalendarSyncError(
        message,
        "calendar",
        { cause: error },
      );
    }
    if (error instanceof CalendarSyncError) throw error;
    throw new CalendarSyncError(message, "calendar", { cause: error });
  }
}
