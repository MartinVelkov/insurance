"use client";

import { Fragment, use, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  CalendarSync,
  CheckCircle2,
  ExternalLink,
  FilePlus2,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";

import { AppShell } from "@/components/app-shell";
import { Protected } from "@/components/protected";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { apiFetch } from "@/lib/api-client";
import {
  addIsoDays,
  formatIsoDate,
  getOneYearEndDate,
  todayInSofia,
} from "@/lib/time";
import { generateInstallments, sumInstallments, type DraftInstallment } from "@/lib/installments";

type VehicleDetails = {
  id: string;
  registrationNumber: string;
  gtpStartDate?: string;
  gtpEndDate?: string;
  vignetteStartDate?: string;
  vignetteEndDate?: string;
  vignetteValidityDateFrom?: string;
  vignetteValidityDateTo?: string;
  vignettePrice?: number;
  vignetteCurrency?: string;
  vignetteNumber?: string;
  vignetteStatus?: string;
  vignetteStatusBoolean?: boolean;
  vignetteCheckedAt?: string;
  vignetteCheckStatus?: "active" | "no_active";
  registrationCertificateNumber?: string;
};

type PolicyDetails = {
  id: string;
  vehicleId: string;
  policyNumber: string;
  startDate: string;
  endDate: string;
  totalAmount: number;
  currency: "EUR" | "BGN";
  installmentCount: number;
  periodMonths: number;
  previousPolicyId?: string;
};

type Dossier = {
  client: {
    id: string;
    phone: string;
    email?: string;
  };

  vehicles: VehicleDetails[];

  policies: PolicyDetails[];

  installments: Array<{
    id: string;
    policyId: string;
    sequence: number;
    totalCount: number;
    dueDate: string;
    amount: number;
    currency: string;
    paymentStatus: "pending" | "paid" | "closed" | "expired";
    paidAt: string | null;
    closedAt?: string | null;
    closedBy?: string | null;
    closeReason?: string | null;
    expiredAt?: string | null;
    expiredBy?: string | null;
    calendarSyncStatus: string;
  }>;

  auditLogs: Array<{
    id: string;
    action: string;
    entityType: string;
    createdAt: string;
    actorEmail?: string;
  }>;
};

function expiryStatus(
  endDate: string | undefined,
  validLabel: string,
  expiredLabel: string,
) {
  if (!endDate) {
    return null;
  }

  const today = todayInSofia();

  if (endDate < today) {
    return {
      label: expiredLabel,
      variant: "danger" as const,
    };
  }

  if (endDate <= addIsoDays(today, 30)) {
    return {
      label: "Изтича скоро",
      variant: "warning" as const,
    };
  }

  return {
    label: validLabel,
    variant: "success" as const,
  };
}

function datePeriod(
  startDate?: string,
  endDate?: string,
) {
  if (!startDate || !endDate) {
    return "Няма данни";
  }

  return `${formatIsoDate(startDate)} – ${formatIsoDate(endDate)}`;
}

function isIsoDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function formatVignetteDate(value?: string) {
  if (!value) return "Няма данни";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("bg-BG", {
    timeZone: "Europe/Sofia",
    dateStyle: "short",
    timeStyle: value.includes("T") ? "short" : undefined,
  }).format(date);
}

function RenewalDialog({
  policy,
  vehicle,
  clientPhone,
  onClose,
  onSaved,
}: {
  policy: PolicyDetails;
  vehicle?: VehicleDetails;
  clientPhone: string;
  onClose: () => void;
  onSaved: (result: {
    alreadyExists: boolean;
    calendarFailed: number;
    vignetteCheck: "active" | "no_active" | "error";
  }) => void;
}) {
  const startDate = addIsoDays(policy.endDate, 1);
  const [form, setForm] = useState({
    policyNumber: "",
    startDate,
    endDate: getOneYearEndDate(startDate),
    totalAmount: String(policy.totalAmount.toFixed(2)),
    installmentCount: String(policy.installmentCount),
  });
  const [manualPlan, setManualPlan] = useState<DraftInstallment[] | null>(null);
  const [saving, setSaving] = useState(false);

  const generated = useMemo(() => {
    try {
      return generateInstallments({
        startDate: form.startDate,
        totalAmount: Number(form.totalAmount),
        installmentCount: Number(form.installmentCount),
        periodMonths: policy.periodMonths || 3,
        currency: policy.currency,
      });
    } catch {
      return [];
    }
  }, [form.startDate, form.totalAmount, form.installmentCount, policy.currency, policy.periodMonths]);
  const plan = manualPlan ?? generated;

  function updateForm(field: keyof typeof form, value: string) {
    setForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "startDate" ? { endDate: getOneYearEndDate(value) } : {}),
    }));
    setManualPlan(null);
  }

  function updatePlan(index: number, field: "dueDate" | "amount", value: string) {
    const updated = (manualPlan ?? generated).map((item) => ({ ...item }));
    if (field === "dueDate") updated[index].dueDate = value;
    else updated[index].amount = Math.round(Number(value) * 100) / 100;
    setManualPlan(updated);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!vehicle) return toast.error("Липсва автомобилът по полицата.");
    if (!form.policyNumber.trim()) return toast.error("Въведете номер на новата полица.");
    if (form.endDate !== getOneYearEndDate(form.startDate)) {
      return toast.error("Крайната дата трябва да бъде една година след началната дата.");
    }
    if (plan.length !== Number(form.installmentCount)) return toast.error("Проверете броя на вноските.");
    if (Math.abs(sumInstallments(plan) - Number(form.totalAmount)) > 0.001) {
      return toast.error("Сборът на вноските трябва да съвпада с общата стойност.");
    }

    setSaving(true);
    try {
      const result = await apiFetch<{
        alreadyExists: boolean;
        calendar?: { failed: number };
        vignetteCheck?: "active" | "no_active" | "error";
      }>(`/api/policies/${policy.id}/renew`, {
        method: "POST",
        body: JSON.stringify({
          policyNumber: form.policyNumber.trim(),
          startDate: form.startDate,
          endDate: form.endDate,
          totalAmount: Number(form.totalAmount),
          installmentCount: Number(form.installmentCount),
          periodMonths: policy.periodMonths || 3,
          installments: plan,
        }),
      });
      onSaved({
        alreadyExists: result.alreadyExists,
        calendarFailed: result.calendar?.failed ?? 0,
        vignetteCheck: result.vignetteCheck ?? "error",
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Грешка при подновяване на полицата.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
      title="Поднови полицата"
      description="Постоянните данни за клиента и автомобила се запазват от предходната полица."
      className="max-w-3xl"
    >
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 rounded-lg border bg-muted/20 p-3 text-sm sm:grid-cols-2">
          <div><span className="text-muted-foreground">Клиент:</span> {clientPhone}</div>
          <div><span className="text-muted-foreground">Автомобил:</span> {vehicle?.registrationNumber ?? "Няма данни"}</div>
          <div><span className="text-muted-foreground">Предходна полица:</span> №{policy.policyNumber}</div>
          <div><span className="text-muted-foreground">Валута:</span> {policy.currency}</div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="renewal-policy-number">Номер на новата полица</Label>
            <Input id="renewal-policy-number" value={form.policyNumber} onChange={(event) => updateForm("policyNumber", event.target.value)} required maxLength={200} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="renewal-total">Обща стойност ({policy.currency})</Label>
            <Input id="renewal-total" type="number" min="0.01" step="0.01" value={form.totalAmount} onChange={(event) => updateForm("totalAmount", event.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="renewal-start">Начало на валидност</Label>
            <Input id="renewal-start" type="date" value={form.startDate} onChange={(event) => updateForm("startDate", event.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="renewal-end">Край на валидност</Label>
            <Input id="renewal-end" type="date" value={form.endDate} onChange={(event) => updateForm("endDate", event.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="renewal-count">Брой вноски</Label>
            <Input id="renewal-count" type="number" min="1" max="24" step="1" value={form.installmentCount} onChange={(event) => updateForm("installmentCount", event.target.value)} required />
          </div>
        </div>

        <div className="space-y-2">
          <h3 className="text-sm font-medium">Падежи и стойности</h3>
          {plan.map((item, index) => (
            <div key={item.sequence} className="grid grid-cols-[auto_1fr_1fr] items-center gap-2">
              <span className="text-sm text-muted-foreground">{item.sequence}/{item.totalCount}</span>
              <Input aria-label={`Падеж на вноска ${item.sequence}`} type="date" value={item.dueDate} onChange={(event) => updatePlan(index, "dueDate", event.target.value)} required />
              <Input aria-label={`Стойност на вноска ${item.sequence}`} type="number" min="0.01" step="0.01" value={item.amount.toFixed(2)} onChange={(event) => updatePlan(index, "amount", event.target.value)} required />
            </div>
          ))}
          <p className={`text-xs ${Math.abs(sumInstallments(plan) - Number(form.totalAmount)) > 0.001 ? "text-destructive" : "text-muted-foreground"}`}>
            Сбор: {sumInstallments(plan).toFixed(2)} / {Number(form.totalAmount || 0).toFixed(2)} {policy.currency}
          </p>
        </div>

        <div className="flex flex-col-reverse justify-end gap-2 sm:flex-row">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Отказ</Button>
          <Button type="submit" disabled={saving || !plan.length}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            Създай нова полица
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function ClientPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const searchParams = useSearchParams();
  const installmentTarget = searchParams.get("installment");
  const policyTarget = searchParams.get("policy");
  const vehicleTarget = searchParams.get("vehicle");
  const targetSection = searchParams.get("section");
  const targetElements = useRef(new Map<string, HTMLElement>());
  const processedDeepLink = useRef<string | null>(null);

  const [data, setData] =
    useState<Dossier | null>(null);
  const [highlightedTarget, setHighlightedTarget] = useState<string | null>(null);
  const [closeTarget, setCloseTarget] = useState<{ id: string; label: string } | null>(null);
  const [closeReason, setCloseReason] = useState("");
  const [statusSaving, setStatusSaving] = useState(false);
  const [vignetteCheckingId, setVignetteCheckingId] = useState<string | null>(null);
  const [renewalPolicy, setRenewalPolicy] = useState<PolicyDetails | null>(null);

  const load = useCallback(
    () =>
      apiFetch<Dossier>(
        `/api/clients/${id}`,
      )
        .then(setData)
        .catch((e) =>
          toast.error(
            e instanceof Error
              ? e.message
              : "Грешка при зареждане",
          ),
        ),
    [id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!data) return;
    const targetKey = installmentTarget
      ? `installment:${installmentTarget}`
      : policyTarget
        ? `policy:${policyTarget}`
        : vehicleTarget && (targetSection === "gtp" || targetSection === "vignette")
          ? `vehicle:${targetSection}:${vehicleTarget}`
          : null;
    if (!targetKey || processedDeepLink.current === targetKey) return;

    processedDeepLink.current = targetKey;
    const recordExists = installmentTarget
      ? data.installments.some((installment) => installment.id === installmentTarget)
      : policyTarget
        ? data.policies.some((policy) => policy.id === policyTarget)
        : vehicleTarget
          ? data.vehicles.some((vehicle) => vehicle.id === vehicleTarget)
          : false;

    if (!recordExists) {
      toast.info("Записът вече не е наличен. Отворено е досието на клиента.");
      return;
    }

    const element = targetElements.current.get(targetKey);
    if (!element) {
      toast.info("Неуспешно позициониране към записа. Отворено е досието на клиента.");
      return;
    }

    setHighlightedTarget(targetKey);
    requestAnimationFrame(() => element.scrollIntoView({ behavior: "smooth", block: "center" }));
    const timeout = window.setTimeout(() => setHighlightedTarget(null), 3000);
    return () => window.clearTimeout(timeout);
  }, [data, installmentTarget, policyTarget, targetSection, vehicleTarget]);

  async function updateVehicle(
    vehicleId: string,
    patch: Partial<VehicleDetails>,
    successMessage: string,
  ) {
    try {
      await apiFetch(
        `/api/vehicles/${vehicleId}`,
        {
          method: "PATCH",
          body: JSON.stringify(patch),
        },
      );

      toast.success(successMessage);

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка при редакция",
      );
    }
  }

  async function editGtp(
    vehicle: VehicleDetails,
  ) {
    const startDate = window.prompt(
      "Начална дата на ГТП (YYYY-MM-DD)",
      vehicle.gtpStartDate ?? "",
    );

    if (startDate === null) {
      return;
    }

    const endDate = window.prompt(
      "Крайна дата на ГТП (YYYY-MM-DD)",
      vehicle.gtpEndDate ?? "",
    );

    if (endDate === null) {
      return;
    }

    if (
      !isIsoDate(startDate) ||
      !isIsoDate(endDate)
    ) {
      toast.error(
        "Датите трябва да бъдат във формат YYYY-MM-DD.",
      );

      return;
    }

    if (startDate > endDate) {
      toast.error(
        "Началната дата не може да бъде след крайната.",
      );

      return;
    }

    await updateVehicle(
      vehicle.id,
      {
        gtpStartDate: startDate,
        gtpEndDate: endDate,
      },
      "Данните за ГТП са обновени.",
    );
  }

  async function editVignette(
    vehicle: VehicleDetails,
  ) {
    const startDate = window.prompt(
      "Начална дата на винетката (YYYY-MM-DD)",
      vehicle.vignetteStartDate ?? "",
    );

    if (startDate === null) {
      return;
    }

    const endDate = window.prompt(
      "Крайна дата на винетката (YYYY-MM-DD)",
      vehicle.vignetteEndDate ?? "",
    );

    if (endDate === null) {
      return;
    }

    if (
      !isIsoDate(startDate) ||
      !isIsoDate(endDate)
    ) {
      toast.error(
        "Датите трябва да бъдат във формат YYYY-MM-DD.",
      );

      return;
    }

    if (startDate > endDate) {
      toast.error(
        "Началната дата не може да бъде след крайната.",
      );

      return;
    }

    await updateVehicle(
      vehicle.id,
      {
        vignetteStartDate: startDate,
        vignetteEndDate: endDate,
      },
      "Данните за винетката са обновени.",
    );
  }

  async function editRegistrationCertificate(
    vehicle: VehicleDetails,
  ) {
    const value = window.prompt(
      "Номер на СРМПС",
      vehicle.registrationCertificateNumber ??
        "",
    );

    if (value === null) {
      return;
    }

    const registrationCertificateNumber =
      value.trim();

    await updateVehicle(
      vehicle.id,
      {
        registrationCertificateNumber,
      },
      "Номерът на СРМПС е обновен.",
    );
  }

  async function editPolicyNumber(
    policyId: string,
    currentPolicyNumber: string,
  ) {
    const value = window.prompt(
      "Нов номер на полицата",
      currentPolicyNumber,
    );

    if (value === null) {
      return;
    }

    const policyNumber = value.trim();

    if (!policyNumber) {
      toast.error(
        "Номерът на полицата не може да бъде празен.",
      );

      return;
    }

    if (
      policyNumber === currentPolicyNumber
    ) {
      return;
    }

    try {
      await apiFetch(
        `/api/policies/${policyId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            policyNumber,
          }),
        },
      );

      toast.success(
        "Номерът на полицата е променен.",
      );

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка при редакция на полицата.",
      );
    }
  }

  async function setPaid(
    installmentId: string,
    paid: boolean,
  ) {
    if (statusSaving) return;
    setStatusSaving(true);
    try {
      const result = await apiFetch<{ calendarSyncStatus: "synced" | "error" }>(
        `/api/installments/${installmentId}/payment`,
        {
          method: "PATCH",
          body: JSON.stringify({
            paid,
          }),
        },
      );

      if (result.calendarSyncStatus === "error") {
        toast.warning("Статусът е запазен, но Google Calendar не се синхронизира.");
      } else {
        toast.success(
          paid
            ? "Вноската е отбелязана като платена."
            : "Плащането е отменено.",
        );
      }

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка",
      );
    } finally {
      setStatusSaving(false);
    }
  }

  async function closeInstallment() {
    if (statusSaving) return;
    if (!closeTarget || !closeReason.trim()) {
      toast.error("Въведете причина за приключване на вноската.");
      return;
    }

    setStatusSaving(true);
    try {
      const result = await apiFetch<{ calendarSyncStatus: "synced" | "error" }>(
        `/api/installments/${closeTarget.id}/payment`,
        {
          method: "PATCH",
          body: JSON.stringify({ action: "close", reason: closeReason.trim() }),
        },
      );
      if (result.calendarSyncStatus === "error") {
        toast.warning("Вноската е приключена, но календарът не се синхронизира.");
      } else {
        toast.success("Вноската е приключена. Напомнянията са спрени.");
      }
      setCloseTarget(null);
      setCloseReason("");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Грешка при приключване на вноската.");
    } finally {
      setStatusSaving(false);
    }
  }

  async function reopenInstallment(installmentId: string) {
    if (statusSaving) return;
    setStatusSaving(true);
    try {
      const result = await apiFetch<{ calendarSyncStatus: "synced" | "error" }>(
        `/api/installments/${installmentId}/payment`,
        {
          method: "PATCH",
          body: JSON.stringify({ action: "reopen" }),
        },
      );
      if (result.calendarSyncStatus === "error") {
        toast.warning("Статусът е възстановен, но Google Calendar не се синхронизира.");
      } else {
        toast.success("Вноската е възстановена като предстояща.");
      }
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Грешка при възстановяване на вноската.");
    } finally {
      setStatusSaving(false);
    }
  }

  async function refreshVignette(vehicleId: string) {
    setVignetteCheckingId(vehicleId);
    try {
      const result = await apiFetch<{ vignette: { status: "active" | "no_active" } }>(
        `/api/vehicles/${vehicleId}/vignette`,
        { method: "POST" },
      );
      toast.success(result.vignette.status === "active" ? "Винетката е проверена." : "Няма активна винетка.");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Техническа грешка при проверка на винетката.");
    } finally {
      setVignetteCheckingId(null);
    }
  }

  async function sync(
    installmentId: string,
  ) {
    try {
      await apiFetch(
        `/api/google/sync/${installmentId}`,
        {
          method: "POST",
        },
      );

      toast.success(
        "Календарът е обновен.",
      );

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка при синхронизация",
      );
    }
  }

  async function editDueDate(
    installmentId: string,
    current: string,
  ) {
    const dueDate = window.prompt(
      "Нова дата на падежа (YYYY-MM-DD)",
      current,
    );

    if (
      !dueDate ||
      dueDate === current
    ) {
      return;
    }

    if (!isIsoDate(dueDate)) {
      toast.error(
        "Датата трябва да бъде във формат YYYY-MM-DD.",
      );

      return;
    }

    try {
      await apiFetch(
        `/api/installments/${installmentId}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            dueDate,
          }),
        },
      );

      toast.success(
        "Падежът е променен и календарът е обновен.",
      );

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка при редакция",
      );
    }
  }

  async function editPhone() {
    if (!data) {
      return;
    }

    const phone = window.prompt(
      "Нов телефонен номер",
      data.client.phone,
    );

    if (
      !phone ||
      phone === data.client.phone
    ) {
      return;
    }

    try {
      await apiFetch(
        `/api/clients/${id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            phone,
          }),
        },
      );

      toast.success(
        "Телефонът е променен без да се губи историята.",
      );

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка при редакция",
      );
    }
  }

  async function editEmail() {
    if (!data) {
      return;
    }

    const email = window.prompt(
      "Email на клиента (остави празно за премахване)",
      data.client.email ?? "",
    );

    if (
      email === null ||
      email ===
        (data.client.email ?? "")
    ) {
      return;
    }

    try {
      await apiFetch(
        `/api/clients/${id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            email,
          }),
        },
      );

      toast.success(
        "Email адресът е обновен.",
      );

      await load();
    } catch (e) {
      toast.error(
        e instanceof Error
          ? e.message
          : "Грешка при редакция",
      );
    }
  }

  const today = todayInSofia();

  return (
    <Protected>
      <AppShell>
        <div className="space-y-6 pb-20 lg:pb-0">
          {/* CLIENT HEADER */}

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">
                Досие на клиента
              </h1>

              <p className="text-sm text-muted-foreground">
                {data
                  ? `${data.client.phone} · ${
                      data.client.email ??
                      "Няма email"
                    }`
                  : "Зареждане…"}
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={editPhone}
                disabled={!data}
              >
                <Pencil className="size-4" />
                Редактирай телефон
              </Button>

              <Button
                variant="outline"
                onClick={editEmail}
                disabled={!data}
              >
                <Pencil className="size-4" />
                Редактирай email
              </Button>
            </div>
          </div>

          {/* SUMMARY */}

          <div className="grid gap-4 md:grid-cols-3">
            <Card>
              <CardHeader>
                <CardDescription>
                  Автомобили
                </CardDescription>

                <CardTitle className="text-3xl">
                  {data?.vehicles.length ??
                    "—"}
                </CardTitle>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader>
                <CardDescription>
                  Полици
                </CardDescription>

                <CardTitle className="text-3xl">
                  {data?.policies.length ??
                    "—"}
                </CardTitle>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader>
                <CardDescription>
                  Неплатени вноски
                </CardDescription>

                <CardTitle className="text-3xl">
                  {data?.installments.filter(
                    (x) =>
                      x.paymentStatus ===
                      "pending",
                  ).length ?? "—"}
                </CardTitle>
              </CardHeader>
            </Card>
          </div>

          {/* POLICIES */}

          {(data?.policies ?? []).map(
            (policy, policyIndex) => {
              const vehicle =
                data?.vehicles.find(
                  (v) =>
                    v.id ===
                    policy.vehicleId,
                );

              const installments =
                data?.installments.filter(
                  (i) =>
                    i.policyId ===
                    policy.id,
                ) ?? [];

              const paid = installments
                .filter(
                  (i) =>
                    i.paymentStatus ===
                    "paid",
                )
                .reduce(
                  (sum, installment) =>
                    sum +
                    installment.amount,
                  0,
                );
              const closed = installments
                .filter((installment) =>
                  installment.paymentStatus === "closed" ||
                  installment.paymentStatus === "expired",
                )
                .reduce((sum, installment) => sum + installment.amount, 0);
              const activeObligation = installments
                .filter((installment) => installment.paymentStatus === "pending")
                .reduce((sum, installment) => sum + installment.amount, 0);

              const gtpStatus =
                expiryStatus(
                  vehicle?.gtpEndDate,
                  "Валидно",
                  "Изтекло",
                );

              const vignetteStatus =
                expiryStatus(
                  vehicle?.vignetteEndDate,
                  "Валидна",
                  "Изтекла",
                );

              return (
                <Fragment key={policy.id}>
                {policyIndex === 1 && (
                  <div className="pt-3">
                    <h2 className="text-lg font-semibold">История на полиците</h2>
                    <p className="text-sm text-muted-foreground">Предходни полици и плащанията към тях.</p>
                  </div>
                )}
                <Card
                  ref={(element) => {
                    const targetKey = `policy:${policy.id}`;
                    if (element) targetElements.current.set(targetKey, element);
                    else targetElements.current.delete(targetKey);
                  }}
                  className={highlightedTarget === `policy:${policy.id}` ? "bg-blue-50 ring-2 ring-blue-500 transition-colors dark:bg-blue-950/30" : ""}
                >
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        {/* POLICY NUMBER + EDIT */}

                        <div className="flex flex-wrap items-center gap-1.5">
                          <CardTitle>
                            Полица №
                            {
                              policy.policyNumber
                            }
                          </CardTitle>
                          {policyIndex === 0 && (
                            <Badge variant="success">Актуална</Badge>
                          )}

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 shrink-0"
                            onClick={() =>
                              void editPolicyNumber(
                                policy.id,
                                policy.policyNumber,
                              )
                            }
                            aria-label="Редактирай номер на полицата"
                            title="Редактирай номер на полицата"
                          >
                            <Pencil className="size-3.5" />
                          </Button>

                          {policyIndex === 0 && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="ml-1"
                              onClick={() => setRenewalPolicy(policy)}
                            >
                              <FilePlus2 className="size-4" />
                              Поднови полицата
                            </Button>
                          )}
                        </div>

                        <CardDescription>
                          {
                            vehicle?.registrationNumber
                          }{" "}
                          · {policy.startDate} –{" "}
                          {policy.endDate}
                        </CardDescription>
                      </div>

                      <div className="text-right text-sm">
                        <div>
                          Общо:{" "}
                          <strong>
                            {policy.totalAmount.toFixed(2)}{" "}
                            {policy.currency}
                          </strong>
                        </div>
                        <div>
                          Платено:{" "}
                          <strong>
                            {paid.toFixed(2)}{" "}
                            {
                              policy.currency
                            }
                          </strong>
                        </div>

                        <div className="text-muted-foreground">
                          Активно задължение:{" "}
                          {activeObligation.toFixed(2)}{" "}
                          {policy.currency}
                        </div>
                        <div className="text-muted-foreground">
                          Приключени (не са получени):{" "}
                          {closed.toFixed(2)}{" "}
                          {policy.currency}
                        </div>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent>
                    {/* VEHICLE INFO */}

                    <div className="mb-5 grid gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-3">
                      {/* ГТП */}

                      <div
                        ref={(element) => {
                          const targetKey = `vehicle:gtp:${vehicle?.id ?? ""}`;
                          if (element && vehicle) targetElements.current.set(targetKey, element);
                          else if (vehicle) targetElements.current.delete(targetKey);
                        }}
                        className={`rounded-xl border bg-background p-3 transition-colors ${vehicle && highlightedTarget === `vehicle:gtp:${vehicle.id}` ? "bg-blue-50 ring-2 ring-blue-500 dark:bg-blue-950/30" : ""}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-muted-foreground">
                            ГТП
                          </p>

                          <div className="flex items-center">
                            <Button
                              asChild
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              aria-label="Провери ГТП в официалния портал"
                              title="Провери ГТП"
                            >
                              <a
                                href="https://public-eis.rta.government.bg/public-vehicle-check/vin-check?lang=bg"
                                target="_blank"
                                rel="noreferrer"
                              >
                                <ExternalLink className="size-3.5" />
                              </a>
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              disabled={!vehicle}
                              onClick={() => vehicle && void editGtp(vehicle)}
                              aria-label="Редактирай ГТП"
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          </div>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                          <span>
                            {datePeriod(
                              vehicle?.gtpStartDate,
                              vehicle?.gtpEndDate,
                            )}
                          </span>

                          {gtpStatus && (
                            <Badge
                              variant={
                                gtpStatus.variant
                              }
                            >
                              {
                                gtpStatus.label
                              }
                            </Badge>
                          )}
                        </div>
                      </div>

                      {/* ВИНЕТКА */}

                      <div
                        ref={(element) => {
                          const targetKey = `vehicle:vignette:${vehicle?.id ?? ""}`;
                          if (element && vehicle) targetElements.current.set(targetKey, element);
                          else if (vehicle) targetElements.current.delete(targetKey);
                        }}
                        className={`rounded-xl border bg-background p-3 transition-colors ${vehicle && highlightedTarget === `vehicle:vignette:${vehicle.id}` ? "bg-blue-50 ring-2 ring-blue-500 dark:bg-blue-950/30" : ""}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-muted-foreground">
                            Винетка
                          </p>

                          <div className="flex items-center">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              disabled={!vehicle || vignetteCheckingId === vehicle.id}
                              onClick={() => vehicle && void refreshVignette(vehicle.id)}
                              aria-label="Обнови винетката от BGTOLL"
                              title="Обнови от BGTOLL"
                            >
                              {vehicle && vignetteCheckingId === vehicle.id
                                ? <Loader2 className="size-3.5 animate-spin" />
                                : <RefreshCw className="size-3.5" />}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              disabled={!vehicle}
                              onClick={() => vehicle && void editVignette(vehicle)}
                              aria-label="Редактирай винетка"
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          </div>
                        </div>

                        <div className="mt-1 space-y-1 text-sm">
                          <p>
                            {formatVignetteDate(vehicle?.vignetteValidityDateFrom ?? vehicle?.vignetteStartDate)}
                            {" – "}
                            {formatVignetteDate(vehicle?.vignetteValidityDateTo ?? vehicle?.vignetteEndDate)}
                          </p>
                          <p className="text-muted-foreground">
                            Стойност: {vehicle?.vignettePrice !== undefined
                              ? `${vehicle.vignettePrice.toFixed(2)} ${vehicle.vignetteCurrency ?? ""}`
                              : "Няма данни"}
                          </p>
                          <p className="text-muted-foreground">
                            Номер: {vehicle?.vignetteNumber || "Няма данни"}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge
                              variant={
                                vehicle?.vignetteCheckStatus === "active"
                                  ? "success"
                                  : vehicle?.vignetteCheckStatus === "no_active"
                                    ? "outline"
                                    : vignetteStatus?.variant ?? "outline"
                              }
                            >
                              {vehicle?.vignetteStatus ||
                                (vehicle?.vignetteCheckStatus === "no_active"
                                  ? "Няма активна винетка"
                                  : vignetteStatus?.label ?? "Не е проверявана")}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              Проверена: {formatVignetteDate(vehicle?.vignetteCheckedAt)}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* СРМПС */}

                      <div className="rounded-xl border bg-background p-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-muted-foreground">
                            СРМПС
                          </p>

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            disabled={
                              !vehicle
                            }
                            onClick={() => {
                              if (
                                vehicle
                              ) {
                                void editRegistrationCertificate(
                                  vehicle,
                                );
                              }
                            }}
                            aria-label="Редактирай СРМПС"
                          >
                            <Pencil className="size-3.5" />
                          </Button>
                        </div>

                        <p className="mt-1 text-sm">
                          {vehicle?.registrationCertificateNumber ||
                            "Няма данни"}
                        </p>
                      </div>
                    </div>

                    {/* INSTALLMENTS */}

                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>
                            Вноска
                          </TableHead>

                          <TableHead>
                            Падеж
                          </TableHead>

                          <TableHead>
                            Сума
                          </TableHead>

                          <TableHead>
                            Статус
                          </TableHead>

                          <TableHead>
                            Календар
                          </TableHead>

                          <TableHead className="text-right">
                            Действие
                          </TableHead>
                        </TableRow>
                      </TableHeader>

                      <TableBody>
                        {installments.map(
                          (installment) => {
                            const overdue =
                              installment.paymentStatus ===
                                "pending" &&
                              installment.dueDate <
                                today;

                            return (
                              <TableRow
                                key={
                                  installment.id
                                }
                                ref={(element) => {
                                  const targetKey = `installment:${installment.id}`;
                                  if (element) targetElements.current.set(targetKey, element);
                                  else targetElements.current.delete(targetKey);
                                }}
                                className={highlightedTarget === `installment:${installment.id}` ? "bg-blue-50 ring-2 ring-inset ring-blue-500 transition-colors dark:bg-blue-950/30" : ""}
                              >
                                <TableCell>
                                  {
                                    installment.sequence
                                  }
                                  /
                                  {
                                    installment.totalCount
                                  }
                                </TableCell>

                                <TableCell>
                                  <div className="flex items-center gap-1">
                                    <span>
                                      {
                                        installment.dueDate
                                      }
                                    </span>

                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      onClick={() =>
                                        void editDueDate(
                                          installment.id,
                                          installment.dueDate,
                                        )
                                      }
                                      aria-label="Редактирай падеж"
                                    >
                                      <Pencil className="size-3.5" />
                                    </Button>
                                  </div>
                                </TableCell>

                                <TableCell>
                                  {installment.amount.toFixed(
                                    2,
                                  )}{" "}
                                  {
                                    installment.currency
                                  }
                                </TableCell>

                                <TableCell>
                                  {installment.paymentStatus === "paid" ? (
                                    <Badge variant="success">Платена</Badge>
                                  ) : installment.paymentStatus === "closed" ? (
                                    <Badge variant="outline" title={installment.closeReason ?? undefined}>Ръчно приключена</Badge>
                                  ) : installment.paymentStatus === "expired" ? (
                                    <Badge variant="outline">Изтекла след 15 дни</Badge>
                                  ) : overdue ? (
                                    <Badge variant="danger">Просрочена</Badge>
                                  ) : (
                                    <Badge variant="warning">Предстояща</Badge>
                                  )}
                                </TableCell>

                                <TableCell>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      void sync(
                                        installment.id,
                                      )
                                    }
                                  >
                                    <CalendarSync className="size-4" />

                                    {installment.calendarSyncStatus ===
                                    "synced"
                                      ? "Синхронизирана"
                                      : "Синхронизирай"}
                                  </Button>
                                </TableCell>

                                <TableCell className="text-right">
                                  <div className="flex justify-end gap-1">
                                  {installment.paymentStatus === "paid" ? (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={statusSaving}
                                      onClick={() =>
                                        void setPaid(
                                          installment.id,
                                          false,
                                        )
                                      }
                                    >
                                      <RotateCcw className="size-4" />
                                      Отмени
                                    </Button>
                                  ) : installment.paymentStatus === "pending" ? (
                                    <>
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={statusSaving}
                                      onClick={() =>
                                        void setPaid(
                                          installment.id,
                                          true,
                                        )
                                      }
                                    >
                                      <CheckCircle2 className="size-4" />
                                      Платена
                                    </Button>
                                    <Button
                                      type="button"
                                      size="icon"
                                      variant="destructive"
                                      className="size-8"
                                      disabled={statusSaving}
                                      aria-label="Приключи вноската"
                                      title="Приключи вноската"
                                      onClick={() => {
                                        setCloseReason("");
                                        setCloseTarget({
                                          id: installment.id,
                                          label: `${installment.sequence}/${installment.totalCount} · ${installment.amount.toFixed(2)} ${installment.currency}`,
                                        });
                                      }}
                                    >
                                      <X className="size-4" />
                                    </Button>
                                    </>
                                  ) : (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={statusSaving}
                                      onClick={() => void reopenInstallment(installment.id)}
                                    >
                                      <RotateCcw className="size-4" />
                                      Възстанови
                                    </Button>
                                  )}
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          },
                        )}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
                </Fragment>
              );
            },
          )}

          {/* AUDIT LOG */}

          <Card>
            <CardHeader>
              <CardTitle>
                История на действията
              </CardTitle>
            </CardHeader>

            <CardContent className="space-y-2">
              {(data?.auditLogs ?? [])
                .length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Няма история.
                </p>
              ) : (
                data!.auditLogs.map(
                  (log) => (
                    <div
                      key={log.id}
                      className="flex justify-between gap-4 rounded-xl border p-3 text-sm"
                    >
                      <div>
                        <strong>
                          {log.action}
                        </strong>

                        <div className="text-muted-foreground">
                          {
                            log.entityType
                          }{" "}
                          ·{" "}
                          {log.actorEmail ??
                            "служител"}
                        </div>
                      </div>

                      <span className="whitespace-nowrap text-muted-foreground">
                        {String(
                          log.createdAt,
                        )
                          .replace(
                            "T",
                            " ",
                          )
                          .slice(0, 16)}
                      </span>
                    </div>
                  ),
                )
              )}
            </CardContent>
          </Card>

          <Dialog
            open={closeTarget !== null}
            onOpenChange={(open) => {
              if (!open && !statusSaving) setCloseTarget(null);
            }}
            title="Приключване на вноска"
            description="Вноската няма да се отчита като получено плащане и бъдещите напомняния ще бъдат спрени."
            className="max-w-lg"
          >
            {closeTarget && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void closeInstallment();
                }}
                className="space-y-4"
              >
                <p className="rounded-lg border bg-muted/20 p-3 text-sm">
                  Вноска {closeTarget.label}
                </p>
                <div className="space-y-1.5">
                  <Label htmlFor="installment-close-reason">Причина</Label>
                  <textarea
                    id="installment-close-reason"
                    value={closeReason}
                    onChange={(event) => setCloseReason(event.target.value)}
                    maxLength={500}
                    required
                    rows={3}
                    placeholder="Например: платена в друг клон"
                    className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus:ring-2 focus:ring-ring"
                  />
                </div>
                <div className="flex flex-col-reverse justify-end gap-2 sm:flex-row">
                  <Button type="button" variant="outline" onClick={() => setCloseTarget(null)} disabled={statusSaving}>
                    Отказ
                  </Button>
                  <Button type="submit" variant="destructive" disabled={statusSaving || !closeReason.trim()}>
                    {statusSaving && <Loader2 className="size-4 animate-spin" />}
                    Потвърди приключването
                  </Button>
                </div>
              </form>
            )}
          </Dialog>

          {renewalPolicy && (
            <RenewalDialog
              key={renewalPolicy.id}
              policy={renewalPolicy}
              vehicle={data?.vehicles.find((item) => item.id === renewalPolicy.vehicleId)}
              clientPhone={data?.client.phone ?? ""}
              onClose={() => setRenewalPolicy(null)}
              onSaved={(result) => {
                if (result.alreadyExists) {
                  toast.info("Това подновяване вече е създадено.");
                } else {
                  toast.success("Новата полица и вноски са създадени.");
                  if (result.calendarFailed) {
                    toast.warning(`${result.calendarFailed} календарни събития чакат повторен опит.`);
                  }
                  if (result.vignetteCheck === "no_active") {
                    toast.info("При проверката не е намерена активна винетка.");
                  } else if (result.vignetteCheck === "error") {
                    toast.warning("Полицата е създадена, но BGTOLL не беше достъпен.");
                  }
                }
                setRenewalPolicy(null);
                void load();
              }}
            />
          )}
        </div>
      </AppShell>
    </Protected>
  );
}