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

const allowedClasses = new Set([
  "Baby Class", "Middle Class", "Top Class",
  "Primary 1", "Primary 2", "Primary 3", "Primary 4",
  "Primary 5", "Primary 6", "Primary 7",
]);

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return preflightResponse(request);
  }
  if (request.method !== "POST") return methodNotAllowed(request);
  if (!isAllowedOrigin(request)) return jsonResponse(request, { error: "Origin is not allowed." }, 403);

  try {
    const body = await readJson(request);
    const learnerName = requiredText(body.learner_name, "Learner name", 120, 2);
    const dateOfBirth = requiredText(body.date_of_birth, "Date of birth", 10);
    const parsedDate = new Date(`${dateOfBirth}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== dateOfBirth || dateOfBirth > new Date().toISOString().slice(0, 10)) {
      return jsonResponse(request, { error: "Enter a valid date of birth that is not in the future." }, 400);
    }
    const classApplied = requiredText(body.class_applied, "Class", 30);
    if (!allowedClasses.has(classApplied)) {
      return jsonResponse(request, { error: "Select a valid class." }, 400);
    }
    const guardianName = requiredText(body.guardian_name, "Parent/guardian name", 120, 2);
    const phone = requiredText(body.phone, "Phone number", 30, 5);
    const guardianEmail = emailAddress(body.guardian_email, "Email address", true);
    const additionalInformation = body.additional_information === undefined || body.additional_information === ""
      ? ""
      : requiredText(body.additional_information, "Additional information", 2000, 0);
    if (body.consent !== true && body.consent !== "true") {
      return jsonResponse(request, { error: "Please confirm the application information is accurate." }, 400);
    }

    await supabaseRequest("admissions", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        learner_name: learnerName,
        date_of_birth: dateOfBirth,
        class_applied: classApplied,
        guardian_name: guardianName,
        phone,
        guardian_email: guardianEmail,
        additional_information: additionalInformation,
      }),
    });
    return jsonResponse(request, { ok: true }, 201);
  } catch (error) {
    console.error("Admission submission failed:", safeErrorMessage(error));
    const message = safeErrorMessage(error);
    const clientError = message.startsWith("Request") || message.includes("is required") || message.includes("characters") || message.includes("email");
    return jsonResponse(request, { error: clientError ? message : "The application could not be submitted. Please try again or contact the school." }, clientError ? 400 : 500);
  }
});
