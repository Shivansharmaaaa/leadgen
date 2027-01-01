import { allow } from "@/server/features/webchat";
import { demoRequestSchema, notifyDemoRequest, saveDemoRequest } from "@/server/features/demo-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Saved requests per IP per hour. Counted after validation, so fixing a typo costs nothing. */
const PER_IP = 5;

/**
 * POST /api/demo-request, from the form on the home page. JSON from the script;
 * a plain form post (sent before the script has loaded) gets a redirect back.
 */
export async function POST(req: Request) {
  const isForm = !req.headers.get("content-type")?.includes("application/json");
  const answer = (outcome: "sent" | "invalid" | "busy" | "failed", status: number, data: object) => isForm
    ? new Response(null, { status: 303, headers: { location: `/?demo=${outcome}#demo` } })
    : Response.json(data, { status, headers: { "cache-control": "no-store" } });

  let body: Record<string, unknown>;
  try {
    body = isForm ? Object.fromEntries(await req.formData()) : await req.json();
  } catch {
    return answer("invalid", 400, { error: "That didn't come through properly. Please try again." });
  }

  // Honeypot: hidden from people. Look successful, so a bot doesn't adapt.
  if (body?.fax_number) return answer("sent", 200, { ok: true });

  const parsed = demoRequestSchema.safeParse(body);
  if (!parsed.success) {
    return answer("invalid", 400, {
      error: "Please check the details below.",
      fields: Object.fromEntries(Object.entries(parsed.error.flatten().fieldErrors).map(([k, v]) => [k, v?.[0]])),
    });
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  if (!allow(`demo:${ip}`, PER_IP)) {
    return answer("busy", 429, { error: "We've already had several requests from your connection. Please try again in an hour." });
  }

  try {
    await saveDemoRequest(parsed.data);
  } catch (err) {
    console.error("demo request not saved", err);
    return answer("failed", 500, { error: "Sorry, we couldn't save your request. Nothing was sent. Please try again." });
  }
  // Not awaited: it is already saved, and a slow mail server shouldn't hold up the page.
  void notifyDemoRequest(parsed.data)
    .then((r) => { if (!r.sent && r.reason !== "email not configured") console.error("demo request email failed", r.reason); })
    .catch((err) => console.error("demo request email failed", err));
  return answer("sent", 200, { ok: true });
}
