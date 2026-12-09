import { NextRequest } from "next/server";

import { requireEmployee } from "@/lib/auth-server";
import { checkAndSaveVignette, vignetteCheckErrorResponse } from "@/lib/bgtoll";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const employee = await requireEmployee(request);
    const { id } = await params;
    const vignette = await checkAndSaveVignette(id, employee);
    return Response.json({ ok: true, vignette });
  } catch (error) {
    const response = vignetteCheckErrorResponse(error);
    if (response) return response;
    console.error("BGTOLL vignette check failed:", error);
    return Response.json({ error: "Техническа грешка при проверка на винетката." }, { status: 502 });
  }
}
