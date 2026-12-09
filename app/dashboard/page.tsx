"use client";

import { Suspense, useEffect, useState, type KeyboardEvent, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CalendarClock,
  FileClock,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Phone,
  Car,
  Check,
  ChevronRight,
  X,
  Ticket,
} from "lucide-react";

import { toast } from "sonner";
import { AppShell } from "@/components/app-shell";
import { Protected } from "@/components/protected";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { apiFetch } from "@/lib/api-client";

// TYPES

type Row = {
  id: string;
  clientId: string;
  vehicleId: string;
  policyId: string;
  installmentId: string;
  dueDate: string;
  amount: number;
  currency: string;
  sequence: number;
  totalCount: number;
  clientPhone: string;
  registrationNumber: string;
  policyNumber: string;
};

type Expiring = {
  id: string;
  clientId: string;
  vehicleId: string;
  policyId: string;
  endDate: string;
  policyNumber: string;
  registrationNumber: string;
  clientPhone: string;
};

type ExpiringVehicle = {
  id: string;
  clientId: string;
  vehicleId: string;
  endDate: string;
  registrationNumber: string;
  clientPhone: string;
};

type DashboardData = {
  upcoming: Row[];
  overdue: Row[];
  expiring: Expiring[];
  expiringGtp: ExpiringVehicle[];
  expiringVignettes: ExpiringVehicle[];
};

type DashboardStatus =
  | "all"
  | "overdue"
  | "upcoming"
  | "expiring"
  | "gtp"
  | "vignettes";

type ExpiryJobResult = {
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
  errors: Array<{
    installmentId: string;
    category: "database" | "calendar";
    message: string;
  }>;
};

type CalendarRetryJobResult = {
  checked: number;
  synced: number;
  skipped: number;
  databaseErrors: number;
  calendarSuccess: number;
  calendarSkipped: number;
  calendarErrors: number;
  errorCount: number;
  errors: Array<{
    installmentId: string;
    category: "database" | "calendar";
    message: string;
  }>;
};

// PHONE CONTACT

function PhoneContact({
  phone,
}: {
  phone?: string | null;
}) {
  const displayPhone = phone?.trim();

  if (!displayPhone) {
    return (
      <span className="text-muted-foreground">
        —
      </span>
    );
  }

  const normalizedPhone = displayPhone.replace(
    /[^\d+]/g,
    "",
  );

  if (!/\d/.test(normalizedPhone)) {
    return (
      <span className="text-muted-foreground">
        {displayPhone}
      </span>
    );
  }

  return (
    <a
      href={`tel:${normalizedPhone}`}
      className="
        inline-flex items-center gap-1.5
        whitespace-nowrap
        text-sm font-medium text-blue-600
        transition-colors
        hover:text-blue-800
        hover:underline
        dark:text-blue-400
        dark:hover:text-blue-300
      "
      onClick={(event) => event.stopPropagation()}
      title={`Обади се на ${displayPhone}`}
    >
      <Phone className="size-3.5 shrink-0" />
      {displayPhone}
    </a>
  );
}

function dashboardRowHandlers(href: string, navigate: (href: string) => void) {
  const isInteractiveTarget = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(target.closest("a, button, input, select, textarea, [role='button']"));

  return {
    tabIndex: 0,
    role: "link" as const,
    onClick: (event: MouseEvent<HTMLTableRowElement>) => {
      if (!isInteractiveTarget(event.target)) navigate(href);
    },
    onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => {
      if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      navigate(href);
    },
    "aria-label": "Отвори досието на клиента",
    className: "cursor-pointer transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500",
  };
}

// KPI CARD

type KpiCardProps = {
  label: string;
  value: number | string;
  icon: typeof CalendarClock;
  active: boolean;
  onClick: () => void;
  color?: string;
};

function KpiCard({
  label,
  value,
  icon: Icon,
  active,
  onClick,
  color = "text-muted-foreground",
}: KpiCardProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={
        active
          ? "Натисни отново за всички записи"
          : `Филтрирай: ${label}`
      }
      className={`
        group relative h-full min-w-0 w-full
        rounded-xl border p-4 text-left
        transition-all duration-200
        focus-visible:outline-none
        focus-visible:ring-2
        focus-visible:ring-blue-500
        focus-visible:ring-offset-2
        ${
          active
            ? `
              border-blue-500
              bg-blue-50
              ring-1 ring-blue-500
              dark:bg-blue-950/30
            `
            : `
              border-border
              bg-card
              hover:border-blue-300
              hover:bg-muted/40
              hover:shadow-sm
            `
        }
      `}
    >
      <div className="flex items-start justify-between gap-2">
        <Icon
          className={`
            size-5 shrink-0
            ${active ? "text-blue-600" : color}
          `}
        />

        {active && (
          <span
            className="
              flex size-5 shrink-0
              items-center justify-center
              rounded-full
              bg-blue-600 text-white
            "
          >
            <Check className="size-3" />
          </span>
        )}
      </div>

      <p className="mt-4 text-xs font-medium text-muted-foreground sm:text-sm">
        {label}
      </p>

      <div
        className={`
          mt-1 text-3xl font-semibold
          tracking-tight tabular-nums
          ${
            active
              ? "text-blue-600 dark:text-blue-400"
              : "text-foreground"
          }
        `}
      >
        {value}
      </div>

      {active && (
        <p className="mt-2 text-[10px] font-medium text-blue-600 dark:text-blue-400">
          Натисни отново за всички
        </p>
      )}
    </button>
  );
}

// PAYMENT TABLE

function PaymentTable({
  rows,
  overdue = false,
  onNavigate,
}: {
  rows: Row[];
  overdue?: boolean;
  onNavigate: (href: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Падеж</TableHead>
            <TableHead>Автомобил</TableHead>
            <TableHead>Полица</TableHead>
            <TableHead>Телефон</TableHead>
            <TableHead>Вноска</TableHead>
            <TableHead className="text-right">
              Сума
            </TableHead>
            <TableHead className="w-8" />
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={7}
                className="py-8 text-center text-muted-foreground"
              >
                Няма записи.
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow
                key={row.id}
                {...dashboardRowHandlers(
                  `/clients/${encodeURIComponent(row.clientId)}?installment=${encodeURIComponent(row.installmentId)}`,
                  onNavigate,
                )}
              >
                <TableCell className="whitespace-nowrap">
                  <Badge
                    variant={
                      overdue ? "danger" : "warning"
                    }
                  >
                    {row.dueDate}
                  </Badge>
                </TableCell>

                <TableCell className="whitespace-nowrap font-medium">
                  {row.registrationNumber}
                </TableCell>

                <TableCell className="whitespace-nowrap">
                  {row.policyNumber}
                </TableCell>

                <TableCell>
                  <PhoneContact
                    phone={row.clientPhone}
                  />
                </TableCell>

                <TableCell className="whitespace-nowrap">
                  {row.sequence}/{row.totalCount}
                </TableCell>

                <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">
                  {row.amount.toFixed(2)}{" "}
                  {row.currency}
                </TableCell>
                <TableCell className="px-2 text-muted-foreground"><ChevronRight className="size-4" /></TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

// VEHICLE EXPIRY TABLE

function VehicleExpiryTable({
  rows,
  emptyText,
  section,
  onNavigate,
}: {
  rows: ExpiringVehicle[];
  emptyText: string;
  section: "gtp" | "vignette";
  onNavigate: (href: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Валидно до</TableHead>
            <TableHead>Автомобил</TableHead>
            <TableHead>Телефон</TableHead>
            <TableHead className="w-8" />
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={4}
                className="py-8 text-center text-muted-foreground"
              >
                {emptyText}
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow
                key={row.id}
                {...dashboardRowHandlers(
                  `/clients/${encodeURIComponent(row.clientId)}?vehicle=${encodeURIComponent(row.vehicleId)}&section=${section}`,
                  onNavigate,
                )}
              >
                <TableCell className="whitespace-nowrap">
                  <Badge variant="warning">
                    {row.endDate}
                  </Badge>
                </TableCell>

                <TableCell className="whitespace-nowrap font-medium">
                  {row.registrationNumber}
                </TableCell>

                <TableCell>
                  <PhoneContact
                    phone={row.clientPhone}
                  />
                </TableCell>
                <TableCell className="px-2 text-muted-foreground"><ChevronRight className="size-4" /></TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

// POLICY EXPIRY TABLE

function PolicyExpiryTable({
  rows,
  onNavigate,
}: {
  rows: Expiring[];
  onNavigate: (href: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Валидно до</TableHead>
            <TableHead>Автомобил</TableHead>
            <TableHead>Полица</TableHead>
            <TableHead>Телефон</TableHead>
            <TableHead className="w-8" />
          </TableRow>
        </TableHeader>

        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={5}
                className="py-8 text-center text-muted-foreground"
              >
                Няма записи.
              </TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow
                key={row.id}
                {...dashboardRowHandlers(
                  `/clients/${encodeURIComponent(row.clientId)}?policy=${encodeURIComponent(row.policyId)}`,
                  onNavigate,
                )}
              >
                <TableCell className="whitespace-nowrap">
                  <Badge variant="warning">
                    {row.endDate}
                  </Badge>
                </TableCell>

                <TableCell className="whitespace-nowrap font-medium">
                  {row.registrationNumber}
                </TableCell>

                <TableCell className="whitespace-nowrap">
                  {row.policyNumber}
                </TableCell>

                <TableCell>
                  <PhoneContact
                    phone={row.clientPhone}
                  />
                </TableCell>
                <TableCell className="px-2 text-muted-foreground"><ChevronRight className="size-4" /></TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  );
}

// DASHBOARD

const dashboardStatuses: DashboardStatus[] = [
  "all",
  "overdue",
  "upcoming",
  "expiring",
  "gtp",
  "vignettes",
];

function DashboardPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentSearch = searchParams.toString();
  const [data, setData] =
    useState<DashboardData | null>(null);

  const [search, setSearch] = useState("");
  const [days, setDays] = useState(() => {
    const value = searchParams.get("days") ?? "30";
    return ["7", "30", "60", "90"].includes(value) ? value : "30";
  });

  const [status, setStatus] = useState<DashboardStatus>(() => {
    const value = searchParams.get("status") as DashboardStatus | null;
    return value && dashboardStatuses.includes(value) ? value : "all";
  });

  const [loading, setLoading] = useState(true);

  const [expiryDialogOpen, setExpiryDialogOpen] =
    useState(false);

  const [expiryRunning, setExpiryRunning] =
    useState(false);

  const [expiryResult, setExpiryResult] =
    useState<ExpiryJobResult | null>(null);

  const [
    calendarRetryDialogOpen,
    setCalendarRetryDialogOpen,
  ] = useState(false);

  const [
    calendarRetryRunning,
    setCalendarRetryRunning,
  ] = useState(false);

  const [
    calendarRetryResult,
    setCalendarRetryResult,
  ] = useState<CalendarRetryJobResult | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(currentSearch);
    const requestedDays = params.get("days") ?? "30";
    const requestedStatus = params.get("status") as DashboardStatus | null;
    setDays(["7", "30", "60", "90"].includes(requestedDays) ? requestedDays : "30");
    setStatus(requestedStatus && dashboardStatuses.includes(requestedStatus) ? requestedStatus : "all");
  }, [currentSearch]);

  function updateDashboardUrl(nextDays: string, nextStatus: DashboardStatus) {
    const params = new URLSearchParams(currentSearch);
    params.set("days", nextDays);
    if (nextStatus === "all") params.delete("status");
    else params.set("status", nextStatus);
    router.replace(`/dashboard?${params.toString()}`, { scroll: false });
  }

  // KPI TOGGLE

  function toggleStatus(nextStatus: DashboardStatus) {
    const updatedStatus = status === nextStatus ? "all" : nextStatus;
    setStatus(updatedStatus);
    updateDashboardUrl(days, updatedStatus);
  }

  const navigateToClient = (href: string) => router.push(href);

  const statusLabels: Record<
    DashboardStatus,
    string
  > = {
    all: "Всички",
    upcoming: "Предстоящи плащания",
    overdue: "Просрочени вноски",
    expiring: "Изтичащи полици",
    gtp: "Изтичащи ГТП",
    vignettes: "Изтичащи винетки",
  };

  // PROCESS OVERDUE INSTALLMENTS

  async function processOverdueInstallments() {
    if (expiryRunning) return;

    setExpiryRunning(true);

    try {
      const result =
        await apiFetch<ExpiryJobResult>(
          "/api/installments/expire",
          {
            method: "POST",
            body: JSON.stringify({}),
          },
        );

      setExpiryResult(result);

      toast.success(
        `Обработката приключи: приключени ${result.expired}, грешки ${result.errorCount}.`,
      );

      try {
        const refreshed =
          await apiFetch<DashboardData>(
            `/api/dashboard?days=${days}`,
          );

        setData(refreshed);
      } catch (error) {
        console.error(
          "Dashboard refresh after installment expiry failed:",
          error,
        );

        toast.warning(
          "Вноските са обработени, но таблото не можа да се обнови.",
        );
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Обработката на вноските не бе успешна.",
      );
    } finally {
      setExpiryRunning(false);
    }
  }

  // RETRY GOOGLE CALENDAR

  async function retryCalendarSync() {
    if (calendarRetryRunning) return;

    setCalendarRetryRunning(true);

    try {
      const result =
        await apiFetch<CalendarRetryJobResult>(
          "/api/installments/calendar-retry",
          {
            method: "POST",
            body: JSON.stringify({}),
          },
        );

      setCalendarRetryResult(result);

      toast.success(
        `Повторната синхронизация приключи: ${result.synced} успешни, ${result.calendarErrors} Calendar грешки.`,
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Повторната синхронизация не бе успешна.",
      );
    } finally {
      setCalendarRetryRunning(false);
    }
  }

  // LOAD DASHBOARD
  // Нови заявки само при промяна на периода.

  useEffect(() => {
    let cancelled = false;

    async function loadDashboard() {
      setLoading(true);

      try {
        const result =
          await apiFetch<DashboardData>(
            `/api/dashboard?days=${days}`,
          );

        if (!cancelled) {
          setData(result);
        }
      } catch (error) {
        console.error("DASHBOARD ERROR:", error);

        if (!cancelled) {
          setData(null);

          toast.error(
            "Грешка при зареждане на работното табло.",
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadDashboard();

    return () => {
      cancelled = true;
    };
  }, [days]);

  return (
    <Protected>
      <AppShell>
        <div className="space-y-6 pb-20 lg:pb-0">

          {/* PAGE HEADER */}

          <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-center">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">
                Работно табло
              </h1>

              <p className="mt-1 text-sm text-muted-foreground">
                Падежи, просрочия и изтичащи полици
                на едно място.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setExpiryResult(null);
                  setExpiryDialogOpen(true);
                }}
              >
                <CalendarClock className="size-4" />
                Обработи просрочените вноски
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setCalendarRetryResult(null);
                  setCalendarRetryDialogOpen(true);
                }}
              >
                <RefreshCw className="size-4" />
                Повтори Calendar синхронизация
              </Button>

              <Button asChild>
                <Link href="/policies/new">
                  <Plus className="size-4" />
                  Нова полица
                </Link>
              </Button>
            </div>
          </div>

          {/* SEARCH */}

          <Card>
            <CardContent className="pt-6">
              <form
                action="/clients"
                className="flex gap-2"
              >
                <div className="relative min-w-0 flex-1">
                  <Search
                    className="
                      absolute left-3 top-1/2
                      size-4 -translate-y-1/2
                      text-muted-foreground
                    "
                  />

                  <Input
                    name="q"
                    value={search}
                    onChange={(e) =>
                      setSearch(e.target.value)
                    }
                    className="pl-9"
                    placeholder="Телефон, регистрационен номер или № полица"
                  />
                </div>

                <Button type="submit">
                  Търси
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* INTERACTIVE KPI CARDS */}

          <div
            className="
              grid grid-cols-2 gap-3
              sm:grid-cols-3
              xl:grid-cols-5
            "
          >
            <KpiCard
              label="Предстоящи"
              value={data?.upcoming.length ?? "—"}
              icon={CalendarClock}
              color="text-amber-500"
              active={status === "upcoming"}
              onClick={() =>
                toggleStatus("upcoming")
              }
            />

            <KpiCard
              label="Просрочени"
              value={data?.overdue.length ?? "—"}
              icon={AlertTriangle}
              color="text-red-500"
              active={status === "overdue"}
              onClick={() =>
                toggleStatus("overdue")
              }
            />

            <KpiCard
              label={`Полици до ${days} дни`}
              value={data?.expiring.length ?? "—"}
              icon={FileClock}
              color="text-blue-500"
              active={status === "expiring"}
              onClick={() =>
                toggleStatus("expiring")
              }
            />

            <KpiCard
              label="ГТП до 30 дни"
              value={data?.expiringGtp.length ?? "—"}
              icon={Car}
              color="text-orange-500"
              active={status === "gtp"}
              onClick={() => toggleStatus("gtp")}
            />

            <div className="col-span-2 sm:col-span-1">
              <KpiCard
                label="Винетки до 30 дни"
                value={
                  data?.expiringVignettes.length ??
                  "—"
                }
                icon={Ticket}
                color="text-violet-500"
                active={status === "vignettes"}
                onClick={() =>
                  toggleStatus("vignettes")
                }
              />
            </div>
          </div>

          {/* FILTERS */}

          <Card>
            <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end">

              {/* PERIOD */}

              <div className="space-y-1.5">
                <label
                  htmlFor="dashboard-period"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Период
                </label>

                <select
                  id="dashboard-period"
                  className="
                    h-10 w-full rounded-lg
                    border bg-background px-3
                    text-sm sm:w-32
                  "
                  value={days}
                  onChange={(e) =>
                    (() => {
                      setDays(e.target.value);
                      updateDashboardUrl(e.target.value, status);
                    })()
                  }
                >
                  <option value="7">7 дни</option>
                  <option value="30">30 дни</option>
                  <option value="60">60 дни</option>
                  <option value="90">90 дни</option>
                </select>
              </div>

              {/* STATUS */}

              <div className="space-y-1.5">
                <label
                  htmlFor="dashboard-status"
                  className="text-xs font-medium text-muted-foreground"
                >
                  Статус
                </label>

                <select
                  id="dashboard-status"
                  className="
                    h-10 w-full rounded-lg
                    border bg-background px-3
                    text-sm sm:min-w-48
                  "
                  value={status}
                  onChange={(e) =>
                    (() => {
                      const nextStatus = e.target.value as DashboardStatus;
                      setStatus(nextStatus);
                      updateDashboardUrl(days, nextStatus);
                    })()
                  }
                >
                  <option value="all">
                    Всички
                  </option>

                  <option value="overdue">
                    Просрочени
                  </option>

                  <option value="upcoming">
                    Предстоящи
                  </option>

                  <option value="expiring">
                    Изтичащи полици
                  </option>

                  <option value="gtp">
                    Изтичащи ГТП
                  </option>

                  <option value="vignettes">
                    Изтичащи винетки
                  </option>
                </select>
              </div>

              {/* ACTIVE FILTER */}

              {status !== "all" && (
                <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
                  <span
                    className="
                      inline-flex items-center
                      rounded-full
                      bg-blue-50 px-3 py-1.5
                      text-xs font-medium
                      text-blue-700
                      dark:bg-blue-950/40
                      dark:text-blue-400
                    "
                  >
                    {statusLabels[status]}
                  </span>

                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setStatus("all");
                      updateDashboardUrl(days, "all");
                    }}
                  >
                    <X className="size-3.5" />
                    Изчисти
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {/* LOADING STATE */}

          {loading && (
            <div
              className="
                flex items-center justify-center
                gap-2 rounded-xl border
                bg-card p-8
                text-sm text-muted-foreground
              "
            >
              <Loader2 className="size-4 animate-spin" />
              Зареждане на информацията...
            </div>
          )}

          {/* ERROR STATE */}

          {!loading && !data && (
            <Card>
              <CardContent className="py-8 text-center">
                <AlertTriangle className="mx-auto mb-3 size-6 text-muted-foreground" />

                <p className="text-sm font-medium">
                  Информацията не можа да бъде
                  заредена.
                </p>

                <p className="mt-1 text-xs text-muted-foreground">
                  Презареди страницата и опитай
                  отново.
                </p>
              </CardContent>
            </Card>
          )}

          {/* DASHBOARD TABLES */}

          {!loading && data && (
            <div className="space-y-5">

              {/* OVERDUE INSTALLMENTS */}

              {(status === "all" ||
                status === "overdue") && (
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2">
                        <AlertTriangle className="size-4 text-red-500" />
                        Просрочени вноски
                      </CardTitle>

                      <Badge variant="danger">
                        {data.overdue.length}
                      </Badge>
                    </div>

                    <CardDescription>
                      Неплатени вноски с изминал
                      падеж.
                    </CardDescription>
                  </CardHeader>

                  <CardContent>
                    <PaymentTable
                      rows={data.overdue}
                      overdue
                      onNavigate={navigateToClient}
                    />
                  </CardContent>
                </Card>
              )}

              {/* UPCOMING PAYMENTS */}

              {(status === "all" ||
                status === "upcoming") && (
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2">
                        <CalendarClock className="size-4 text-amber-500" />
                        Предстоящи плащания
                      </CardTitle>

                      <Badge variant="warning">
                        {data.upcoming.length}
                      </Badge>
                    </div>

                    <CardDescription>
                      Следващите {days} дни.
                    </CardDescription>
                  </CardHeader>

                  <CardContent>
                    <PaymentTable
                      rows={data.upcoming}
                      onNavigate={navigateToClient}
                    />
                  </CardContent>
                </Card>
              )}

              {/* EXPIRING POLICIES */}

              {(status === "all" ||
                status === "expiring") && (
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2">
                        <FileClock className="size-4 text-blue-500" />
                        Изтичащи полици
                      </CardTitle>

                      <Badge variant="warning">
                        {data.expiring.length}
                      </Badge>
                    </div>

                    <CardDescription>
                      Полици, които изтичат през
                      следващите {days} дни.
                    </CardDescription>
                  </CardHeader>

                  <CardContent>
                    <PolicyExpiryTable
                      rows={data.expiring}
                      onNavigate={navigateToClient}
                    />
                  </CardContent>
                </Card>
              )}

              {/* EXPIRING GTP */}

              {(status === "all" ||
                status === "gtp") && (
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2">
                        <Car className="size-4 text-orange-500" />
                        Изтичащи ГТП
                      </CardTitle>

                      <Badge variant="warning">
                        {data.expiringGtp.length}
                      </Badge>
                    </div>

                    <CardDescription>
                      ГТП, които изтичат през
                      следващите 30 дни.
                    </CardDescription>
                  </CardHeader>

                  <CardContent>
                    <VehicleExpiryTable
                      rows={data.expiringGtp}
                      emptyText="Няма изтичащи ГТП."
                      section="gtp"
                      onNavigate={navigateToClient}
                    />
                  </CardContent>
                </Card>
              )}

              {/* EXPIRING VIGNETTES */}

              {(status === "all" ||
                status === "vignettes") && (
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="flex items-center gap-2">
                        <Ticket className="size-4 text-violet-500" />
                        Изтичащи винетки
                      </CardTitle>

                      <Badge variant="warning">
                        {
                          data.expiringVignettes
                            .length
                        }
                      </Badge>
                    </div>

                    <CardDescription>
                      Винетки, които изтичат през
                      следващите 30 дни.
                    </CardDescription>
                  </CardHeader>

                  <CardContent>
                    <VehicleExpiryTable
                      rows={data.expiringVignettes}
                      emptyText="Няма изтичащи винетки."
                      section="vignette"
                      onNavigate={navigateToClient}
                    />
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </div>

        {/* EXPIRY PROCESSING DIALOG */}

        <Dialog
          open={expiryDialogOpen}
          onOpenChange={(open) => {
            if (!expiryRunning) {
              setExpiryDialogOpen(open);
            }
          }}
          title={
            expiryResult
              ? "Резултат от обработката"
              : "Обработи просрочените вноски"
          }
          description={
            expiryResult
              ? `Падежи до ${expiryResult.cutoff} включително.`
              : "Ще бъдат приключени неплатени вноски с падеж преди поне 15 календарни дни. Действието ще бъде записано в историята."
          }
          className="max-w-lg"
        >
          {expiryResult ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-3 text-sm">

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Проверени
                  </dt>
                  <dd className="text-lg font-semibold">
                    {expiryResult.checked}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Приключени
                  </dt>
                  <dd className="text-lg font-semibold text-green-600">
                    {expiryResult.expired}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Пропуснати
                  </dt>
                  <dd className="text-lg font-semibold">
                    {expiryResult.skipped}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Грешки в базата
                  </dt>
                  <dd className="text-lg font-semibold">
                    {expiryResult.databaseErrors}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Успешни Calendar операции
                  </dt>
                  <dd className="text-lg font-semibold">
                    {expiryResult.calendarSuccess}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Пропуснати Calendar операции
                  </dt>
                  <dd className="text-lg font-semibold">
                    {expiryResult.calendarSkipped}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Calendar грешки
                  </dt>
                  <dd className="text-lg font-semibold">
                    {expiryResult.calendarErrors}
                  </dd>
                </div>
              </dl>

              {expiryResult.errors.length > 0 && (
                <ul
                  className="
                    max-h-32 space-y-1
                    overflow-y-auto rounded-lg
                    border p-3 text-xs
                    text-muted-foreground
                  "
                >
                  {expiryResult.errors.map(
                    (error) => (
                      <li
                        key={`${error.installmentId}:${error.message}`}
                      >
                        {error.installmentId}:{" "}
                        {error.message}
                      </li>
                    ),
                  )}
                </ul>
              )}

              <div className="flex justify-end">
                <Button
                  type="button"
                  onClick={() =>
                    setExpiryDialogOpen(false)
                  }
                >
                  Затвори
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col-reverse justify-end gap-2 sm:flex-row">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setExpiryDialogOpen(false)
                }
                disabled={expiryRunning}
              >
                Отказ
              </Button>

              <Button
                type="button"
                variant="destructive"
                onClick={() =>
                  void processOverdueInstallments()
                }
                disabled={expiryRunning}
              >
                {expiryRunning && (
                  <Loader2 className="size-4 animate-spin" />
                )}

                Потвърди обработката
              </Button>
            </div>
          )}
        </Dialog>

        {/* CALENDAR RETRY DIALOG */}

        <Dialog
          open={calendarRetryDialogOpen}
          onOpenChange={(open) => {
            if (!calendarRetryRunning) {
              setCalendarRetryDialogOpen(open);
            }
          }}
          title={
            calendarRetryResult
              ? "Резултат от Calendar синхронизацията"
              : "Повтори Calendar синхронизация"
          }
          description={
            calendarRetryResult
              ? "Повторно обработени са приключени вноски с предишна грешка в Google Calendar."
              : "Ще бъдат проверени само приключени вноски с записано календарно събитие и неуспешен статус. Повторението не променя статуса на вноската."
          }
          className="max-w-lg"
        >
          {calendarRetryResult ? (
            <div className="space-y-3">
              <dl className="grid grid-cols-2 gap-3 text-sm">

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Проверени
                  </dt>
                  <dd className="text-lg font-semibold">
                    {calendarRetryResult.checked}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Синхронизирани
                  </dt>
                  <dd className="text-lg font-semibold text-green-600">
                    {calendarRetryResult.synced}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Пропуснати
                  </dt>
                  <dd className="text-lg font-semibold">
                    {calendarRetryResult.skipped}
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Грешки в базата
                  </dt>
                  <dd className="text-lg font-semibold">
                    {
                      calendarRetryResult.databaseErrors
                    }
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Успешни Calendar операции
                  </dt>
                  <dd className="text-lg font-semibold">
                    {
                      calendarRetryResult.calendarSuccess
                    }
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Пропуснати Calendar операции
                  </dt>
                  <dd className="text-lg font-semibold">
                    {
                      calendarRetryResult.calendarSkipped
                    }
                  </dd>
                </div>

                <div className="rounded-lg border p-3">
                  <dt className="text-muted-foreground">
                    Calendar грешки
                  </dt>
                  <dd className="text-lg font-semibold">
                    {
                      calendarRetryResult.calendarErrors
                    }
                  </dd>
                </div>
              </dl>

              {calendarRetryResult.errors.length >
                0 && (
                <ul
                  className="
                    max-h-32 space-y-1
                    overflow-y-auto rounded-lg
                    border p-3 text-xs
                    text-muted-foreground
                  "
                >
                  {calendarRetryResult.errors.map(
                    (error) => (
                      <li
                        key={`${error.installmentId}:${error.message}`}
                      >
                        {error.installmentId}:{" "}
                        {error.message}
                      </li>
                    ),
                  )}
                </ul>
              )}

              <div className="flex justify-end">
                <Button
                  type="button"
                  onClick={() =>
                    setCalendarRetryDialogOpen(false)
                  }
                >
                  Затвори
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col-reverse justify-end gap-2 sm:flex-row">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setCalendarRetryDialogOpen(false)
                }
                disabled={calendarRetryRunning}
              >
                Отказ
              </Button>

              <Button
                type="button"
                onClick={() =>
                  void retryCalendarSync()
                }
                disabled={calendarRetryRunning}
              >
                {calendarRetryRunning && (
                  <Loader2 className="size-4 animate-spin" />
                )}

                Потвърди повторната синхронизация
              </Button>
            </div>
          )}
        </Dialog>
      </AppShell>
    </Protected>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-muted-foreground">Зареждане на работното табло...</div>}>
      <DashboardPageContent />
    </Suspense>
  );
}