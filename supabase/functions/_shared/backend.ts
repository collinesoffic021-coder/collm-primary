export function corsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get("origin");
  const allowedOrigin = Deno.env.get("APP_ORIGIN") ?? "";
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (origin && origin === allowedOrigin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

export function preflightResponse(request: Request): Response {
  return new Response("ok", { headers: corsHeaders(request) });
}

export function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || origin === Deno.env.get("APP_ORIGIN");
}

export function jsonResponse(request: Request, body: unknown, status = 200): Response {
  const headers = new Headers(corsHeaders(request));
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), {
    status,
    headers,
  });
}

export function methodNotAllowed(request: Request): Response {
  return jsonResponse(request, { error: "Method not allowed." }, 405);
}

export async function readJson(request: Request, maxBytes = 8192): Promise<Record<string, unknown>> {
  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).length > maxBytes) {
    throw new Error("Request is too large.");
  }
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Request must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

export function requiredText(value: unknown, field: string, maxLength: number, minLength = 1): string {
  if (typeof value !== "string") {
    throw new Error(`${field} is required.`);
  }
  const normalized = value.trim();
  if (normalized.length < minLength || normalized.length > maxLength) {
    throw new Error(`${field} must be between ${minLength} and ${maxLength} characters.`);
  }
  return normalized;
}

export function emailAddress(value: unknown, field: string, optional = false): string | null {
  if (optional && (value === undefined || value === null || value === "")) {
    return null;
  }
  const email = requiredText(value, field, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(`${field} must be a valid email address.`);
  }
  return email;
}

export function supabaseHeaders(): HeadersInit {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
  }
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
}

export async function supabaseRequest(path: string, init: RequestInit = {}): Promise<unknown> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!supabaseUrl) {
    throw new Error("SUPABASE_URL is not configured.");
  }
  const headers = new Headers(supabaseHeaders());
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/rest/v1/${path}`, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const responseText = await response.text();
    let safeMessage = "";
    try {
      const errorBody = JSON.parse(responseText);
      if (errorBody.message === "Invoice not found or unavailable" || errorBody.message === "A payment for this invoice is already being processed") {
        safeMessage = `: ${errorBody.message}`;
      }
    } catch {
      safeMessage = "";
    }
    throw new Error(`Supabase request failed (${response.status})${safeMessage}.`);
  }
  const responseText = await response.text();
  return responseText ? JSON.parse(responseText) : null;
}

export async function supabaseRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  return supabaseRequest(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
}

export function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The request could not be completed.";
}
