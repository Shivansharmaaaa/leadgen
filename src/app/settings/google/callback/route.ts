import type { NextRequest } from "next/server";
import { calendarReturn } from "@/app/settings/calendar-return";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /settings/google/callback: Google sends the owner back here. */
export const GET = (req: NextRequest) => calendarReturn("google", req);
