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
  supabaseRpc,
} from "../_shared/backend.ts";
import {
  pesapalAccessToken,
  pesapalRequest,
} from "../_shared/pesapal.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return preflightResponse(request);
  }
  if (request.method !== "POST") return methodNotAllowed(request);
  if (!isAllowedOrigin(request)) return jsonResponse(request, { error: "Origin is not allowed." }, 403);

  let txRef: string | null = null;
  try {
    const body = await readJson(request);
    const invoiceNumber = requiredText(body.invoice_number, "Invoice number", 40, 3);
    const email = emailAddress(body.email, "Parent/guardian email");
    const paymentResult = await supabaseRpc("begin_fee_payment", {
      p_invoice_number: invoiceNumber,
      p_email: email,
    });
    const payment = Array.isArray(paymentResult) ? paymentResult[0] : paymentResult;
    if (!payment || typeof payment !== "object") {
      throw new Error("Unable to create a fee payment.");
    }
    const record = payment as Record<string, unknown>;
    if (typeof record.tx_ref !== "string" || typeof record.payment_id !== "string" || typeof record.learner_name !== "string") {
      throw new Error("Unable to create a fee payment.");
    }
    txRef = record.tx_ref;
    const amount = Number(record.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0 || !txRef || record.currency !== "UGX") {
      throw new Error("The invoice has an invalid payment amount or currency.");
    }

    const notificationId = Deno.env.get("PESAPAL_IPN_ID");
    const appUrl = Deno.env.get("APP_URL");
    if (!notificationId || !appUrl) {
      throw new Error("Payment service is not configured.");
    }
    const callbackUrl = new URL("fees.html", appUrl.endsWith("/") ? appUrl : `${appUrl}/`).toString();
    const token = await pesapalAccessToken();
    const gatewayResult = await pesapalRequest("Transactions/SubmitOrderRequest", token, {
      method: "POST",
      body: JSON.stringify({
        id: txRef,
        currency: "UGX",
        amount,
        description: `School fees invoice ${invoiceNumber}`.slice(0, 100),
        callback_url: callbackUrl,
        cancellation_url: callbackUrl,
        notification_id: notificationId,
        billing_address: {
          email_address: email,
          country_code: "UG",
          first_name: String(record.learner_name).slice(0, 50),
        },
      }),
    });
    if (typeof gatewayResult.redirect_url !== "string") {
      throw new Error("Pesapal could not initialize checkout.");
    }
    const checkoutUrl = new URL(gatewayResult.redirect_url);
    const allowedHostname = Deno.env.get("PESAPAL_ENV") === "live"
      ? "pay.pesapal.com"
      : "cybqa.pesapal.com";
    if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== allowedHostname) {
      throw new Error("Pesapal returned an invalid checkout link.");
    }
    return jsonResponse(request, { checkoutUrl: checkoutUrl.toString() }, 200);
  } catch (error) {
    if (txRef) {
      try {
        await supabaseRpc("fail_fee_payment", { p_tx_ref: txRef });
      } catch (failureError) {
        console.error("Could not mark failed checkout:", safeErrorMessage(failureError));
      }
    }
    const message = safeErrorMessage(error);
    console.error("Fee checkout initialization failed:", message);
    const unavailableInvoice = message.includes("Invoice not found or unavailable");
    const inProgress = message.includes("already being processed");
    const clientError = message.startsWith("Request") || message.includes("is required") || message.includes("characters") || message.includes("email");
    const status = unavailableInvoice || inProgress || clientError ? 400 : 502;
    const responseMessage = unavailableInvoice
      ? "Invoice not found or unavailable. Check the invoice number and guardian email with the school."
      : inProgress
      ? "A payment for this invoice is already being processed. Please wait for confirmation before trying again."
      : clientError
      ? message
      : "Secure checkout could not be started. Please try again or contact the school.";
    return jsonResponse(request, { error: responseMessage }, status);
  }
});
