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

type TeacherProfile = {
  user_id: string;
  teacher_code: string;
  full_name: string;
  email: string;
  whatsapp_number: string;
  role: "class_teacher" | "subject_teacher";
  class_name: string | null;
  whatsapp_delivery_status: string;
};

function serviceHeaders(): HeadersInit {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not configured.");
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
}

async function adminAuthRequest(path: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!supabaseUrl) throw new Error("SUPABASE_URL is not configured.");
  const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/${path}`, {
    method,
    headers: serviceHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let result: Record<string, unknown> = {};
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error("The account service returned an unreadable response.");
    }
  }
  if (!response.ok) {
    const message = typeof result.msg === "string" ? result.msg
      : typeof result.message === "string" ? result.message
      : "The account service could not complete the request.";
    throw new Error(message);
  }
  return result;
}

async function requireAdmin(request: Request): Promise<string> {
  const authorization = request.headers.get("authorization");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  if (!authorization || !supabaseUrl) throw new Error("Sign in with a school administrator account.");
  const headers = new Headers(serviceHeaders());
  headers.set("Authorization", authorization);
  const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/user`, { headers });
  if (!response.ok) throw new Error("Your session is invalid. Please sign in again.");
  const user = await response.json();
  if (typeof user.id !== "string") throw new Error("Your session is invalid. Please sign in again.");
  const admins = await supabaseRequest(
    `school_admins?select=user_id&user_id=eq.${encodeURIComponent(user.id)}`,
  );
  if (!Array.isArray(admins) || admins.length === 0) {
    throw new Error("Only a school administrator can manage teacher accounts.");
  }
  return user.id;
}

function normalizeWhatsappNumber(value: unknown): string {
  const number = requiredText(value, "WhatsApp number", 24);
  const normalized = number.replace(/[\s()-]/g, "");
  if (!/^\+[1-9][0-9]{6,14}$/.test(normalized)) {
    throw new Error("WhatsApp number must include its country code, for example +256700000000.");
  }
  return normalized;
}

function validateAssignments(value: unknown): Array<{ class_name: string; subject: string }> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 30) {
    throw new Error("Add at least one class and subject assignment.");
  }
  const assignments = value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error("Each subject assignment must include a class and subject.");
    }
    const assignment = entry as Record<string, unknown>;
    const className = requiredText(assignment.class_name, "Class", 30);
    if (!allowedClasses.has(className)) throw new Error("Select a valid class.");
    const subject = requiredText(assignment.subject, "Subject", 80, 2);
    return { class_name: className, subject };
  });
  const unique = new Set(assignments.map((item) => `${item.class_name}\u0000${item.subject.toLowerCase()}`));
  if (unique.size !== assignments.length) throw new Error("Remove duplicate class and subject assignments.");
  return assignments;
}

async function getTeacher(teacherId: string): Promise<TeacherProfile> {
  const rows = await supabaseRequest(
    `teacher_profiles?select=user_id,teacher_code,full_name,email,whatsapp_number,role,class_name,whatsapp_delivery_status&user_id=eq.${encodeURIComponent(teacherId)}`,
  );
  if (!Array.isArray(rows) || !rows[0]) throw new Error("Teacher account not found.");
  return rows[0] as TeacherProfile;
}

async function updateDelivery(
  teacherId: string,
  status: "sent" | "failed" | "not_configured",
  error?: string,
): Promise<void> {
  const response = await supabaseRequest(
    `teacher_profiles?user_id=eq.${encodeURIComponent(teacherId)}`,
    {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        whatsapp_delivery_status: status,
        whatsapp_sent_at: status === "sent" ? new Date().toISOString() : null,
        whatsapp_error: error ? error.slice(0, 500) : null,
      }),
    },
  );
  if (response !== null) throw new Error("Could not save WhatsApp delivery status.");
}

async function sendTeacherCode(teacher: TeacherProfile): Promise<{ status: string; error?: string }> {
  const accessToken = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  const phoneNumberId = Deno.env.get("WHATSAPP_PHONE_NUMBER_ID");
  const templateName = Deno.env.get("WHATSAPP_TEMPLATE_NAME");
  const language = Deno.env.get("WHATSAPP_TEMPLATE_LANGUAGE") || "en";
  const graphVersion = Deno.env.get("WHATSAPP_GRAPH_API_VERSION");
  if (!accessToken || !phoneNumberId || !templateName || !graphVersion) {
    try {
      await updateDelivery(teacher.user_id, "not_configured", "WhatsApp delivery secrets are not configured.");
    } catch (error) {
      console.error("Could not save unconfigured WhatsApp state:", safeErrorMessage(error));
      return { status: "unknown", error: "WhatsApp is not configured and delivery status could not be saved." };
    }
    return { status: "not_configured" };
  }
  if (!/^v\d+\.\d+$/.test(graphVersion)) {
    try {
      await updateDelivery(teacher.user_id, "not_configured", "WHATSAPP_GRAPH_API_VERSION must look like vNN.0.");
    } catch (error) {
      console.error("Could not save invalid WhatsApp version state:", safeErrorMessage(error));
      return { status: "unknown", error: "WhatsApp configuration is invalid and delivery status could not be saved." };
    }
    return { status: "not_configured" };
  }

  let messageId: string;
  try {
    const response = await fetch(`https://graph.facebook.com/${graphVersion}/${encodeURIComponent(phoneNumberId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: teacher.whatsapp_number.slice(1),
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components: [{
            type: "body",
            parameters: [{ type: "text", text: teacher.teacher_code }],
          }],
        },
      }),
    });
    const result = await response.json();
    const messages = result.messages;
    if (!response.ok || !Array.isArray(messages) || typeof messages[0]?.id !== "string") {
      const errorBody = result.error && typeof result.error === "object"
        ? result.error as Record<string, unknown>
        : {};
      const message = typeof errorBody.message === "string"
        ? errorBody.message
        : `WhatsApp delivery failed (${response.status}).`;
      throw new Error(message);
    }
    messageId = messages[0].id;
  } catch (error) {
    const message = safeErrorMessage(error);
    try {
      await updateDelivery(teacher.user_id, "failed", message);
      return { status: "failed", error: message };
    } catch (updateError) {
      console.error("Could not save failed WhatsApp delivery state:", safeErrorMessage(updateError));
      return { status: "unknown", error: "WhatsApp delivery failed and its status could not be saved." };
    }
  }

  try {
    await updateDelivery(teacher.user_id, "sent");
    console.info("Teacher staff ID message sent:", messageId);
    return { status: "sent" };
  } catch (error) {
    console.error("WhatsApp message may have sent but its delivery status could not be saved:", safeErrorMessage(error));
    return { status: "unknown", error: "WhatsApp may have sent the staff ID; check the Meta delivery log before retrying." };
  }
}

async function inviteTeacher(email: string, fullName: string): Promise<string> {
  const appUrl = Deno.env.get("APP_URL");
  if (!appUrl) throw new Error("APP_URL is not configured for teacher account invitations.");
  const redirect = new URL("teacher.html", appUrl.endsWith("/") ? appUrl : `${appUrl}/`).toString();
  const user = await adminAuthRequest(
    `invite?redirect_to=${encodeURIComponent(redirect)}`,
    "POST",
    { email, data: { full_name: fullName, account_type: "teacher" } },
  );
  if (typeof user.id !== "string") throw new Error("The account service did not return a teacher user ID.");
  return user.id;
}

async function deleteInvitedUser(userId: string): Promise<void> {
  await adminAuthRequest(`admin/users/${encodeURIComponent(userId)}`, "DELETE");
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return preflightResponse(request);
  if (request.method !== "POST") return methodNotAllowed(request);
  if (!isAllowedOrigin(request)) return jsonResponse(request, { error: "Origin is not allowed." }, 403);

  let adminId: string;
  try {
    adminId = await requireAdmin(request);
  } catch (error) {
    return jsonResponse(request, { error: safeErrorMessage(error) }, 403);
  }

  try {
    const body = await readJson(request);
    if (body.action === "resend") {
      const teacherId = requiredText(body.teacher_id, "Teacher", 36);
      const teacher = await getTeacher(teacherId);
      const delivery = await sendTeacherCode(teacher);
      return jsonResponse(request, {
        teacher_code: teacher.teacher_code,
        whatsapp_delivery_status: delivery.status,
        delivery_error: delivery.error,
      });
    }

    const fullName = requiredText(body.full_name, "Teacher name", 120, 2);
    const emailValue = emailAddress(body.email, "Teacher email");
    if (!emailValue) throw new Error("Teacher email is required.");
    const email = emailValue;
    const whatsappNumber = normalizeWhatsappNumber(body.whatsapp_number);
    if (body.whatsapp_consent !== true) {
      throw new Error("Confirm that the teacher agreed to receive their staff ID by WhatsApp.");
    }
    const role = body.role;
    if (role !== "class_teacher" && role !== "subject_teacher") {
      throw new Error("Select a valid teacher role.");
    }

    let className: string | null = null;
    let assignments: Array<{ class_name: string; subject: string }> = [];
    if (role === "class_teacher") {
      className = requiredText(body.class_name, "Class", 30);
      if (!allowedClasses.has(className)) throw new Error("Select a valid class.");
    } else {
      assignments = validateAssignments(body.assignments);
    }

    const userId = await inviteTeacher(email, fullName);
    let teacher: TeacherProfile;
    try {
      const profiles = await supabaseRequest("teacher_profiles", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: userId,
          full_name: fullName,
          email,
          whatsapp_number: whatsappNumber,
          whatsapp_consent_at: new Date().toISOString(),
          role,
          class_name: className,
        }),
      });
      if (!Array.isArray(profiles) || !profiles[0]) {
        throw new Error("Teacher profile creation did not return a record.");
      }
      teacher = profiles[0] as TeacherProfile;
      if (assignments.length) {
        await supabaseRequest("teacher_subject_assignments", {
          method: "POST",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify(assignments.map((assignment) => ({
            ...assignment,
            teacher_id: userId,
          }))),
        });
      }
    } catch (error) {
      try {
        await deleteInvitedUser(userId);
      } catch (cleanupError) {
        console.error("Could not remove incomplete teacher invitation:", safeErrorMessage(cleanupError));
      }
      throw error;
    }

    const delivery = await sendTeacherCode(teacher);
    console.info("Teacher registered by school admin:", adminId);
    return jsonResponse(request, {
      teacher_code: teacher.teacher_code,
      whatsapp_delivery_status: delivery.status,
      delivery_error: delivery.error,
    }, 201);
  } catch (error) {
    const message = safeErrorMessage(error);
    console.error("Teacher registration failed:", message);
    const clientError = message.startsWith("Request") || message.includes("is required")
      || message.includes("characters") || message.includes("valid") || message.includes("duplicate");
    return jsonResponse(request, {
      error: clientError ? message : "Teacher registration could not be completed. Check the email, assignments and school configuration.",
    }, clientError ? 400 : 500);
  }
});
