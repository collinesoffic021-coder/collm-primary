const sidebar = document.querySelector(".sidebar");
const menuToggle = document.querySelector(".menu-toggle");

if (menuToggle && sidebar) {
  menuToggle.addEventListener("click", () => {
    const isOpen = sidebar.classList.toggle("open");
    menuToggle.setAttribute("aria-expanded", String(isOpen));
  });
}

document.querySelectorAll("[data-year]").forEach((element) => {
  element.textContent = new Date().getFullYear();
});

const backendConfig = window.COLLM_BACKEND || {};
const bursarAppLink = document.getElementById("bursar-app-link");
if (bursarAppLink && backendConfig.bursarAppUrl) {
  bursarAppLink.href = backendConfig.bursarAppUrl;
}

function showFormMessage(form, text, isError = false) {
  const message = form.querySelector("#form-message");
  if (message) {
    message.textContent = text;
    message.setAttribute("aria-live", "polite");
    message.dataset.state = isError ? "error" : "success";
  }
}

async function submitToBackend(functionName, payload) {
  const { supabaseUrl, supabaseAnonKey } = backendConfig;
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error("Online services are not configured yet. Please contact the school office.");
  }

  const response = await fetch(`${supabaseUrl.replace(/\/$/, "")}/functions/v1/${functionName}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: supabaseAnonKey,
      Authorization: `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify(payload),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The service returned an unreadable response. Please try again.");
  }
  if (!response.ok) {
    throw new Error(result.error || "The request could not be completed. Please try again.");
  }
  return result;
}

function wireSubmissionForm(formId, functionName, getPayload, successMessage) {
  const form = document.getElementById(formId);
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    showFormMessage(form, "Submitting...");

    try {
      await submitToBackend(functionName, getPayload(new FormData(form)));
      showFormMessage(form, successMessage);
      form.reset();
    } catch (error) {
      showFormMessage(form, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });
}

wireSubmissionForm(
  "admission-form",
  "submit-admission",
  (formData) => Object.fromEntries(formData.entries()),
  "Application received. The school office will follow up with you.",
);

wireSubmissionForm(
  "contact-form",
  "submit-contact",
  (formData) => Object.fromEntries(formData.entries()),
  "Your message has been sent to the school.",
);

const feePaymentForm = document.getElementById("fee-payment-form");
if (feePaymentForm) {
  const paymentStatus = new URLSearchParams(window.location.search).get("status");
  if (paymentStatus) {
    showFormMessage(
      feePaymentForm,
      "Checkout returned. The school will confirm the payment after the payment provider verifies it. Please do not retry until you have checked with the school.",
    );
  }

  feePaymentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitButton = feePaymentForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;

    try {
      const result = await submitToBackend("create-fee-payment", Object.fromEntries(new FormData(feePaymentForm).entries()));
      const checkoutHostname = result.checkoutUrl ? new URL(result.checkoutUrl).hostname : "";
      if (!result.checkoutUrl || !["cybqa.pesapal.com", "pay.pesapal.com"].includes(checkoutHostname)) {
        throw new Error("A secure checkout link could not be created. Please contact the school office.");
      }
      window.location.assign(result.checkoutUrl);
    } catch (error) {
      showFormMessage(feePaymentForm, error.message, true);
      submitButton.disabled = false;
    }
  });
}

const portalSessionKey = "collm-portal-session";

function readPortalSession() {
  try {
    return JSON.parse(localStorage.getItem(portalSessionKey) || "null");
  } catch {
    localStorage.removeItem(portalSessionKey);
    return null;
  }
}

function savePortalSession(session) {
  if (session) {
    localStorage.setItem(portalSessionKey, JSON.stringify(session));
  } else {
    localStorage.removeItem(portalSessionKey);
  }
}

function consumeAuthCallback() {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken || !refreshToken) return;

  const authType = params.get("type");
  const expiresIn = Number(params.get("expires_in")) || 3600;
  savePortalSession({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: Number(params.get("expires_at")) || Math.floor(Date.now() / 1000) + expiresIn,
  });
  history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);

  if (authType === "invite") {
    localStorage.setItem("collm-account-setup-required", "true");
    if (!window.location.pathname.endsWith("/teacher.html")) {
      window.location.assign("teacher.html");
    }
  } else if (authType === "signup" && window.location.pathname.endsWith("/login.html")) {
    window.location.assign("students.html");
  }
}

consumeAuthCallback();

function backendUrl() {
  if (!backendConfig.supabaseUrl || !backendConfig.supabaseAnonKey) {
    throw new Error("Online services are not configured yet. Please contact the school office.");
  }
  return backendConfig.supabaseUrl.replace(/\/$/, "");
}

async function readApiResponse(response) {
  const text = await response.text();
  let result = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error("The service returned an unreadable response. Please try again.");
    }
  }
  if (!response.ok) {
    const error = new Error(result && (result.msg || result.message || result.error_description || result.error)
      ? (result.msg || result.message || result.error_description || result.error)
      : "The request could not be completed. Please try again.");
    error.status = response.status;
    throw error;
  }
  return result;
}

async function authRequest(path, payload) {
  const response = await fetch(`${backendUrl()}/auth/v1/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: backendConfig.supabaseAnonKey,
    },
    body: JSON.stringify(payload),
  });
  return readApiResponse(response);
}

async function loadAuthUser(session) {
  const response = await fetch(`${backendUrl()}/auth/v1/user`, {
    headers: {
      apikey: backendConfig.supabaseAnonKey,
      Authorization: `Bearer ${session.access_token}`,
    },
  });
  const user = await readApiResponse(response);
  const updated = { ...session, user };
  savePortalSession(updated);
  return updated;
}

async function currentPortalSession() {
  const session = readPortalSession();
  if (!session || !session.access_token || !session.refresh_token) return null;
  if (session.expires_at && session.expires_at > Math.floor(Date.now() / 1000) + 60) {
    return session.user ? session : loadAuthUser(session);
  }

  try {
    const refreshed = await authRequest("token?grant_type=refresh_token", {
      refresh_token: session.refresh_token,
    });
    const updated = {
      ...refreshed,
      expires_at: refreshed.expires_at || Math.floor(Date.now() / 1000) + (refreshed.expires_in || 3600),
    };
    savePortalSession(updated);
    return updated.user ? updated : loadAuthUser(updated);
  } catch (error) {
    if (error.status === 400 || error.status === 401) {
      savePortalSession(null);
      return null;
    }
    throw error;
  }
}

async function portalRequest(path, options = {}) {
  const session = await currentPortalSession();
  if (!session) throw new Error("Please sign in to continue.");

  const headers = new Headers({
    apikey: backendConfig.supabaseAnonKey,
    Authorization: `Bearer ${session.access_token}`,
    "Content-Type": "application/json",
  });
  if (options.body && options.method !== "GET") headers.set("Prefer", "return=representation");

  const response = await fetch(`${backendUrl()}/rest/v1/${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return readApiResponse(response);
}

async function isSchoolAdminSession(session) {
  const response = await fetch(`${backendUrl()}/rest/v1/rpc/is_school_admin`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: backendConfig.supabaseAnonKey,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: "{}",
  });
  return Boolean(await readApiResponse(response));
}

async function isActiveTeacherSession(session) {
  const rows = await portalRequest(
    `teacher_profiles?select=user_id&user_id=eq.${encodeURIComponent(session.user.id)}&active=eq.true`,
  );
  return rows.length > 0;
}

async function isTeacherSession(session) {
  const rows = await portalRequest(
    `teacher_profiles?select=user_id&user_id=eq.${encodeURIComponent(session.user.id)}`,
  );
  return rows.length > 0;
}

async function isSchoolBursarSession() {
  const result = await portalRequest("rpc/is_school_bursar", {
    method: "POST",
    body: {},
  });
  return Boolean(result);
}

async function callAuthenticatedFunction(functionName, payload) {
  const session = await currentPortalSession();
  if (!session) throw new Error("Please sign in to continue.");
  const response = await fetch(`${backendUrl()}/functions/v1/${functionName}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: backendConfig.supabaseAnonKey,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(payload),
  });
  return readApiResponse(response);
}

async function updateAuthenticatedPassword(password) {
  const session = await currentPortalSession();
  if (!session) throw new Error("Your invitation has expired. Ask the school to send a new invite.");
  const response = await fetch(`${backendUrl()}/auth/v1/user`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      apikey: backendConfig.supabaseAnonKey,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ password }),
  });
  return readApiResponse(response);
}

function setPortalMessage(element, message, isError = false) {
  if (!element) return;
  element.textContent = message;
  element.dataset.state = isError ? "error" : "success";
}

function wireAccountForms() {
  const signupForm = document.getElementById("signup-form");
  const signinForm = document.getElementById("signin-form");
  const message = document.getElementById("auth-message");

  if (signupForm) {
    signupForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(signupForm).entries());
      const button = signupForm.querySelector('button[type="submit"]');
      button.disabled = true;
      setPortalMessage(message, "Creating your account...");
      try {
        const result = await authRequest("signup", {
          email: values.email,
          password: values.password,
          data: { full_name: values.full_name, account_type: "parent" },
        });
        if (result.session) {
          savePortalSession({
            ...result.session,
            expires_at: result.session.expires_at || Math.floor(Date.now() / 1000) + (result.session.expires_in || 3600),
          });
          window.location.assign("students.html");
        } else {
          if (!result.user) throw new Error("The account service did not return a user. Please try again.");
          setPortalMessage(message, "If this email is new, check your inbox for confirmation. If you already have an account, sign in instead. Your PAR code is shown after sign-in.");
          signupForm.reset();
        }
      } catch (error) {
        setPortalMessage(message, error.message, true);
      } finally {
        button.disabled = false;
      }
    });
  }

  if (signinForm) {
    signinForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(signinForm).entries());
      const button = signinForm.querySelector('button[type="submit"]');
      button.disabled = true;
      setPortalMessage(message, "Signing in...");
      try {
        const session = await authRequest("token?grant_type=password", {
          email: values.email,
          password: values.password,
        });
        savePortalSession({
          ...session,
          expires_at: session.expires_at || Math.floor(Date.now() / 1000) + (session.expires_in || 3600),
        });
        window.location.assign(signinForm.dataset.redirect || "students.html");
      } catch (error) {
        setPortalMessage(message, error.message, true);
      } finally {
        button.disabled = false;
      }
    });
  }
}

wireAccountForms();

const roleAwareAdminPages = new Set([
  "attendance.html",
  "reports.html",
  "staff.html",
  "settings.html",
]);

async function applyRoleBasedNavigation() {
  const nav = document.querySelector(".side-nav");
  if (!nav) return;

  const getLink = (key, href, icon, label) => {
    let link = nav.querySelector(`[data-account-link="${key}"]`);
    if (!link && key === "parent") link = nav.querySelector('a[href="login.html"]');
    if (!link && key === "teacher") link = nav.querySelector('a[href="teacher.html"]');
    if (!link) {
      link = document.createElement("a");
      link.className = "nav-link";
      const iconElement = document.createElement("span");
      iconElement.className = "nav-icon";
      const labelElement = document.createElement("span");
      link.append(iconElement, labelElement);
      nav.append(link);
    }
    link.dataset.accountLink = key;
    link.href = href;
    link.querySelector(".nav-icon").textContent = icon;
    link.querySelectorAll("span")[1].textContent = label;
    link.classList.toggle("active", window.location.pathname.endsWith(href));
    return link;
  };

  const parentLink = getLink("parent", "login.html", "♙", "Parent sign in");
  const adminLink = getLink("admin", "admin.html", "⚙", "Admin sign in");
  const teacherLink = getLink("teacher", "teacher.html", "♧", "Teacher portal");
  const bursarLink = getLink(
    "bursar",
    backendConfig.bursarAppUrl || "bursar/index.html",
    "＄",
    "Bursar fee management",
  );
  bursarLink.hidden = true;

  let session;
  try {
    session = await currentPortalSession();
  } catch (error) {
    const status = nav.parentElement.querySelector(".sidebar-bottom");
    if (status) status.textContent = `Account navigation unavailable: ${error.message}`;
    return;
  }

  if (!session) return;

  let isAdmin = false;
  let isTeacher = false;
  let isBursar = false;
  try {
    isAdmin = await isSchoolAdminSession(session);
    if (!isAdmin) isTeacher = await isTeacherSession(session);
    if (!isAdmin && !isTeacher) isBursar = await isSchoolBursarSession();
  } catch (error) {
    const status = nav.parentElement.querySelector(".sidebar-bottom");
    if (status) status.textContent = `Account role could not be loaded: ${error.message}`;
    return;
  }

  if (!isAdmin) {
    nav.querySelectorAll("a.nav-link").forEach((link) => {
      const href = link.getAttribute("href");
      if (href && roleAwareAdminPages.has(href)) link.remove();
    });
  }

  parentLink.href = isTeacher
    ? "teacher.html"
    : isBursar ? (backendConfig.bursarAppUrl || "bursar/index.html") : "students.html";
  parentLink.querySelectorAll("span")[1].textContent = isAdmin
    ? "Admin portal"
    : isTeacher ? "Teacher portal" : isBursar ? "Bursar app" : "Parent portal";
  parentLink.querySelector(".nav-icon").textContent = isAdmin ? "⚙"
    : isTeacher ? "♧" : isBursar ? "＄" : "♙";
  adminLink.hidden = isAdmin || isTeacher || isBursar;
  teacherLink.hidden = isAdmin || isTeacher || isBursar;
  bursarLink.hidden = !isAdmin;
  parentLink.classList.toggle(
    "active",
    window.location.pathname.endsWith(isTeacher ? "/teacher.html"
      : isBursar ? "/bursar/index.html" : "/students.html"),
  );
  teacherLink.classList.toggle("active", window.location.pathname.endsWith("/teacher.html"));

  const avatar = document.querySelector(".top-actions .avatar");
  if (avatar) avatar.textContent = isAdmin ? "A" : isTeacher ? "T" : isBursar ? "$" : "P";
  const todayLabel = document.querySelector(".top-actions .today-label");
  if (todayLabel) {
    todayLabel.textContent = isAdmin ? "School administrator"
      : isTeacher ? "Teacher portal" : isBursar ? "Bursar access" : "Parent portal";
  }
}

async function uploadNewsPhoto(file) {
  if (!file) return null;
  const session = await currentPortalSession();
  if (!session) throw new Error("Please sign in as an administrator or active teacher.");

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^\.+/, "");
  const path = `${session.user.id}/${Date.now()}-${safeName}`;
  const response = await fetch(`${backendUrl()}/storage/v1/object/school-news/${encodeURIComponent(path)}`, {
    method: "POST",
    headers: {
      apikey: backendConfig.supabaseAnonKey,
      Authorization: `Bearer ${session.access_token}`,
      "x-upsert": "false",
      "Content-Type": file.type || "application/octet-stream",
    },
    body: file,
  });
  await readApiResponse(response);
  return `${backendUrl()}/storage/v1/object/public/school-news/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function loadPublishedNews() {
  const newsList = document.getElementById("news-list");
  if (!newsList) return;
  newsList.replaceChildren();

  if (!backendConfig.supabaseUrl || !backendConfig.supabaseAnonKey) {
    newsList.innerHTML = '<div class="news-placeholder"><span class="pill">Announcement</span><h4>Welcome to Collm Nursery and Primary School</h4><p>School updates will appear here after online services are configured.</p></div>';
    return;
  }

  try {
    const response = await fetch(
      `${backendUrl()}/rest/v1/school_news?select=id,title,story,event_date,image_url,published_at&published=eq.true&order=published_at.desc`,
      { headers: { apikey: backendConfig.supabaseAnonKey } },
    );
    const posts = await readApiResponse(response);
    if (!posts.length) {
      newsList.innerHTML = '<div class="news-placeholder"><span class="pill">Announcement</span><h4>No published news yet</h4><p>An administrator or active teacher can publish school stories and photos here.</p></div>';
      return;
    }

    let canEdit = false;
    try {
      const session = await currentPortalSession();
      canEdit = Boolean(session && await isSchoolNewsEditor(session));
    } catch (error) {
      console.error("News editor access could not be checked.", error);
    }

    posts.forEach((post) => {
      const article = document.createElement("article");
      article.className = "news-card";
      if (post.image_url) {
        const image = document.createElement("img");
        image.src = post.image_url;
        image.alt = post.title;
        image.loading = "lazy";
        article.append(image);
      }
      const body = document.createElement("div");
      body.className = "news-card-body";
      const date = post.event_date
        ? new Date(`${post.event_date}T00:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
        : "";
      body.append(makeSimpleElement("span", "pill", "School update"));
      if (date) body.append(makeSimpleElement("time", "news-date", date));
      body.append(makeSimpleElement("h4", "", post.title));
      if (post.story) body.append(makeSimpleElement("p", "", post.story));
      if (canEdit) {
        const controls = document.createElement("div");
        controls.className = "news-controls";
        const editButton = makeSimpleElement("button", "button secondary-button", "Edit update");
        editButton.type = "button";
        editButton.addEventListener("click", () => beginNewsEdit(post));
        const deleteButton = makeSimpleElement("button", "button secondary-button", "Delete update");
        deleteButton.type = "button";
        deleteButton.addEventListener("click", async () => {
          if (!window.confirm(`Delete "${post.title}"?`)) return;
          deleteButton.disabled = true;
          try {
            await portalRequest(`school_news?id=eq.${encodeURIComponent(post.id)}`, {
              method: "DELETE",
            });
            await loadPublishedNews();
            await loadLatestNews();
            await loadPublishedGallery();
          } catch (error) {
            deleteButton.disabled = false;
            const status = document.getElementById("news-publish-status");
            status.hidden = false;
            setPortalMessage(status, error.message, true);
          }
        });
        controls.append(editButton, deleteButton);
        body.append(controls);
      }
      article.append(body);
      newsList.append(article);
    });
  } catch (error) {
    newsList.innerHTML = "";
    newsList.append(makeSimpleElement("p", "form-note", `News could not be loaded: ${error.message}`));
  }
}

async function isSchoolNewsEditor(session) {
  if (await isSchoolAdminSession(session)) return true;
  return isActiveTeacherSession(session);
}

function beginNewsEdit(post) {
  const form = document.getElementById("news-publish-form");
  if (!form) return;
  form.elements.post_id.value = post.id;
  form.elements.title.value = post.title;
  form.elements.story.value = post.story || "";
  form.elements.event_date.value = post.event_date || "";
  form.elements.photo.value = "";
  form.querySelector('button[type="submit"]').textContent = "Save update";
  document.getElementById("news-edit-cancel").hidden = false;
  form.scrollIntoView({ behavior: "smooth", block: "start" });
}

function resetNewsEditor() {
  const form = document.getElementById("news-publish-form");
  if (!form) return;
  form.reset();
  form.elements.post_id.value = "";
  form.querySelector('button[type="submit"]').textContent = "Publish update";
  document.getElementById("news-edit-cancel").hidden = true;
}

async function loadLatestNews() {
  const latestNews = document.getElementById("latest-news");
  if (!latestNews) return;
  latestNews.replaceChildren();

  if (!backendConfig.supabaseUrl || !backendConfig.supabaseAnonKey) {
    latestNews.append(makeSimpleElement("p", "muted", "Online news is not configured."));
    return;
  }

  try {
    const response = await fetch(
      `${backendUrl()}/rest/v1/school_news?select=id,title,story,event_date&published=eq.true&order=published_at.desc&limit=3`,
      { headers: { apikey: backendConfig.supabaseAnonKey } },
    );
    const posts = await readApiResponse(response);
    if (!posts.length) {
      latestNews.append(makeSimpleElement("p", "muted", "No school updates have been published yet."));
      return;
    }

    posts.forEach((post) => {
      const item = document.createElement("article");
      item.className = "latest-news-item";
      const title = document.createElement("a");
      title.href = "news.html";
      title.textContent = post.title;
      item.append(title);
      if (post.event_date) {
        const date = new Date(`${post.event_date}T00:00:00`).toLocaleDateString(undefined, {
          year: "numeric",
          month: "long",
          day: "numeric",
        });
        item.append(makeSimpleElement("time", "news-date", date));
      }
      if (post.story) item.append(makeSimpleElement("p", "muted", post.story));
      latestNews.append(item);
    });
  } catch (error) {
    latestNews.append(makeSimpleElement("p", "form-note", `Latest news could not be loaded: ${error.message}`));
  }
}

function makeSimpleElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

async function loadPublishedGallery() {
  const grid = document.getElementById("gallery-grid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!backendConfig.supabaseUrl || !backendConfig.supabaseAnonKey) return;

  try {
    const response = await fetch(
      `${backendUrl()}/rest/v1/school_news?select=id,title,story,image_url&published=eq.true&image_url=not.is.null&order=published_at.desc`,
      { headers: { apikey: backendConfig.supabaseAnonKey } },
    );
    const posts = await readApiResponse(response);
    if (!posts.length) {
      grid.innerHTML = '<div>School activities</div><div>Classroom learning</div><div>Sports and games</div><div>Celebrations</div><div>Creative activities</div><div>School community</div>';
      return;
    }
    posts.forEach((post) => {
      const item = document.createElement("figure");
      item.className = "gallery-item";
      const image = document.createElement("img");
      image.src = post.image_url;
      image.alt = post.title;
      image.loading = "lazy";
      const caption = document.createElement("figcaption");
      caption.textContent = post.title;
      item.append(image, caption);
      grid.append(item);
    });
  } catch (error) {
    grid.innerHTML = "";
    grid.append(makeSimpleElement("p", "form-note", `Gallery could not be loaded: ${error.message}`));
  }
}

async function wireNewsPublisher() {
  const publisher = document.getElementById("admin-news-publisher");
  const form = document.getElementById("news-publish-form");
  if (!publisher || !form) return;

  try {
    const session = await currentPortalSession();
    if (!session) return;
    if (!await isSchoolNewsEditor(session)) return;
    publisher.hidden = false;
    document.getElementById("news-edit-cancel").addEventListener("click", resetNewsEditor);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const status = document.getElementById("news-publish-status");
      button.disabled = true;
      status.hidden = false;
      setPortalMessage(status, "Publishing...");
      try {
        const values = new FormData(form);
        const photo = values.get("photo");
        const postId = values.get("post_id");
        const payload = {
            title: values.get("title"),
            story: values.get("story") || "",
            event_date: values.get("event_date") || null,
            published: true,
        };
        if (photo && photo.size) payload.image_url = await uploadNewsPhoto(photo);
        let post;
        if (postId) {
          post = await portalRequest(`school_news?id=eq.${encodeURIComponent(postId)}`, {
            method: "PATCH",
            body: payload,
          });
        } else {
          post = await portalRequest("school_news", {
            method: "POST",
            body: {
              ...payload,
              published_by: (await currentPortalSession()).user.id,
            },
          });
        }
        if (!post || !post.length) throw new Error("The update was not published.");
        setPortalMessage(status, postId ? "News update saved." : "Update published to News & Events.");
        resetNewsEditor();
        await loadPublishedNews();
        await loadPublishedGallery();
      } catch (error) {
        setPortalMessage(status, error.message, true);
      } finally {
        button.disabled = false;
      }
    });
  } catch (error) {
    const status = document.getElementById("news-publish-status");
    status.hidden = false;
    setPortalMessage(
      status,
      `Publishing access could not be checked: ${error.message}`,
      true,
    );
  }
}

applyRoleBasedNavigation();
loadPublishedNews();
loadPublishedGallery();
loadLatestNews();
wireNewsPublisher();

async function wireAdminSignIn() {
  const form = document.getElementById("admin-signin-form");
  const message = document.getElementById("admin-auth-message");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const values = Object.fromEntries(new FormData(form).entries());
    button.disabled = true;
    setPortalMessage(message, "Checking administrator access...");
    try {
      const session = await authRequest("token?grant_type=password", {
        email: values.email,
        password: values.password,
      });
      const adminSession = {
        ...session,
        expires_at: session.expires_at || Math.floor(Date.now() / 1000) + (session.expires_in || 3600),
      };
      if (!await isSchoolAdminSession(adminSession)) {
        throw new Error("This account is not assigned the school administrator role. Ask the project owner to grant admin access.");
      }
      savePortalSession(adminSession);
      window.location.assign("students.html");
    } catch (error) {
      setPortalMessage(message, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

wireAdminSignIn();

const classRoster = document.getElementById("class-roster");
if (classRoster) {
  (async () => {
    try {
      const response = await fetch(`${backendUrl()}/rest/v1/rpc/public_class_roster`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: backendConfig.supabaseAnonKey,
          Authorization: `Bearer ${backendConfig.supabaseAnonKey}`,
        },
        body: "{}",
      });
      const rows = await readApiResponse(response);
      classRoster.replaceChildren();
      const groups = new Map();
      rows.forEach((row) => {
        if (!groups.has(row.class_name)) groups.set(row.class_name, []);
        groups.get(row.class_name).push(row.display_name);
      });
      if (!groups.size) {
        classRoster.textContent = "The school has not published any class rosters yet.";
        return;
      }
      groups.forEach((names, className) => {
        const section = document.createElement("section");
        section.className = "roster-class";
        const heading = document.createElement("h4");
        heading.textContent = `${className} (${names.length})`;
        const list = document.createElement("ul");
        names.forEach((name) => {
          const item = document.createElement("li");
          item.textContent = name;
          list.append(item);
        });
        section.append(heading, list);
        classRoster.append(section);
      });
    } catch (error) {
      classRoster.textContent = error.message;
      classRoster.dataset.state = "error";
    }
  })();
}

function renderAssessmentTrends(parentCard, assessments) {
  const performance = document.createElement("section");
  performance.className = "performance-section";
  performance.append(Object.assign(document.createElement("h4"), { textContent: "Academic progress" }));
  if (!assessments.length) {
    performance.append(Object.assign(document.createElement("p"), {
      textContent: "No assessment marks have been recorded yet.",
    }));
    parentCard.append(performance);
    return;
  }

  const subjects = new Map();
  assessments.forEach((assessment) => {
    const key = assessment.subject.trim().toLowerCase();
    if (!subjects.has(key)) subjects.set(key, []);
    subjects.get(key).push(assessment);
  });

  const svgNode = (tag, attributes = {}) => {
    const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, String(value)));
    return element;
  };

  subjects.forEach((records) => {
    records.sort((a, b) => a.assessment_date.localeCompare(b.assessment_date)
      || a.created_at.localeCompare(b.created_at));
    const heading = document.createElement("h5");
    heading.textContent = records[0].subject;
    performance.append(heading);

    const percentages = records.map((record) => (Number(record.score) / Number(record.max_score)) * 100);
    const latestChange = percentages.length > 1
      ? percentages[percentages.length - 1] - percentages[percentages.length - 2]
      : null;
    const trendClass = latestChange === null || latestChange === 0
      ? "trend-neutral"
      : latestChange > 0 ? "trend-up" : "trend-down";
    const color = trendClass === "trend-up" ? "#16743b"
      : trendClass === "trend-down" ? "#bd2727" : "#6b7770";
    const chart = svgNode("svg", {
      viewBox: "0 0 600 210",
      role: "img",
      "aria-label": `${records[0].subject} assessment percentages over time`,
      class: "assessment-chart",
      preserveAspectRatio: "none",
    });

    [0, 50, 100].forEach((value) => {
      const y = 160 - (value * 1.3);
      chart.append(svgNode("line", { x1: 42, y1: y, x2: 580, y2: y, class: "chart-gridline" }));
      const label = svgNode("text", { x: 4, y: y + 4, class: "chart-axis-label" });
      label.textContent = `${value}%`;
      chart.append(label);
    });

    const points = percentages.map((percentage, index) => {
      const x = percentages.length === 1 ? 311 : 48 + index * (520 / (percentages.length - 1));
      const y = 160 - Math.min(100, Math.max(0, percentage)) * 1.3;
      return { x, y };
    });
    chart.append(svgNode("polyline", {
      points: points.map((point) => `${point.x},${point.y}`).join(" "),
      fill: "none",
      stroke: color,
      "stroke-width": 3,
      "stroke-linejoin": "round",
      "stroke-linecap": "round",
    }));
    points.forEach((point, index) => {
      chart.append(svgNode("circle", {
        cx: point.x,
        cy: point.y,
        r: 5,
        fill: color,
        "aria-label": `${records[index].assessment_name}: ${percentages[index].toFixed(1)} percent`,
      }));
    });
    const firstDate = svgNode("text", { x: 42, y: 198, class: "chart-axis-label" });
    firstDate.textContent = records[0].assessment_date;
    const lastDate = svgNode("text", { x: 580, y: 198, "text-anchor": "end", class: "chart-axis-label" });
    lastDate.textContent = records[records.length - 1].assessment_date;
    chart.append(firstDate, lastDate);
    performance.append(chart);

    const trend = document.createElement("p");
    trend.className = `trend-summary ${trendClass}`;
    if (latestChange === null) {
      trend.textContent = "One assessment recorded; more marks are needed to show a trend.";
    } else if (latestChange > 0) {
      trend.textContent = `Increased by ${latestChange.toFixed(1)} percentage points since the previous assessment.`;
    } else if (latestChange < 0) {
      trend.textContent = `Decreased by ${Math.abs(latestChange).toFixed(1)} percentage points since the previous assessment.`;
    } else {
      trend.textContent = "Unchanged from the previous assessment.";
    }
    performance.append(trend);

    const results = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Assessment results";
    results.append(summary);
    const resultList = document.createElement("ul");
    records.forEach((record, index) => {
      const line = document.createElement("li");
      line.textContent = `${record.assessment_date} — ${record.assessment_name}: ${record.score}/${record.max_score} (${percentages[index].toFixed(1)}%)`;
      resultList.append(line);
    });
    results.append(resultList);
    performance.append(results);
  });

  parentCard.append(performance);
}

const studentPortal = document.getElementById("student-portal");
if (studentPortal) {
  const portalMessage = document.getElementById("portal-message");
  const parentArea = document.getElementById("parent-area");
  const adminArea = document.getElementById("admin-area");
  const signedOutArea = document.getElementById("signed-out-area");
  const sessionActions = document.getElementById("portal-session-actions");

  const makeText = (tag, text, className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };

  const money = (amount, currency) => `${currency} ${new Intl.NumberFormat().format(amount)}`;

  function renderFeeStructure(parentCard, records) {
    const section = document.createElement("section");
    section.className = "performance-section fee-structure-section";
    section.append(makeText("h4", "Fee structure"));
    if (!records.length) {
      section.append(makeText("p", "No fee structure is currently available for this student."));
      parentCard.append(section);
      return;
    }

    const terms = new Map();
    records.forEach((record) => {
      const key = `${record.academic_year}-${record.term}`;
      if (!terms.has(key)) terms.set(key, []);
      terms.get(key).push(record);
    });

    terms.forEach((items) => {
      const heading = makeText("h5", `${items[0].academic_year} · Term ${items[0].term}`);
      section.append(heading);
      const total = items.reduce((sum, item) => sum + Number(item.total_amount), 0);
      section.append(makeText("p", `Total: ${money(total, "UGX")}`));

      const rowHeight = 38;
      const chart = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      chart.setAttribute("viewBox", `0 0 620 ${Math.max(58, items.length * rowHeight + 20)}`);
      chart.setAttribute("role", "img");
      chart.setAttribute(
        "aria-label",
        `${items[0].class_name} ${items[0].academic_year} Term ${items[0].term} fee breakdown totaling ${money(total, "UGX")}`,
      );
      chart.classList.add("assessment-chart", "fee-structure-chart");
      const maximum = Math.max(...items.map((item) => Number(item.total_amount)), 1);
      items.forEach((item, index) => {
        const y = 18 + index * rowHeight;
        const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
        label.setAttribute("x", "0");
        label.setAttribute("y", String(y + 17));
        label.setAttribute("class", "chart-axis-label fee-category-label");
        label.textContent = item.category_name;
        const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        background.setAttribute("x", "190");
        background.setAttribute("y", String(y));
        background.setAttribute("width", "300");
        background.setAttribute("height", "22");
        background.setAttribute("rx", "5");
        background.setAttribute("fill", "#e4eae2");
        const bar = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        bar.setAttribute("x", "190");
        bar.setAttribute("y", String(y));
        bar.setAttribute("width", String(Math.max(0, (Number(item.total_amount) / maximum) * 300)));
        bar.setAttribute("height", "22");
        bar.setAttribute("rx", "5");
        bar.setAttribute("fill", "#075b38");
        const amount = document.createElementNS("http://www.w3.org/2000/svg", "text");
        amount.setAttribute("x", "610");
        amount.setAttribute("y", String(y + 17));
        amount.setAttribute("text-anchor", "end");
        amount.setAttribute("class", "chart-axis-label fee-chart-amount");
        amount.textContent = new Intl.NumberFormat().format(Number(item.total_amount));
        chart.append(label, background, bar, amount);
        const delta = Number(item.adjustment_amount);
        if (delta) {
          section.append(makeText(
            "p",
            `${item.category_name}: ${delta > 0 ? "additional charge" : "waiver"} ${money(Math.abs(delta), "UGX")}.`,
            "muted",
          ));
        }
      });
      section.append(chart);
    });
    parentCard.append(section);
  }

  async function loadParentPortal(session) {
    const profileRows = await portalRequest(`parent_profiles?select=parent_code,full_name&user_id=eq.${encodeURIComponent(session.user.id)}`);
    const parentProfile = profileRows[0];
    if (!parentProfile) throw new Error("Your parent profile is not ready yet. Please contact the school office.");
    parentArea.hidden = false;
    document.getElementById("parent-name").textContent = parentProfile.full_name;
    document.getElementById("parent-code").textContent = parentProfile.parent_code;

    const links = await portalRequest(
      `parent_student_links?select=id,status,requested_at,student_profiles(id,student_code,full_name,class_name)&parent_id=eq.${encodeURIComponent(session.user.id)}&order=requested_at.desc`,
    );
    const childrenList = document.getElementById("linked-students");
    childrenList.replaceChildren();
    if (!links.length) {
      childrenList.append(makeText("p", "No student links yet. Enter a student's STU code to request a link; the school admin must approve it."));
    }
    for (const link of links) {
      const child = link.student_profiles;
      const card = document.createElement("article");
      card.className = "student-card";
      if (link.status === "approved" && child) {
        card.append(
          makeText("h4", child.full_name),
          makeText("p", `${child.class_name} · ${child.student_code}`),
        );
        try {
          const feeStructure = await portalRequest(
            `student_fee_breakdown?select=class_name,academic_year,term,category_name,class_amount,adjustment_amount,total_amount&student_id=eq.${encodeURIComponent(child.id)}&order=academic_year.desc,term.asc,category_name.asc`,
          );
          renderFeeStructure(card, feeStructure);
        } catch (error) {
          card.append(makeText("p", `Fee structure could not be loaded: ${error.message}`, "form-note"));
        }
        try {
          const invoices = await portalRequest(
            `invoices?select=invoice_number,amount_due,amount_paid,currency,status,due_date&student_id=eq.${encodeURIComponent(child.id)}&order=created_at.desc`,
          );
          const invoiceHeading = makeText("strong", "Fee invoices");
          card.append(invoiceHeading);
          if (!invoices.length) {
            card.append(makeText("p", "No fee invoices are currently available."));
          } else {
            const invoiceList = document.createElement("ul");
            invoices.forEach((invoice) => {
              const balance = invoice.amount_due - invoice.amount_paid;
              invoiceList.append(makeText(
                "li",
                `${invoice.invoice_number}: due ${money(balance, invoice.currency)} · ${invoice.status}${invoice.due_date ? ` · due ${invoice.due_date}` : ""}`,
              ));
            });
            card.append(invoiceList);
          }
        } catch (error) {
          card.append(makeText("p", `Fee details could not be loaded: ${error.message}`, "form-note"));
        }
        try {
          const assessments = await portalRequest(
            `student_assessments?select=subject,assessment_name,assessment_date,score,max_score,created_at&student_id=eq.${encodeURIComponent(child.id)}&order=assessment_date.asc,created_at.asc`,
          );
          renderAssessmentTrends(card, assessments);
        } catch (error) {
          card.append(makeText("p", `Progress details could not be loaded: ${error.message}`, "form-note"));
        }
      } else {
        card.append(
          makeText("h4", child ? child.full_name : "Student link request"),
          makeText("p", `Status: ${link.status}. Student details become available after school approval.`),
        );
      }
      childrenList.append(card);
    }
  }

  async function loadAdminPortal(session) {
    adminArea.hidden = false;
    const requests = await portalRequest(
      "parent_student_links?select=id,requested_at,parent_profiles(full_name,parent_code,email),student_profiles(student_code,full_name,class_name)&status=eq.pending&order=requested_at.asc",
    );
    const requestsList = document.getElementById("link-requests");
    requestsList.replaceChildren();
    if (!requests.length) requestsList.append(makeText("p", "No parent link requests are waiting for review."));
    requests.forEach((request) => {
      const item = document.createElement("article");
      item.className = "student-card";
      item.append(
        makeText("h4", `${request.parent_profiles.full_name} (${request.parent_profiles.parent_code})`),
        makeText("p", request.parent_profiles.email),
        makeText("p", `${request.student_profiles.full_name} · ${request.student_profiles.student_code} · ${request.student_profiles.class_name}`),
      );
      ["approved", "rejected"].forEach((status) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button secondary-button";
        button.textContent = status === "approved" ? "Approve link" : "Reject";
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            await portalRequest(`parent_student_links?id=eq.${encodeURIComponent(request.id)}`, {
              method: "PATCH",
              body: { status, reviewed_by: session.user.id, reviewed_at: new Date().toISOString() },
            });
            await loadAdminPortal(session);
          } catch (error) {
            setPortalMessage(portalMessage, error.message, true);
            button.disabled = false;
          }
        });
        item.append(button);
      });
      requestsList.append(item);
    });

    const students = await portalRequest("student_profiles?select=id,student_code,full_name,class_name&order=class_name.asc,full_name.asc");
    const studentList = document.getElementById("admin-students");
    studentList.replaceChildren();
    if (!students.length) studentList.append(makeText("p", "No student records have been added."));
    students.forEach((student) => {
      studentList.append(makeText("li", `${student.student_code} · ${student.full_name} · ${student.class_name}`));
    });
  }

  async function loadPortal() {
    try {
      const session = await currentPortalSession();
      if (!session) {
        signedOutArea.hidden = false;
        return;
      }
      signedOutArea.hidden = true;
      const isAdmin = await isSchoolAdminSession(session);
      const isTeacher = !isAdmin && await isTeacherSession(session);
      const isBursar = !isAdmin && !isTeacher && await isSchoolBursarSession();
      sessionActions.hidden = false;
      document.getElementById("portal-role-label").textContent = isAdmin
        ? `Signed in as school administrator (${session.user.email})`
        : isTeacher
          ? `Signed in as teacher (${session.user.email})`
          : isBursar
            ? `Signed in as bursar (${session.user.email})`
            : `Signed in as parent (${session.user.email})`;
      document.getElementById("staff-account-area").hidden = !isTeacher && !isBursar;
      if (isBursar) {
        document.querySelector("#staff-account-area span").textContent =
          "Manage class fee schedules and individual student adjustments in the bursar application.";
        document.querySelector("#staff-account-area a").href =
          backendConfig.bursarAppUrl || "bursar/index.html";
        document.querySelector("#staff-account-area a").textContent = "Open bursar app";
      }
      parentArea.hidden = isAdmin || isTeacher || isBursar;
      adminArea.hidden = !isAdmin;
      if (isAdmin) {
        await loadAdminPortal(session);
      } else if (isTeacher) {
        signedOutArea.hidden = true;
      } else if (!isBursar) {
        await loadParentPortal(session);
      }
    } catch (error) {
      setPortalMessage(portalMessage, error.message, true);
    }
  }

  document.getElementById("request-link-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      await portalRequest("rpc/request_student_link", {
        method: "POST",
        body: { p_student_code: new FormData(form).get("student_code") },
      });
      setPortalMessage(portalMessage, "If that student code is valid, your request has been sent to the school for approval.");
      form.reset();
      await loadPortal();
    } catch (error) {
      setPortalMessage(portalMessage, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  document.getElementById("admin-student-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(form).entries());
      const students = await portalRequest("student_profiles", {
        method: "POST",
        body: {
          full_name: values.full_name,
          class_name: values.class_name,
          date_of_birth: values.date_of_birth || null,
        },
      });
      setPortalMessage(portalMessage, `Student enrolled. Student code: ${students[0].student_code}`);
      form.reset();
      await loadPortal();
    } catch (error) {
      setPortalMessage(portalMessage, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  document.getElementById("signout-button").addEventListener("click", async () => {
    let remoteSignoutError = null;
    try {
      const session = await currentPortalSession();
      if (session) {
        const response = await fetch(`${backendUrl()}/auth/v1/logout`, {
          method: "POST",
          headers: {
            apikey: backendConfig.supabaseAnonKey,
            Authorization: `Bearer ${session.access_token}`,
          },
        });
        await readApiResponse(response);
      }
    } catch (error) {
      remoteSignoutError = error;
    }
    savePortalSession(null);
    parentArea.hidden = true;
    adminArea.hidden = true;
    sessionActions.hidden = true;
    signedOutArea.hidden = false;
    setPortalMessage(
      portalMessage,
      remoteSignoutError
        ? `Signed out on this device, but server session revocation failed: ${remoteSignoutError.message}`
        : "You are signed out.",
      Boolean(remoteSignoutError),
    );
  });

  loadPortal();
}

const staffPage = document.getElementById("staff-page");
if (staffPage) {
  const staffDirectory = document.getElementById("staff-directory");
  const staffSignedOut = document.getElementById("staff-signed-out");
  const staffAdminTools = document.getElementById("staff-admin-tools");
  const staffAdminMessage = document.getElementById("staff-admin-message");
  const classOptions = [
    "Baby Class", "Middle Class", "Top Class",
    "Primary 1", "Primary 2", "Primary 3", "Primary 4",
    "Primary 5", "Primary 6", "Primary 7",
  ];

  const staffText = (tag, text, className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };

  function makeClassSelect(name, required = true) {
    const select = document.createElement("select");
    select.name = name;
    select.required = required;
    const initial = document.createElement("option");
    initial.value = "";
    initial.textContent = "Select a class";
    select.append(initial);
    classOptions.forEach((className) => {
      const option = document.createElement("option");
      option.value = className;
      option.textContent = className;
      select.append(option);
    });
    return select;
  }

  async function loadPublicStaffDirectory() {
    try {
      const response = await fetch(`${backendUrl()}/rest/v1/rpc/public_staff_directory`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: backendConfig.supabaseAnonKey,
          Authorization: `Bearer ${backendConfig.supabaseAnonKey}`,
        },
        body: "{}",
      });
      const records = await readApiResponse(response);
      staffDirectory.replaceChildren();
      if (!records.length) {
        staffDirectory.append(staffText("p", "No teaching staff have been listed yet."));
        return;
      }
      const grouped = new Map();
      records.forEach((record) => {
        const key = `${record.full_name}\u0000${record.role}\u0000${record.class_name || ""}`;
        if (!grouped.has(key)) grouped.set(key, { ...record, subjects: [] });
        if (record.subject) grouped.get(key).subjects.push(record.subject);
      });
      grouped.forEach((record) => {
        const card = document.createElement("article");
        card.className = "student-card";
        const roleText = record.role === "class_teacher"
          ? `Class teacher · ${record.class_name}`
          : `Subject teacher · ${[...new Set(record.subjects)].join(", ")}`;
        card.append(staffText("h4", record.full_name), staffText("p", roleText));
        staffDirectory.append(card);
      });
    } catch (error) {
      staffDirectory.textContent = error.message;
      staffDirectory.dataset.state = "error";
    }
  }

  async function loadAdminStaff() {
    const teachers = await portalRequest(
      "teacher_profiles?select=user_id,teacher_code,full_name,email,whatsapp_number,role,class_name,active,whatsapp_delivery_status,whatsapp_error&order=full_name.asc",
    );
    const assignments = await portalRequest(
      "teacher_subject_assignments?select=teacher_id,class_name,subject&order=class_name.asc,subject.asc",
    );
    const namesPanel = document.getElementById("admin-staff-names");
    const codesPanel = document.getElementById("admin-staff-codes");
    namesPanel.replaceChildren();
    codesPanel.replaceChildren();
    if (!teachers.length) {
      namesPanel.append(staffText("p", "No teachers have been registered."));
      codesPanel.append(staffText("p", "No staff codes are available."));
      return;
    }

    teachers.forEach((teacher) => {
      const teacherAssignments = assignments.filter((assignment) => assignment.teacher_id === teacher.user_id);
      const assignmentSummary = teacher.role === "class_teacher"
        ? `Class teacher · ${teacher.class_name}`
        : `Subject teacher · ${teacherAssignments.map((item) => `${item.subject} (${item.class_name})`).join(", ")}`;
      const nameCard = document.createElement("article");
      nameCard.className = "student-card";
      nameCard.append(
        staffText("h4", teacher.full_name),
        staffText("p", `${assignmentSummary} · ${teacher.active ? "Active" : "Inactive"}`),
        staffText("p", teacher.email),
      );
      namesPanel.append(nameCard);

      const codeCard = document.createElement("article");
      codeCard.className = "student-card";
      codeCard.append(
        staffText("h4", `${teacher.full_name} · ${teacher.teacher_code}`),
        staffText("p", `${teacher.whatsapp_number} · WhatsApp: ${teacher.whatsapp_delivery_status}`),
      );
      if (teacher.whatsapp_error) {
        codeCard.append(staffText("p", `Delivery note: ${teacher.whatsapp_error}`, "form-note"));
      }
      const resendButton = document.createElement("button");
      resendButton.type = "button";
      resendButton.className = "button secondary-button";
      resendButton.textContent = "Send staff ID by WhatsApp";
      resendButton.addEventListener("click", async () => {
        resendButton.disabled = true;
        try {
          const result = await callAuthenticatedFunction("register-teacher", {
            action: "resend",
            teacher_id: teacher.user_id,
          });
          setPortalMessage(
            staffAdminMessage,
            result.whatsapp_delivery_status === "sent"
              ? `Staff ID ${result.teacher_code} sent by WhatsApp.`
              : `Staff ID ${result.teacher_code} remains visible here for manual delivery. WhatsApp status: ${result.whatsapp_delivery_status}.`,
            result.whatsapp_delivery_status !== "sent",
          );
          await loadAdminStaff();
        } catch (error) {
          setPortalMessage(staffAdminMessage, error.message, true);
        } finally {
          resendButton.disabled = false;
        }
      });
      codeCard.append(resendButton);
      codesPanel.append(codeCard);
    });
  }

  const roleSelect = document.getElementById("teacher-role");
  const classTeacherAssignment = document.getElementById("class-teacher-assignment");
  const subjectTeacherAssignments = document.getElementById("subject-teacher-assignments");
  const subjectAssignmentRows = document.getElementById("subject-assignment-rows");
  const classTeacherClassSelect = document.querySelector('#class-teacher-assignment select[name="class_name"]');

  function addSubjectAssignmentRow() {
    const row = document.createElement("div");
    row.className = "assignment-row";
    const classLabel = document.createElement("label");
    classLabel.textContent = "Class";
    classLabel.append(makeClassSelect("assignment_class[]"));
    const subjectLabel = document.createElement("label");
    subjectLabel.textContent = "Subject";
    const subjectInput = document.createElement("input");
    subjectInput.name = "assignment_subject[]";
    subjectInput.required = true;
    subjectInput.maxLength = 80;
    subjectInput.minLength = 2;
    subjectLabel.append(subjectInput);
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "button secondary-button";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => row.remove());
    row.append(classLabel, subjectLabel, removeButton);
    subjectAssignmentRows.append(row);
  }

  function updateTeacherRoleFields() {
    const classTeacher = roleSelect.value === "class_teacher";
    classTeacherAssignment.hidden = !classTeacher;
    subjectTeacherAssignments.hidden = classTeacher;
    classTeacherClassSelect.required = classTeacher;
    subjectAssignmentRows.querySelectorAll("select,input").forEach((input) => {
      input.required = !classTeacher;
    });
  }

  roleSelect.addEventListener("change", updateTeacherRoleFields);
  document.getElementById("add-subject-assignment").addEventListener("click", addSubjectAssignmentRow);
  addSubjectAssignmentRow();
  updateTeacherRoleFields();

  document.querySelectorAll("[data-staff-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      const showCodes = button.dataset.staffTab === "codes";
      document.getElementById("staff-name-panel").hidden = showCodes;
      document.getElementById("staff-code-panel").hidden = !showCodes;
      document.querySelectorAll("[data-staff-tab]").forEach((tab) => {
        tab.setAttribute("aria-selected", String(tab === button));
      });
    });
  });

  document.getElementById("teacher-registration-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const values = Object.fromEntries(new FormData(form).entries());
    const payload = {
      full_name: values.full_name,
      email: values.email,
      whatsapp_number: values.whatsapp_number,
      whatsapp_consent: values.whatsapp_consent === "on",
      role: values.role,
    };
    if (values.role === "class_teacher") {
      payload.class_name = values.class_name;
    } else {
      const classes = [...form.querySelectorAll('[name="assignment_class[]"]')];
      const subjects = [...form.querySelectorAll('[name="assignment_subject[]"]')];
      payload.assignments = classes.map((classSelect, index) => ({
        class_name: classSelect.value,
        subject: subjects[index].value,
      }));
    }

    button.disabled = true;
    setPortalMessage(staffAdminMessage, "Inviting teacher and assigning staff ID...");
    try {
      const result = await callAuthenticatedFunction("register-teacher", payload);
      const deliveryMessage = result.whatsapp_delivery_status === "sent"
        ? `Staff ID ${result.teacher_code} sent by WhatsApp.`
        : `Staff ID ${result.teacher_code} was created, but WhatsApp status is ${result.whatsapp_delivery_status}. The head administrator can give the code manually.`;
      setPortalMessage(staffAdminMessage, `Teacher invited by email. ${deliveryMessage}`, result.whatsapp_delivery_status !== "sent");
      form.reset();
      subjectAssignmentRows.replaceChildren();
      addSubjectAssignmentRow();
      updateTeacherRoleFields();
      try {
        await loadAdminStaff();
      } catch (error) {
        setPortalMessage(
          staffAdminMessage,
          `Teacher registered with staff ID ${result.teacher_code}, but the staff list could not be refreshed: ${error.message}`,
          true,
        );
      }
    } catch (error) {
      setPortalMessage(staffAdminMessage, error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  async function initializeStaffPage() {
    await loadPublicStaffDirectory();
    try {
      const session = await currentPortalSession();
      if (!session) {
        staffSignedOut.hidden = false;
        return;
      }
      const isAdmin = await portalRequest("rpc/is_school_admin", { method: "POST", body: {} });
      if (!isAdmin) {
        staffSignedOut.hidden = false;
        staffSignedOut.querySelector(".notice span").textContent = "These staff-management controls are restricted to the head administrator.";
        return;
      }
      staffAdminTools.hidden = false;
      await loadAdminStaff();
    } catch (error) {
      setPortalMessage(staffAdminMessage, error.message, true);
      staffSignedOut.hidden = false;
    }
  }

  initializeStaffPage();
}

const teacherPortal = document.getElementById("teacher-portal");
if (teacherPortal) {
  const signedOut = document.getElementById("teacher-signed-out");
  const setupPanel = document.getElementById("teacher-invite-setup");
  const dashboard = document.getElementById("teacher-dashboard");
  const teacherMessage = document.getElementById("teacher-message");
  let teacherProfile = null;
  let teacherAssignments = [];
  let teacherSession = null;
  let editingAssessmentId = null;
  let assessmentListRequest = 0;

  const teacherText = (tag, text, className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };

  async function loadTeacherRoster() {
    const roster = document.getElementById("teacher-roster");
    const students = await portalRequest(
      `student_profiles?select=id,student_code,full_name,class_name&active=eq.true&class_name=eq.${encodeURIComponent(teacherProfile.class_name)}&order=full_name.asc`,
    );
    roster.replaceChildren();
    const heading = teacherText("h4", `${teacherProfile.class_name} · ${students.length} active students`);
    roster.append(heading);
    if (!students.length) {
      roster.append(teacherText("p", "No active students are enrolled in this class."));
      return;
    }
    students.forEach((student) => {
      const card = document.createElement("article");
      card.className = "student-card roster-row";
      card.append(
        teacherText("h4", student.full_name),
        teacherText("p", `${student.student_code} · ${student.class_name}`),
      );
      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "button secondary-button";
      removeButton.textContent = "Mark no longer active";
      removeButton.addEventListener("click", async () => {
        removeButton.disabled = true;
        try {
          await portalRequest(
            `student_profiles?id=eq.${encodeURIComponent(student.id)}&class_name=eq.${encodeURIComponent(teacherProfile.class_name)}`,
            { method: "PATCH", body: { active: false } },
          );
          await loadTeacherRoster();
          await loadTeacherStudentOptions();
          setPortalMessage(teacherMessage, `${student.full_name} is now marked inactive in this class.`);
        } catch (error) {
          setPortalMessage(teacherMessage, error.message, true);
          removeButton.disabled = false;
        }
      });
      card.append(removeButton);
      roster.append(card);
    });
  }

  function selectedTeacherAssignment() {
    const assignmentSelect = document.getElementById("assessment-assignment");
    return teacherAssignments.find((assignment) => assignment.id === assignmentSelect.value) || null;
  }

  async function loadTeacherStudentOptions() {
    const studentSelect = document.getElementById("assessment-student");
    const className = teacherProfile.role === "class_teacher"
      ? teacherProfile.class_name
      : (selectedTeacherAssignment() || {}).class_name;
    studentSelect.replaceChildren();
    if (!className) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "Choose a class and subject first";
      studentSelect.append(option);
      await loadTeacherAssessmentList();
      return;
    }
    const students = await portalRequest(
      `student_profiles?select=id,student_code,full_name&active=eq.true&class_name=eq.${encodeURIComponent(className)}&order=full_name.asc`,
    );
    const initial = document.createElement("option");
    initial.value = "";
    initial.textContent = students.length ? "Select a student" : "No active students in this class";
    studentSelect.append(initial);
    students.forEach((student) => {
      const option = document.createElement("option");
      option.value = student.id;
      option.textContent = `${student.full_name} · ${student.student_code}`;
      studentSelect.append(option);
    });
    await loadTeacherAssessmentList();
  }

  function selectedAssessmentSubject() {
    if (!teacherProfile) return "";
    return teacherProfile.role === "class_teacher"
      ? document.getElementById("class-teacher-subject").value.trim()
      : (selectedTeacherAssignment() || {}).subject || "";
  }

  function cancelAssessmentEdit() {
    if (!editingAssessmentId) return;
    editingAssessmentId = null;
    const form = document.getElementById("teacher-assessment-form");
    form.elements.assessment_name.value = "";
    form.elements.assessment_date.value = "";
    form.elements.score.value = "";
    form.elements.max_score.value = "";
    form.querySelector('button[type="submit"]').textContent = "Save assessment";
    document.getElementById("teacher-assessment-cancel").hidden = true;
  }

  async function loadTeacherAssessmentList() {
    const list = document.getElementById("teacher-assessment-list");
    const requestId = ++assessmentListRequest;
    const studentId = document.getElementById("assessment-student").value;
    const subject = selectedAssessmentSubject();
    list.replaceChildren();
    delete list.dataset.state;
    if (!studentId || !subject) {
      list.append(teacherText("p", "Select a student and subject to view marks."));
      return true;
    }

    try {
      const records = await portalRequest(
        `student_assessments?select=id,student_id,teacher_id,subject,assessment_name,assessment_date,score,max_score&student_id=eq.${encodeURIComponent(studentId)}&subject=eq.${encodeURIComponent(subject)}&order=assessment_date.desc,created_at.desc`,
      );
      if (
        requestId !== assessmentListRequest
        || document.getElementById("assessment-student").value !== studentId
        || selectedAssessmentSubject() !== subject
      ) return true;
      if (!records.length) {
        list.append(teacherText("p", "No assessments are recorded for this student and subject."));
        return true;
      }
      records.forEach((record) => {
        const card = document.createElement("article");
        card.className = "student-card";
        const percentage = (Number(record.score) / Number(record.max_score)) * 100;
        card.append(
          teacherText("h4", `${record.assessment_name} · ${record.assessment_date}`),
          teacherText("p", `${record.score} / ${record.max_score} (${percentage.toFixed(1)}%)`),
        );
        const editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "button secondary-button";
        editButton.textContent = "Edit mark";
        editButton.addEventListener("click", () => {
          editingAssessmentId = record.id;
          const form = document.getElementById("teacher-assessment-form");
          form.elements.assessment_name.value = record.assessment_name;
          form.elements.assessment_date.value = record.assessment_date;
          form.elements.score.value = record.score;
          form.elements.max_score.value = record.max_score;
          form.querySelector('button[type="submit"]').textContent = "Update assessment";
          document.getElementById("teacher-assessment-cancel").hidden = false;
          setPortalMessage(teacherMessage, `Editing ${record.assessment_name}.`);
        });
        card.append(editButton);
        list.append(card);
      });
      delete list.dataset.state;
      return true;
    } catch (error) {
      if (requestId !== assessmentListRequest) return true;
      list.textContent = error.message;
      list.dataset.state = "error";
      setPortalMessage(teacherMessage, error.message, true);
      return false;
    }
  }

  async function loadTeacherDashboard() {
    const rows = await portalRequest(
      `teacher_profiles?select=user_id,teacher_code,full_name,role,class_name,active&user_id=eq.${encodeURIComponent(teacherSession.user.id)}`,
    );
    teacherProfile = rows[0];
    if (!teacherProfile) throw new Error("This sign-in does not have a teacher profile. Contact the head administrator.");
    if (!teacherProfile.active) throw new Error("This teacher account is inactive. Contact the head administrator.");

    teacherAssignments = await portalRequest(
      `teacher_subject_assignments?select=id,class_name,subject&teacher_id=eq.${encodeURIComponent(teacherProfile.user_id)}&order=class_name.asc,subject.asc`,
    );
    document.getElementById("teacher-heading").textContent = teacherProfile.full_name;
    document.getElementById("teacher-code").textContent = teacherProfile.teacher_code;
    const roleSummary = teacherProfile.role === "class_teacher"
      ? `Class teacher · ${teacherProfile.class_name}`
      : `Subject teacher · ${teacherAssignments.length} class/subject assignment${teacherAssignments.length === 1 ? "" : "s"}`;
    document.getElementById("teacher-role-summary").textContent = roleSummary;
    const assignmentSummary = teacherProfile.role === "class_teacher"
      ? `You are assigned to ${teacherProfile.class_name}. You may enter or edit marks for this class and manage its active roster.`
      : `You may enter or edit marks only for your assigned subjects: ${teacherAssignments.map((item) => `${item.subject} (${item.class_name})`).join(", ")}.`;
    document.getElementById("teacher-assignment-summary").textContent = assignmentSummary;

    const assignmentSelect = document.getElementById("assessment-assignment");
    const assignmentField = document.getElementById("assessment-assignment-field");
    const subjectField = document.getElementById("class-teacher-subject-field");
    const classRosterPanel = document.getElementById("teacher-roster-panel");
    assignmentSelect.replaceChildren();
    if (teacherProfile.role === "class_teacher") {
      assignmentField.hidden = true;
      assignmentSelect.required = false;
      subjectField.hidden = false;
      classRosterPanel.hidden = false;
      if (!document.getElementById("class-teacher-subject").required) {
        document.getElementById("class-teacher-subject").required = true;
      }
      await loadTeacherRoster();
    } else {
      assignmentField.hidden = false;
      assignmentSelect.required = true;
      subjectField.hidden = true;
      document.getElementById("class-teacher-subject").required = false;
      classRosterPanel.hidden = true;
      teacherAssignments.forEach((assignment) => {
        const option = document.createElement("option");
        option.value = assignment.id;
        option.textContent = `${assignment.class_name} · ${assignment.subject}`;
        assignmentSelect.append(option);
      });
    }
    await loadTeacherStudentOptions();
    signedOut.hidden = true;
    setupPanel.hidden = true;
    dashboard.hidden = false;
  }

  async function initializeTeacherPortal() {
    try {
      teacherSession = await currentPortalSession();
      if (localStorage.getItem("collm-account-setup-required") === "true") {
        if (!teacherSession) {
          throw new Error("This invitation has expired. Ask the head administrator to send a new one.");
        }
        signedOut.hidden = true;
        setupPanel.hidden = false;
        return;
      }
      if (!teacherSession) {
        signedOut.hidden = false;
        return;
      }
      await loadTeacherDashboard();
    } catch (error) {
      signedOut.hidden = false;
      setPortalMessage(document.getElementById("auth-message"), error.message, true);
    }
  }

  document.getElementById("teacher-password-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      await updateAuthenticatedPassword(new FormData(form).get("password"));
      localStorage.removeItem("collm-account-setup-required");
      setPortalMessage(document.getElementById("teacher-setup-message"), "Password set. Loading your teacher portal.");
      teacherSession = await currentPortalSession();
      await loadTeacherDashboard();
    } catch (error) {
      setPortalMessage(document.getElementById("teacher-setup-message"), error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  document.getElementById("assessment-assignment").addEventListener("change", () => {
    cancelAssessmentEdit();
    loadTeacherStudentOptions().catch((error) => setPortalMessage(teacherMessage, error.message, true));
  });
  document.getElementById("assessment-student").addEventListener("change", () => {
    cancelAssessmentEdit();
    loadTeacherAssessmentList();
  });
  document.getElementById("class-teacher-subject").addEventListener("change", () => {
    cancelAssessmentEdit();
    loadTeacherAssessmentList();
  });
  document.getElementById("teacher-assessment-cancel").addEventListener("click", () => {
    cancelAssessmentEdit();
    loadTeacherAssessmentList();
    setPortalMessage(teacherMessage, "Assessment edit cancelled.");
  });

  document.getElementById("teacher-assessment-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form).entries());
    const submitButton = form.querySelector('button[type="submit"]');
    const assignment = teacherProfile && teacherProfile.role === "subject_teacher"
      ? selectedTeacherAssignment()
      : null;
    const subject = teacherProfile && teacherProfile.role === "class_teacher"
      ? values.class_teacher_subject.trim()
      : assignment && assignment.subject;
    const score = Number(values.score);
    const maxScore = Number(values.max_score);
    if (!subject || !Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0 || score < 0 || score > maxScore) {
      setPortalMessage(teacherMessage, "Enter an assigned subject and a score no greater than the maximum score.", true);
      return;
    }
    submitButton.disabled = true;
    try {
      const assessmentValues = {
        student_id: values.student_id,
        subject,
        assessment_name: values.assessment_name,
        assessment_date: values.assessment_date,
        score,
        max_score: maxScore,
      };
      if (!editingAssessmentId) assessmentValues.teacher_id = teacherProfile.user_id;
      await portalRequest(
        editingAssessmentId
          ? `student_assessments?id=eq.${encodeURIComponent(editingAssessmentId)}`
          : "student_assessments",
        {
          method: editingAssessmentId ? "PATCH" : "POST",
          body: assessmentValues,
        },
      );
      const wasEditing = Boolean(editingAssessmentId);
      cancelAssessmentEdit();
      form.elements.assessment_name.value = "";
      form.elements.assessment_date.value = "";
      form.elements.score.value = "";
      form.elements.max_score.value = "";
      const listLoaded = await loadTeacherAssessmentList();
      if (listLoaded) {
        setPortalMessage(teacherMessage, wasEditing ? "Assessment updated." : "Assessment saved.");
      } else {
        setPortalMessage(
          teacherMessage,
          `${wasEditing ? "Assessment updated" : "Assessment saved"}, but the list could not be refreshed.`,
          true,
        );
      }
    } catch (error) {
      setPortalMessage(teacherMessage, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  document.getElementById("teacher-enroll-student-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitButton = form.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(form).entries());
      const rows = await portalRequest("student_profiles", {
        method: "POST",
        body: {
          full_name: values.full_name,
          class_name: teacherProfile.class_name,
          date_of_birth: values.date_of_birth || null,
        },
      });
      setPortalMessage(teacherMessage, `${rows[0].full_name} added. Student code: ${rows[0].student_code}`);
      form.reset();
      await loadTeacherRoster();
      await loadTeacherStudentOptions();
    } catch (error) {
      setPortalMessage(teacherMessage, error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  document.querySelectorAll("[data-teacher-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      const showCode = button.dataset.teacherTab === "code";
      document.getElementById("teacher-name-panel").hidden = showCode;
      document.getElementById("teacher-code-panel").hidden = !showCode;
      document.querySelectorAll("[data-teacher-tab]").forEach((tab) => {
        tab.setAttribute("aria-selected", String(tab === button));
      });
    });
  });

  document.getElementById("teacher-signout").addEventListener("click", async () => {
    let remoteError = null;
    try {
      const session = await currentPortalSession();
      if (session) {
        const response = await fetch(`${backendUrl()}/auth/v1/logout`, {
          method: "POST",
          headers: {
            apikey: backendConfig.supabaseAnonKey,
            Authorization: `Bearer ${session.access_token}`,
          },
        });
        await readApiResponse(response);
      }
    } catch (error) {
      remoteError = error;
    }
    savePortalSession(null);
    localStorage.removeItem("collm-account-setup-required");
    dashboard.hidden = true;
    signedOut.hidden = false;
    setPortalMessage(
      document.getElementById("auth-message"),
      remoteError ? `Signed out on this device; server sign-out failed: ${remoteError.message}` : "You are signed out.",
      Boolean(remoteError),
    );
  });

  initializeTeacherPortal();
}