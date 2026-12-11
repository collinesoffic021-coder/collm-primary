const config = window.COLLM_BURSAR_CONFIG || {};
const sessionKey = "collm-bursar-session";
const signedOut = document.getElementById("signed-out");
const app = document.getElementById("bursar-app");
const statusMessage = document.getElementById("app-message");
const authMessage = document.getElementById("auth-message");
const scheduleStatus = document.getElementById("schedule-status");
const categoryStatus = document.getElementById("category-status");
let activeScheduleId = null;
let categories = [];
let classFeeItems = [];

function setMessage(element, message, isError = false) {
  element.textContent = message;
  element.dataset.state = isError ? "error" : "success";
}

function backendUrl() {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw new Error("Bursar services are not configured. Contact the school administrator.");
  }
  return config.supabaseUrl.replace(/\/$/, "");
}

function savedSession() {
  try {
    return JSON.parse(localStorage.getItem(sessionKey) || "null");
  } catch {
    localStorage.removeItem(sessionKey);
    return null;
  }
}

function saveSession(session) {
  if (session) localStorage.setItem(sessionKey, JSON.stringify(session));
  else localStorage.removeItem(sessionKey);
}

async function responseJson(response) {
  const text = await response.text();
  let result = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error("The service returned an unreadable response.");
    }
  }
  if (!response.ok) {
    throw new Error(result && (result.msg || result.message || result.error_description || result.error)
      ? (result.msg || result.message || result.error_description || result.error)
      : "The request could not be completed.");
  }
  return result;
}

async function authRequest(path, body) {
  const response = await fetch(`${backendUrl()}/auth/v1/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: config.supabaseAnonKey,
    },
    body: JSON.stringify(body),
  });
  return responseJson(response);
}

async function currentSession() {
  let session = savedSession();
  if (!session || !session.access_token || !session.refresh_token) return null;
  if (session.expires_at && session.expires_at <= Math.floor(Date.now() / 1000) + 60) {
    try {
      const refreshed = await authRequest("token?grant_type=refresh_token", {
        refresh_token: session.refresh_token,
      });
      session = {
        ...refreshed,
        expires_at: refreshed.expires_at || Math.floor(Date.now() / 1000) + (refreshed.expires_in || 3600),
      };
      saveSession(session);
    } catch (error) {
      saveSession(null);
      throw error;
    }
  }
  if (!session.user) {
    const response = await fetch(`${backendUrl()}/auth/v1/user`, {
      headers: {
        apikey: config.supabaseAnonKey,
        Authorization: `Bearer ${session.access_token}`,
      },
    });
    session = { ...session, user: await responseJson(response) };
    saveSession(session);
  }
  return session;
}

async function apiRequest(path, options = {}) {
  const session = await currentSession();
  if (!session) throw new Error("Please sign in again.");
  const headers = {
    apikey: config.supabaseAnonKey,
    Authorization: `Bearer ${session.access_token}`,
    "Content-Type": "application/json",
  };
  if (options.body && options.method !== "GET") headers.Prefer = "return=representation";
  const response = await fetch(`${backendUrl()}/rest/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return responseJson(response);
}

async function verifyFeeAccess() {
  return Boolean(await apiRequest("rpc/can_manage_fees", {
    method: "POST",
    body: {},
  }));
}

function option(value, label) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

function formatAmount(amount) {
  return `UGX ${new Intl.NumberFormat().format(Number(amount))}`;
}

function categoryName(id) {
  const match = categories.find((category) => category.id === id);
  return match ? match.name : "Inactive category";
}

async function loadLookups() {
  const [classes, categoryRows] = await Promise.all([
    apiRequest("school_classes?select=class_name&order=class_name.asc"),
    apiRequest("fee_categories?select=id,code,name,active&order=name.asc"),
  ]);
  categories = categoryRows;
  const classSelect = document.getElementById("class-select");
  classSelect.replaceChildren(option("", "Choose a class"));
  classes.forEach((item) => classSelect.append(option(item.class_name, item.class_name)));
  document.getElementById("class-category").replaceChildren(
    option("", "Choose a category"),
    ...categories.filter((item) => item.active).map((item) => option(item.id, item.name)),
  );
}

async function openSchedule(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  setMessage(scheduleStatus, "Loading schedule...");
  try {
    const className = document.getElementById("class-select").value;
    const academicYear = Number(document.getElementById("year-input").value);
    const term = Number(document.getElementById("term-select").value);
    if (!className || !Number.isInteger(academicYear) || academicYear < 2000 || academicYear > 9999) {
      throw new Error("Choose a class and valid academic year.");
    }
    const filters = `class_name=eq.${encodeURIComponent(className)}&academic_year=eq.${academicYear}&term=eq.${term}`;
    let rows = await apiRequest(`class_fee_schedules?select=id,class_name,academic_year,term&${filters}`);
    if (!rows.length) {
      rows = await apiRequest("class_fee_schedules", {
        method: "POST",
        body: { class_name: className, academic_year: academicYear, term },
      });
    }
    activeScheduleId = rows[0].id;
    document.getElementById("schedule-workspace").hidden = false;
    setMessage(scheduleStatus, `${className} · ${academicYear} · Term ${term}`);
    await loadScheduleData();
  } catch (error) {
    setMessage(scheduleStatus, error.message, true);
  } finally {
    button.disabled = false;
  }
}

async function loadClassItems() {
  const items = await apiRequest(
    `class_fee_items?select=id,category_id,amount&schedule_id=eq.${encodeURIComponent(activeScheduleId)}&order=category_id.asc`,
  );
  classFeeItems = items;
  const tableBody = document.getElementById("class-items");
  tableBody.replaceChildren();
  if (!items.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 3;
    cell.textContent = "No class fees have been added to this schedule yet.";
    row.append(cell);
    tableBody.append(row);
    return;
  }
  items.forEach((item) => {
    const row = document.createElement("tr");
    const categoryCell = document.createElement("td");
    categoryCell.textContent = categoryName(item.category_id);
    const amountCell = document.createElement("td");
    const amountInput = document.createElement("input");
    amountInput.type = "number";
    amountInput.min = "1";
    amountInput.step = "1";
    amountInput.value = item.amount;
    amountInput.setAttribute("aria-label", `${categoryName(item.category_id)} amount in UGX`);
    amountCell.append(amountInput);
    const actionCell = document.createElement("td");
    actionCell.className = "actions";
    const saveButton = document.createElement("button");
    saveButton.type = "button";
    saveButton.className = "button secondary";
    saveButton.textContent = "Save";
    saveButton.addEventListener("click", async () => {
      const amount = Number(amountInput.value);
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        setMessage(statusMessage, "Enter a whole UGX amount greater than zero.", true);
        return;
      }
      saveButton.disabled = true;
      try {
        await apiRequest(`class_fee_items?id=eq.${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          body: { amount },
        });
        await loadScheduleData();
        setMessage(statusMessage, "Class fee updated.");
      } catch (error) {
        setMessage(statusMessage, error.message, true);
      } finally {
        saveButton.disabled = false;
      }
    });
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "button secondary";
    deleteButton.textContent = "Remove";
    deleteButton.addEventListener("click", async () => {
      deleteButton.disabled = true;
      try {
        await apiRequest(`class_fee_items?id=eq.${encodeURIComponent(item.id)}`, { method: "DELETE" });
        await loadScheduleData();
        setMessage(statusMessage, "Class fee removed.");
      } catch (error) {
        setMessage(statusMessage, error.message, true);
        deleteButton.disabled = false;
      }
    });
    actionCell.append(saveButton, deleteButton);
    row.append(categoryCell, amountCell, actionCell);
    tableBody.append(row);
  });
}

async function loadStudents() {
  const className = document.getElementById("class-select").value;
  const [students, structures] = await Promise.all([
    apiRequest(`student_profiles?select=id,student_code,full_name,class_name&class_name=eq.${encodeURIComponent(className)}&active=eq.true&order=full_name.asc`),
    apiRequest(`student_fee_structures?select=id,student_id&schedule_id=eq.${encodeURIComponent(activeScheduleId)}`),
  ]);
  const structureByStudent = new Map(structures.map((item) => [item.student_id, item.id]));
  const validStructures = structures.map((item) => item.id);
  const adjustments = validStructures.length
    ? await apiRequest(`student_fee_adjustments?select=id,student_fee_structure_id,category_id,amount_delta,description&student_fee_structure_id=in.(${validStructures.map(encodeURIComponent).join(",")})&order=created_at.asc`)
    : [];
  const adjustmentsByStructure = new Map();
  adjustments.forEach((item) => {
    if (!adjustmentsByStructure.has(item.student_fee_structure_id)) {
      adjustmentsByStructure.set(item.student_fee_structure_id, []);
    }
    adjustmentsByStructure.get(item.student_fee_structure_id).push(item);
  });
  const list = document.getElementById("student-fee-list");
  list.replaceChildren();
  if (!students.length) {
    list.append(Object.assign(document.createElement("p"), {
      className: "muted",
      textContent: "There are no active students in this class.",
    }));
    return;
  }
  students.forEach((student) => {
    const structureId = structureByStudent.get(student.id);
    const card = document.createElement("article");
    card.className = "student-card";
    const heading = document.createElement("h4");
    heading.textContent = student.full_name;
    const code = document.createElement("p");
    code.className = "muted";
    code.textContent = `${student.class_name} · ${student.student_code}`;
    card.append(heading, code);
    if (!structureId) {
      card.append(Object.assign(document.createElement("p"), {
        className: "message",
        textContent: "No fee structure was provisioned for this student.",
      }));
      list.append(card);
      return;
    }
    const studentAdjustments = adjustmentsByStructure.get(structureId) || [];
    const totals = new Map(classFeeItems.map((item) => [item.category_id, Number(item.amount)]));
    studentAdjustments.forEach((adjustment) => {
      totals.set(
        adjustment.category_id,
        (totals.get(adjustment.category_id) || 0) + Number(adjustment.amount_delta),
      );
    });
    const total = [...totals.values()].reduce((sum, amount) => sum + amount, 0);
    const totalLine = document.createElement("p");
    const totalLabel = document.createElement("strong");
    totalLabel.textContent = `Total fee structure: ${formatAmount(total)}`;
    totalLine.append(totalLabel);
    card.append(totalLine);
    const adjustmentList = document.createElement("ul");
    if (!studentAdjustments.length) {
      const item = document.createElement("li");
      item.textContent = "No student-specific adjustments.";
      adjustmentList.append(item);
    }
    studentAdjustments.forEach((adjustment) => {
      const item = document.createElement("li");
      item.append(document.createTextNode(
        `${categoryName(adjustment.category_id)} · ${adjustment.description}: ${formatAmount(adjustment.amount_delta)}`,
      ));
      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "button secondary";
      removeButton.textContent = "Remove";
      removeButton.addEventListener("click", async () => {
        removeButton.disabled = true;
        try {
          await apiRequest(`student_fee_adjustments?id=eq.${encodeURIComponent(adjustment.id)}`, {
            method: "DELETE",
          });
          await loadStudents();
          setMessage(statusMessage, "Student fee adjustment removed.");
        } catch (error) {
          setMessage(statusMessage, error.message, true);
          removeButton.disabled = false;
        }
      });
      item.append(" ", removeButton);
      adjustmentList.append(item);
    });
    card.append(adjustmentList);
    const form = document.createElement("form");
    form.className = "student-adjust-form";
    const categoryLabel = document.createElement("label");
    categoryLabel.textContent = "Category";
    const categorySelect = document.createElement("select");
    categorySelect.required = true;
    categorySelect.append(option("", "Choose"));
    categories.filter((category) => category.active).forEach((category) => {
      categorySelect.append(option(category.id, category.name));
    });
    categoryLabel.append(categorySelect);
    const amountLabel = document.createElement("label");
    amountLabel.textContent = "Adjustment (UGX)";
    const amountInput = document.createElement("input");
    amountInput.type = "number";
    amountInput.step = "1";
    amountInput.required = true;
    amountInput.setAttribute("aria-label", `Adjustment amount for ${student.full_name}`);
    amountLabel.append(amountInput);
    const descriptionLabel = document.createElement("label");
    descriptionLabel.textContent = "Reason";
    const descriptionInput = document.createElement("input");
    descriptionInput.required = true;
    descriptionInput.minLength = 2;
    descriptionInput.maxLength = 240;
    descriptionInput.placeholder = "e.g. sibling discount";
    descriptionLabel.append(descriptionInput);
    const addButton = document.createElement("button");
    addButton.className = "button secondary";
    addButton.type = "submit";
    addButton.textContent = "Add adjustment";
    form.append(categoryLabel, amountLabel, descriptionLabel, addButton);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const amountDelta = Number(amountInput.value);
      if (!Number.isSafeInteger(amountDelta) || amountDelta === 0) {
        setMessage(statusMessage, "Enter a non-zero whole UGX adjustment.", true);
        return;
      }
      addButton.disabled = true;
      try {
        await apiRequest("student_fee_adjustments", {
          method: "POST",
          body: {
            student_fee_structure_id: structureId,
            category_id: categorySelect.value,
            amount_delta: amountDelta,
            description: descriptionInput.value.trim(),
          },
        });
        await loadStudents();
        setMessage(statusMessage, `Fee structure updated for ${student.full_name}.`);
      } catch (error) {
        setMessage(statusMessage, error.message, true);
      } finally {
        addButton.disabled = false;
      }
    });
    card.append(form);
    list.append(card);
  });
}

async function loadScheduleData() {
  await loadClassItems();
  await loadStudents();
}

document.getElementById("class-item-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const amount = Number(new FormData(form).get("amount"));
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    setMessage(statusMessage, "Enter a whole UGX amount greater than zero.", true);
    return;
  }
  button.disabled = true;
  try {
    await apiRequest("class_fee_items", {
      method: "POST",
      body: {
        schedule_id: activeScheduleId,
        category_id: document.getElementById("class-category").value,
        amount,
      },
    });
    form.reset();
    await loadScheduleData();
    setMessage(statusMessage, "Class fee added.");
  } catch (error) {
    setMessage(statusMessage, error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("category-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const values = Object.fromEntries(new FormData(form).entries());
  button.disabled = true;
  try {
    await apiRequest("fee_categories", {
      method: "POST",
      body: { name: values.name.trim(), code: values.code.trim().toLowerCase() },
    });
    form.reset();
    await loadLookups();
    setMessage(categoryStatus, "Fee category added.");
  } catch (error) {
    setMessage(categoryStatus, error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("schedule-form").addEventListener("submit", openSchedule);
document.getElementById("year-input").value = new Date().getFullYear();
document.getElementById("school-portal-link").href =
  config.schoolPortalUrl || "../fees.html";

document.getElementById("signin-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  setMessage(authMessage, "Signing in...");
  try {
    const values = Object.fromEntries(new FormData(form).entries());
    const session = await authRequest("token?grant_type=password", values);
    const nextSession = {
      ...session,
      expires_at: session.expires_at || Math.floor(Date.now() / 1000) + (session.expires_in || 3600),
    };
    saveSession(nextSession);
    await initialize();
  } catch (error) {
    saveSession(null);
    setMessage(authMessage, error.message, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("signout-button").addEventListener("click", async () => {
  let signoutError = null;
  try {
    const session = await currentSession();
    if (session) {
      const response = await fetch(`${backendUrl()}/auth/v1/logout`, {
        method: "POST",
        headers: {
          apikey: config.supabaseAnonKey,
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      await responseJson(response);
    }
  } catch (error) {
    signoutError = error;
  }
  saveSession(null);
  app.hidden = true;
  signedOut.hidden = false;
  setMessage(authMessage, signoutError
    ? `Signed out on this device; server sign-out failed: ${signoutError.message}`
    : "You are signed out.", Boolean(signoutError));
});

async function initialize() {
  try {
    const session = await currentSession();
    if (!session) {
      app.hidden = true;
      signedOut.hidden = false;
      return;
    }
    if (!await verifyFeeAccess()) {
      saveSession(null);
      throw new Error("This account is not authorized to manage fee schedules.");
    }
    signedOut.hidden = true;
    app.hidden = false;
    document.getElementById("account-label").textContent = session.user.email;
    await loadLookups();
    setMessage(statusMessage, "");
  } catch (error) {
    app.hidden = true;
    signedOut.hidden = false;
    setMessage(authMessage, error.message, true);
  }
}

initialize();
