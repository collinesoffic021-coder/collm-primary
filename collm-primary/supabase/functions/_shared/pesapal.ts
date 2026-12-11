export function pesapalApiBaseUrl(): string {
  const environment = Deno.env.get("PESAPAL_ENV") ?? "sandbox";
  if (environment === "sandbox") return "https://cybqa.pesapal.com/pesapalv3/api";
  if (environment === "live") return "https://pay.pesapal.com/v3/api";
  throw new Error("PESAPAL_ENV must be sandbox or live.");
}

export async function pesapalAccessToken(): Promise<string> {
  const consumerKey = Deno.env.get("PESAPAL_CONSUMER_KEY");
  const consumerSecret = Deno.env.get("PESAPAL_CONSUMER_SECRET");
  if (!consumerKey || !consumerSecret) {
    throw new Error("Pesapal credentials are not configured.");
  }

  const response = await fetch(`${pesapalApiBaseUrl()}/Auth/RequestToken`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      consumer_key: consumerKey,
      consumer_secret: consumerSecret,
    }),
  });
  const result = await response.json();
  if (!response.ok || String(result.status) !== "200" || typeof result.token !== "string") {
    throw new Error("Pesapal authentication failed.");
  }
  return result.token;
}

export async function pesapalRequest(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body) headers.set("Content-Type", "application/json");

  const response = await fetch(`${pesapalApiBaseUrl()}/${path}`, {
    ...init,
    headers,
  });
  const result = await response.json();
  if (!response.ok || !result || typeof result !== "object" || Array.isArray(result)) {
    throw new Error(`Pesapal request failed (${response.status}).`);
  }
  return result as Record<string, unknown>;
}
