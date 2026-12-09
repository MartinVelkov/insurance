const dryRun = process.argv.includes("--dry-run");
const endpoint = process.env.INSTALLMENT_EXPIRY_ENDPOINT
  ?? "http://localhost:3000/api/cron/expire-installments";
const secret = process.env.INSTALLMENT_EXPIRY_CRON_SECRET;

if (!secret) {
  console.error("Липсва INSTALLMENT_EXPIRY_CRON_SECRET. Задайте го в .env.local.");
  process.exitCode = 1;
} else {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ dryRun }),
      signal: AbortSignal.timeout(300_000),
    });
    const result = await response.json();

    if (!response.ok) {
      console.error(`Задачата върна HTTP ${response.status}:`, result);
      process.exitCode = 1;
    } else {
      console.log(dryRun ? "DRY RUN — без промени в базата данни" : "Обработката завърши");
      console.log(
        `Проверени: ${result.checked}; приключени: ${result.expired}; пропуснати: ${result.skipped}`,
      );
      console.log(
        `Грешки в базата: ${result.databaseErrors}; успешни Calendar операции: ${result.calendarSuccess}; пропуснати Calendar операции: ${result.calendarSkipped}; Calendar грешки: ${result.calendarErrors}`,
      );
      for (const candidate of result.candidates ?? []) {
        console.log(`${candidate.id} | падеж ${candidate.dueDate} | ${candidate.amount.toFixed(2)} ${candidate.currency}`);
      }
      for (const error of result.errors ?? []) {
        console.error(`[${error.category}] ${error.installmentId}: ${error.message}`);
      }
    }
  } catch (error) {
    console.error(
      "Неуспешна връзка с backend endpoint. Стартирайте приложението и проверете INSTALLMENT_EXPIRY_ENDPOINT.",
      error,
    );
    process.exitCode = 1;
  }
}
