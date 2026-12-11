import {
  safeErrorMessage,
  supabaseRequest,
  supabaseRpc,
} from "../_shared/backend.ts";
import {
  pesapalAccessToken,
  pesapalRequest,
} from "../_shared/pesapal.ts";

Deno.serve(async (request: Request) => {
  if (request.method !== "GET") {
    return new Response("Method not allowed.", { status: 405 });
  }

  const params = new URL(request.url).searchParams;
  const trackingId = params.get("OrderTrackingId");
  const merchantReference = params.get("OrderMerchantReference");
  const notificationType = params.get("OrderNotificationType") ?? "IPNCHANGE";
  if (!trackingId || !merchantReference) {
    return ipnResponse(notificationType, trackingId ?? "", merchantReference ?? "", 500, 400);
  }

  try {
    const token = await pesapalAccessToken();
    const statusResult = await pesapalRequest(
      `Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(trackingId)}`,
      token,
    );
    if (statusResult.merchant_reference !== merchantReference) {
      throw new Error("Pesapal merchant reference does not match.");
    }

    const query = new URLSearchParams({
      select: "amount,currency,status",
      tx_ref: `eq.${merchantReference}`,
      limit: "1",
    });
    const payments = await supabaseRequest(`fee_payments?${query.toString()}`);
    if (!Array.isArray(payments) || payments.length !== 1) {
      throw new Error("Payment reference not found.");
    }
    const payment = payments[0] as Record<string, unknown>;
    const amount = Number(statusResult.amount);
    const currency = statusResult.currency;
    if (!Number.isSafeInteger(amount) || Number(payment.amount) !== amount || payment.currency !== currency || currency !== "UGX") {
      throw new Error("Verified payment amount does not match the invoice.");
    }

    const statusCode = Number(statusResult.status_code);
    if (statusCode === 1 && String(statusResult.payment_status_description).toUpperCase() === "COMPLETED") {
      const result = await supabaseRpc("confirm_fee_payment", {
        p_tx_ref: merchantReference,
        p_provider_transaction_id: trackingId,
        p_amount: amount,
        p_currency: currency,
      });
      if (result !== "paid" && result !== "overpaid") {
        throw new Error("Payment confirmation returned an unexpected result.");
      }
    } else if (statusCode === 2) {
      await supabaseRpc("fail_fee_payment", { p_tx_ref: merchantReference });
    } else if (statusCode === 3) {
      await supabaseRpc("reverse_fee_payment", {
        p_tx_ref: merchantReference,
        p_provider_transaction_id: trackingId,
        p_amount: amount,
        p_currency: currency,
      });
    } else {
      throw new Error("Pesapal payment is not in a final state.");
    }

    return ipnResponse(notificationType, trackingId, merchantReference, 200);
  } catch (error) {
    console.error("Pesapal IPN processing failed:", safeErrorMessage(error));
    return ipnResponse(notificationType, trackingId, merchantReference, 500, 500);
  }
});

function ipnResponse(
  notificationType: string,
  trackingId: string,
  merchantReference: string,
  status: number,
  httpStatus = 200,
): Response {
  return new Response(JSON.stringify({
    orderNotificationType: notificationType,
    orderTrackingId: trackingId,
    orderMerchantReference: merchantReference,
    status,
  }), {
    status: httpStatus,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
