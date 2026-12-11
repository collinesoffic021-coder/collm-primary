import {
  emailAddress,
  isAllowedOrigin,
  jsonResponse,
  methodNotAllowed,
  preflightResponse,
  readJson,
  requiredText,
  safeErrorMessage,
  supabaseRequest,
} from "../_shared/backend.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return preflightResponse(request);
  }
  if (request.method !== "POST") return methodNotAllowed(request);
  if (!isAllowedOrigin(request)) return jsonResponse(request, { error: "Origin is not allowed." }, 403);

  try {
    const body = await readJson(request, 12000);
    const name = requiredText(body.name, "Name", 120, 2);
    const email = emailAddress(body.email, "Email address");
    const message = requiredText(body.message, "Message", 4000, 2);

    await supabaseRequest("contact_messages", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ name, email, message }),
    });
    return jsonResponse(request, { ok: true }, 201);
  } catch (error) {
    console.error("Contact message submission failed:", safeErrorMessage(error));
    const message = safeErrorMessage(error);
    const clientError = message.startsWith("Request") || message.includes("is required") || message.includes("characters") || message.includes("email");
    return jsonResponse(request, { error: clientError ? message : "Your message could not be sent. Please try again or contact the school." }, clientError ? 400 : 500);
  }
});
