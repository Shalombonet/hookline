// This file powers the dashboard using the existing cookie-authenticated API.

let activeProjectId = "";
let accountEmail = "";
let deliveryStatusFilter = "";
const maximumRetryCount = 5;
const authenticatedSessionHintKey = "hookline.authenticated";
const demoRetryEndpointDescription = "Retry and failure demo";

// Describes an API error without hiding its HTTP status.
class ApiError extends Error {
  // Keeps the request status available to authentication and error handling.
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Sends one same-origin API request with the dashboard's CSRF and project headers.
async function requestApi(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const method = options.method || "GET";

  headers.set("Accept", "application/json");
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  if (method !== "GET" && method !== "HEAD") {
    headers.set("X-Requested-With", "hookline");
  }
  if (activeProjectId && path.startsWith("/v1/")) {
    headers.set("X-Project-Id", activeProjectId);
  }

  const response = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: "same-origin",
  });
  const result = await response.json();

  if (!response.ok) {
    throw new ApiError(response.status, result.error || "The request could not be completed.");
  }

  return result;
}

// Shows an API or validation message in the relevant live region.
function showMessage(elementId, message, isSuccess = false) {
  const messageElement = document.getElementById(elementId);
  messageElement.textContent = message;
  messageElement.classList.toggle("success", isSuccess);
}

// Shows the requested account screen and hides the private project workspace.
function showAuthScreen(screen = "login") {
  document.getElementById("login-screen").hidden = screen !== "login";
  document.getElementById("register-screen").hidden = screen !== "register";
  document.getElementById("dashboard-screen").hidden = true;
}

// Shows the private project workspace after the account has authenticated.
function showDashboardScreen() {
  document.getElementById("login-screen").hidden = true;
  document.getElementById("register-screen").hidden = true;
  document.getElementById("dashboard-screen").hidden = false;
  document.getElementById("account-email").textContent = accountEmail;
}

// Loads the signed-in account and its projects when the page opens.
async function loadDashboard() {
  if (window.localStorage.getItem(authenticatedSessionHintKey) !== "true") {
    showAuthScreen(window.location.hash === "#register" ? "register" : "login");
    return;
  }

  let result;
  try {
    result = await requestApi("/auth/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      window.localStorage.removeItem(authenticatedSessionHintKey);
      showAuthScreen(window.location.hash === "#register" ? "register" : "login");
      return;
    }

    showAuthScreen("login");
    showMessage("login-message", getErrorMessage(error));
    return;
  }

  accountEmail = result.user.email;
  window.localStorage.setItem(authenticatedSessionHintKey, "true");
  showDashboardScreen();
  try {
    await loadProjects();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Returns a readable error message for expected and unexpected request failures.
function getErrorMessage(error) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

// Sends valid credentials and shows a useful loading state while the server responds.
async function submitAuthentication(path, event, screen) {
  event.preventDefault();
  const isRegistration = screen === "register";
  const emailId = isRegistration ? "register-email" : "auth-email";
  const passwordId = isRegistration ? "register-password" : "auth-password";
  const submitId = isRegistration ? "register-submit" : "login-submit";
  const messageId = isRegistration ? "register-message" : "login-message";
  const button = document.getElementById(submitId);
  const originalLabel = button.textContent;
  showMessage(messageId, "");
  button.disabled = true;
  button.textContent = isRegistration ? "Creating account..." : "Logging in...";
  const credentials = {
    email: document.getElementById(emailId).value.trim(),
    password: document.getElementById(passwordId).value,
  };

  let result;
  try {
    result = await requestApi(path, {
      method: "POST",
      body: JSON.stringify(credentials),
    });
  } catch (error) {
    if (!isRegistration && error instanceof ApiError && error.status === 401) {
      showMessage(messageId, "Email or password is incorrect.");
    } else if (!isRegistration && error instanceof ApiError && error.status === 400) {
      showMessage(messageId, "Email or password is incorrect.");
    } else {
      showMessage(messageId, getErrorMessage(error));
    }
    button.disabled = false;
    button.textContent = originalLabel;
    return;
  }

  accountEmail = result.user.email;
  window.localStorage.setItem(authenticatedSessionHintKey, "true");
  document.getElementById("auth-password").value = "";
  document.getElementById("register-password").value = "";
  document.getElementById("register-confirm-password").value = "";
  window.history.replaceState(null, "", window.location.pathname);
  showDashboardScreen();
  try {
    await loadProjects();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

// Handles the sign-in form without storing the password in browser storage.
async function handleSignIn(event) {
  const email = document.getElementById("auth-email");
  const password = document.getElementById("auth-password");
  const emailError = email.validity.valid ? "" : "Enter a valid email address.";
  const passwordError = password.value.length === 0 ? "Enter your password." : "";
  document.getElementById("login-email-error").textContent = emailError;
  document.getElementById("login-email-error").hidden = emailError.length === 0;
  document.getElementById("login-password-error").textContent = passwordError;
  document.getElementById("login-password-error").hidden = passwordError.length === 0;
  email.setAttribute("aria-invalid", String(emailError.length > 0));
  password.setAttribute("aria-invalid", String(passwordError.length > 0));
  if (emailError || passwordError) {
    event.preventDefault();
    return;
  }

  await submitAuthentication("/auth/login", event, "login");
}

// Checks registration fields and reports each validation problem beside its field.
function validateRegistrationForm() {
  const email = document.getElementById("register-email");
  const password = document.getElementById("register-password");
  const confirmation = document.getElementById("register-confirm-password");
  const errors = {
    email: email.validity.valid ? "" : "Enter a valid email address.",
    password: password.value.length < 8
      ? "Use at least 8 characters."
      : new TextEncoder().encode(password.value).length > 72
        ? "Password must not exceed 72 UTF-8 bytes."
        : "",
    confirmation: confirmation.value !== password.value ? "Passwords do not match." : "",
  };
  const fields = [
    [email, "register-email-error", errors.email],
    [password, "register-password-error", errors.password],
    [confirmation, "register-confirm-error", errors.confirmation],
  ];

  for (const [field, errorId, message] of fields) {
    document.getElementById(errorId).textContent = message;
    document.getElementById(errorId).hidden = message.length === 0;
    field.setAttribute("aria-invalid", String(message.length > 0));
  }

  return Object.values(errors).every((message) => message.length === 0);
}

// Creates an account only after email and matching password checks pass.
async function handleRegister(event) {
  event.preventDefault();
  if (!validateRegistrationForm()) {
    return;
  }

  await submitAuthentication("/auth/register", event, "register");
}

// Shows or hides a password while keeping the toggle accessible to assistive technology.
function handlePasswordVisibilityToggle(event) {
  const button = event.currentTarget;
  const password = document.getElementById(button.dataset.passwordTarget);
  const isVisible = password.type === "text";
  password.type = isVisible ? "password" : "text";
  button.setAttribute("aria-label", isVisible ? "Show password" : "Hide password");
  button.setAttribute("aria-pressed", String(!isVisible));
  button.textContent = isVisible ? "Show" : "Hide";
}

// Follows the login/register hash links only while the account is signed out.
function handleAuthHashChange() {
  if (document.getElementById("dashboard-screen").hidden) {
    showAuthScreen(window.location.hash === "#register" ? "register" : "login");
  }
}

// Ends the account session and returns to the sign-in screen.
async function handleLogout() {
  try {
    await requestApi("/auth/logout", { method: "POST" });
    accountEmail = "";
    activeProjectId = "";
    window.localStorage.removeItem(authenticatedSessionHintKey);
    window.location.hash = "login";
    showAuthScreen("login");
    showMessage("login-message", "You have signed out.", true);
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Loads only projects belonging to the signed-in account and selects one for the dashboard.
async function loadProjects() {
  const loadingState = document.getElementById("loading-state");
  const selector = document.getElementById("project-select");
  const noProjects = document.getElementById("no-projects");
  const projectSections = document.getElementById("project-sections");

  loadingState.hidden = false;
  try {
    const result = await requestApi("/projects");
    selector.replaceChildren();
    for (const project of result.projects) {
      const option = document.createElement("option");
      option.value = project.id;
      option.textContent = project.name;
      selector.append(option);
    }

    noProjects.hidden = result.projects.length !== 0;
    projectSections.hidden = result.projects.length === 0;
    if (result.projects.length === 0) {
      activeProjectId = "";
      clearProjectLists();
      return;
    }

    let savedProjectExists = false;
    for (const project of result.projects) {
      if (project.id === activeProjectId) {
        savedProjectExists = true;
      }
    }
    activeProjectId = savedProjectExists ? activeProjectId : result.projects[0].id;
    selector.value = activeProjectId;
    await loadProjectData();
  } finally {
    loadingState.hidden = true;
  }
}

// Clears project information when no project is selected.
function clearProjectLists() {
  document.getElementById("endpoints-list").replaceChildren();
  document.getElementById("events-list").replaceChildren();
  document.getElementById("deliveries-list").replaceChildren();
  document.getElementById("endpoint-count").textContent = "0";
}

// Loads endpoints, events, and deliveries for the currently selected project.
async function loadProjectData() {
  if (!activeProjectId) {
    clearProjectLists();
    return;
  }

  await Promise.all([loadEndpoints(), loadEvents(), loadDeliveries()]);
}

// Loads endpoint metadata without requesting any stored signing secrets.
async function loadEndpoints() {
  const result = await requestApi("/v1/endpoints");
  renderEndpoints(result.endpoints);
}

// Renders each endpoint with its current enabled state and safe management actions.
function renderEndpoints(endpoints) {
  const list = document.getElementById("endpoints-list");
  list.replaceChildren();
  document.getElementById("endpoint-count").textContent = String(endpoints.length);
  document.getElementById("endpoints-empty").hidden = endpoints.length !== 0;

  for (const endpoint of endpoints) {
    const card = document.createElement("article");
    card.className = "item-card";

    const top = document.createElement("div");
    top.className = "item-top";
    const title = document.createElement("div");
    title.className = "item-title";
    title.textContent = endpoint.description || endpoint.url;
    const state = document.createElement("span");
    state.className = "endpoint-state";
    state.textContent = endpoint.enabled ? "Enabled" : "Disabled";
    top.append(title, state);

    const subtitle = document.createElement("div");
    subtitle.className = "item-subtitle";
    subtitle.textContent = `${endpoint.url} · ${endpoint.event_types.length ? endpoint.event_types.join(", ") : "all event types"}`;

    const urlForm = document.createElement("form");
    urlForm.className = "inline-form endpoint-edit";
    urlForm.dataset.endpointId = endpoint.id;
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.value = endpoint.url;
    urlInput.required = true;
    urlInput.maxLength = 2048;
    urlInput.setAttribute("aria-label", "Updated endpoint URL");
    const saveUrlButton = document.createElement("button");
    saveUrlButton.type = "submit";
    saveUrlButton.className = "button button-secondary";
    saveUrlButton.textContent = "Save URL";
    urlForm.append(urlInput, saveUrlButton);
    urlForm.addEventListener("submit", handleEndpointUrlUpdate);

    const actions = document.createElement("div");
    actions.className = "item-actions";
    const toggleButton = makeActionButton(endpoint.enabled ? "Disable" : "Enable", "toggle", endpoint.id);
    const testButton = makeActionButton("Send test", "test", endpoint.id);
    testButton.disabled = !endpoint.enabled;
    actions.append(toggleButton, testButton, makeActionButton("Rotate secret", "rotate", endpoint.id));
    card.append(top, subtitle, urlForm);
    const demoMode = getDemoEndpointMode(endpoint);
    if (demoMode) {
      card.append(createDemoFailureSetting(endpoint, demoMode));
    }
    card.append(actions);
    list.append(card);
  }
}

// Returns the supported failure mode only for the seeded demo retry endpoint.
function getDemoEndpointMode(endpoint) {
  if (endpoint.description !== demoRetryEndpointDescription) {
    return "";
  }

  const pathSegments = new URL(endpoint.url).pathname.split("/");
  const mode = pathSegments.at(-1);
  if (
    pathSegments.at(-4) !== "demo" ||
    pathSegments.at(-3) !== "receiver" ||
    pathSegments.at(-2) !== endpoint.id ||
    (mode !== "success" && mode !== "fail")
  ) {
    return "";
  }

  return mode;
}

// Adds a failure switch only to the seeded demo retry endpoint.
function createDemoFailureSetting(endpoint, mode) {
  const setting = document.createElement("section");
  setting.className = "demo-setting";
  const label = document.createElement("label");
  label.className = "demo-toggle";
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.checked = mode === "fail";
  toggle.dataset.resourceId = endpoint.id;
  toggle.dataset.endpointUrl = endpoint.url;
  toggle.setAttribute("aria-label", "Simulate failure (demo endpoint only)");
  toggle.addEventListener("change", handleDemoFailureToggle);
  const text = document.createElement("span");
  text.textContent = "Simulate failure (demo endpoint only)";
  const explanation = document.createElement("p");
  explanation.textContent = "When enabled, this endpoint returns HTTP 500 so you can watch retries.";
  label.append(toggle, text);
  setting.append(label, explanation);
  return setting;
}

// Switches the seeded demo receiver between success and HTTP 500 using the existing endpoint route.
async function handleDemoFailureToggle(event) {
  const toggle = event.currentTarget;
  const shouldFail = toggle.checked;
  const nextMode = shouldFail ? "fail" : "success";
  const endpoint = {
    id: toggle.dataset.resourceId,
    description: demoRetryEndpointDescription,
    url: toggle.dataset.endpointUrl,
  };
  const currentMode = getDemoEndpointMode(endpoint);

  if (!currentMode) {
    toggle.checked = !shouldFail;
    showMessage("dashboard-message", "The demo endpoint URL does not use a supported mode.");
    return;
  }

  const endpointUrl = new URL(endpoint.url);
  const pathSegments = endpointUrl.pathname.split("/");
  pathSegments[pathSegments.length - 1] = nextMode;
  endpointUrl.pathname = pathSegments.join("/");
  toggle.disabled = true;

  try {
    await requestApi(`/v1/endpoints/${encodeURIComponent(endpoint.id)}`, {
      method: "PATCH",
      body: JSON.stringify({ url: endpointUrl.toString() }),
    });
    await loadEndpoints();
    showMessage(
      "dashboard-message",
      shouldFail ? "The demo endpoint will return HTTP 500." : "The demo endpoint will return HTTP 200.",
      true,
    );
  } catch (error) {
    toggle.checked = !shouldFail;
    toggle.disabled = false;
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Creates a button with action details without embedding user data in HTML.
function makeActionButton(label, action, resourceId) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button button-secondary";
  button.textContent = label;
  button.dataset.action = action;
  button.dataset.resourceId = resourceId;
  button.addEventListener("click", handleResourceAction);
  return button;
}

// Loads the newest events for the selected project.
async function loadEvents() {
  const result = await requestApi("/v1/events?limit=10");
  renderEvents(result.events);
}

// Renders event rows with a button to inspect their delivery statuses.
function renderEvents(events) {
  const list = document.getElementById("events-list");
  list.replaceChildren();
  document.getElementById("events-empty").hidden = events.length !== 0;

  for (const event of events) {
    const card = document.createElement("article");
    card.className = "item-card";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "event-link";
    button.dataset.eventId = event.id;
    button.setAttribute("aria-label", `View ${event.type} event details`);
    button.addEventListener("click", handleEventSelection);

    const title = document.createElement("div");
    title.className = "item-title";
    title.textContent = event.type;
    const subtitle = document.createElement("div");
    subtitle.className = "item-subtitle";
    subtitle.textContent = `${formatDate(event.created_at)} · ${event.id}`;
    button.append(title, subtitle);
    card.append(button);
    list.append(card);
  }
}

// Creates a text status with a color dot for delivery and event details.
function createDeliveryStatus(delivery) {
  const status = document.createElement("span");
  const label = getDeliveryStatusLabel(delivery);
  status.className = `status-text status-${label.toLowerCase()}`;
  status.textContent = label;
  return status;
}

// Uses plain status names and distinguishes queued deliveries from scheduled retries.
function getDeliveryStatusLabel(delivery) {
  if (delivery.status === "succeeded") {
    return "Succeeded";
  }
  if (delivery.status === "failed") {
    return "Failed";
  }
  if (delivery.status === "processing" || delivery.attempt_count > 0) {
    return "Retrying";
  }

  return "Pending";
}

// Loads the event, each matching endpoint, and the delivery history for the detail view.
async function handleEventSelection(event) {
  const eventId = event.currentTarget.dataset.eventId;
  try {
    const result = await requestApi(`/v1/events/${encodeURIComponent(eventId)}`);
    const deliveries = await Promise.all(result.deliveries.map(async (delivery) => {
      const [details, endpointResult] = await Promise.all([
        requestApi(`/v1/deliveries/${encodeURIComponent(delivery.id)}`),
        requestApi(`/v1/endpoints/${encodeURIComponent(delivery.endpoint_id)}`),
      ]);
      return { ...delivery, history: details, endpoint: endpointResult.endpoint };
    }));

    document.getElementById("event-dialog-title").textContent = result.event.type;
    document.getElementById("event-dialog-meta").textContent =
      `${formatDate(result.event.created_at)} · Event ${result.event.id}`;
    document.getElementById("event-payload").textContent = JSON.stringify(result.event.data, null, 2);
    renderEventDeliveries(deliveries);
    document.getElementById("event-dialog").showModal();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Renders the status and attempt-history action for every matching endpoint.
function renderEventDeliveries(deliveries) {
  const list = document.getElementById("event-deliveries");
  list.replaceChildren();
  document.getElementById("event-deliveries-empty").hidden = deliveries.length !== 0;

  for (const delivery of deliveries) {
    const card = document.createElement("article");
    card.className = "item-card";
    const top = document.createElement("div");
    top.className = "item-top";
    const title = document.createElement("div");
    title.className = "item-title";
    title.textContent = delivery.endpoint.description || delivery.endpoint.url;
    const status = createDeliveryStatus(delivery.history.delivery);
    top.append(title, status);

    const subtitle = document.createElement("p");
    subtitle.className = "item-subtitle";
    const lastAttempt = delivery.history.attempts.at(-1);
    const lastStatus = lastAttempt?.status_code ? ` · HTTP ${lastAttempt.status_code}` : "";
    subtitle.textContent =
      `${delivery.endpoint.url} · ${delivery.attempt_count} attempt(s)${lastStatus}`;
    card.append(top, subtitle);

    const retryText = getRetryStatusText(delivery.history.delivery);
    if (retryText) {
      const retry = document.createElement("p");
      retry.className = "retry-note";
      retry.textContent = retryText;
      card.append(retry);
    }

    const actions = document.createElement("div");
    actions.className = "item-actions";
    actions.append(makeActionButton("View attempts", "details", delivery.id));
    card.append(actions);
    list.append(card);
  }
}

// Loads the newest deliveries with the selected project-local status filter.
async function loadDeliveries() {
  const statusQuery = deliveryStatusFilter ? `&status=${encodeURIComponent(deliveryStatusFilter)}` : "";
  const result = await requestApi(`/v1/deliveries?limit=10${statusQuery}`);
  renderDeliveries(result.deliveries);
}

// Renders delivery status, retry timing, attempt details, and replay for completed deliveries.
function renderDeliveries(deliveries) {
  const list = document.getElementById("deliveries-list");
  list.replaceChildren();
  const empty = document.getElementById("deliveries-empty");
  empty.hidden = deliveries.length !== 0;
  empty.textContent = deliveryStatusFilter
    ? "No failed deliveries in this project."
    : "No deliveries yet. Send an event that matches an endpoint.";
  document.getElementById("delivery-filter-all").setAttribute("aria-pressed", String(!deliveryStatusFilter));
  document.getElementById("delivery-filter-failed").setAttribute("aria-pressed", String(deliveryStatusFilter === "failed"));

  for (const delivery of deliveries) {
    const card = document.createElement("article");
    card.className = "item-card";
    const top = document.createElement("div");
    top.className = "item-top";
    const title = document.createElement("button");
    title.type = "button";
    title.className = "event-link item-title";
    title.textContent = `View event ${delivery.event_id}`;
    title.dataset.eventId = delivery.event_id;
    title.addEventListener("click", handleEventSelection);
    const status = createDeliveryStatus(delivery);
    top.append(title, status);

    const subtitle = document.createElement("div");
    subtitle.className = "item-subtitle";
    subtitle.textContent =
      `Attempts: ${delivery.attempt_count} · Updated ${formatDate(delivery.updated_at)}` +
      (delivery.last_status_code ? ` · HTTP ${delivery.last_status_code}` : "") +
      (delivery.last_error ? ` · ${delivery.last_error}` : "");
    card.append(top, subtitle);
    const retryText = getRetryStatusText(delivery);
    if (retryText) {
      const retry = document.createElement("p");
      retry.className = "retry-note";
      retry.textContent = retryText;
      card.append(retry);
    }

    const actions = document.createElement("div");
    actions.className = "item-actions";
    actions.append(makeActionButton("View attempts", "details", delivery.id));
    if (delivery.status === "succeeded" || delivery.status === "failed") {
      actions.append(makeActionButton("Replay delivery", "replay", delivery.id));
    }
    card.append(actions);
    list.append(card);
  }
}

// Describes whether a delivery is queued, retrying, processing, or terminal.
function getRetryStatusText(delivery) {
  if (delivery.status === "processing") {
    return "A delivery attempt is in progress.";
  }
  if (delivery.status === "failed") {
    return "No retry is scheduled; this delivery has reached its final failure.";
  }
  if (delivery.status !== "pending") {
    return "";
  }
  if (delivery.attempt_count === 0) {
    return `First delivery is due ${formatTimeUntil(delivery.next_attempt_at)}.`;
  }

  return `Retry ${delivery.attempt_count} of ${maximumRetryCount} in ${formatTimeUntil(delivery.next_attempt_at)}.`;
}

// Formats a pending retry timestamp as a short local countdown.
function formatTimeUntil(value) {
  const remainingMs = Math.max(0, new Date(value).getTime() - Date.now());
  if (remainingMs === 0) {
    return "now";
  }

  const totalMinutes = Math.ceil(remainingMs / 60_000);
  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
}

// Loads a project's delivery attempt log and displays every recorded attempt.
async function openDeliveryAttempts(deliveryId) {
  const result = await requestApi(`/v1/deliveries/${encodeURIComponent(deliveryId)}`);
  const delivery = result.delivery;
  document.getElementById("attempts-dialog-title").textContent =
    `Delivery ${delivery.id}`;
  document.getElementById("attempts-delivery-meta").textContent =
    `Event ${delivery.event_id} · ${delivery.status} · ${delivery.attempt_count} attempt(s)`;
  const retryMessage = getRetryStatusText(delivery);
  const retryElement = document.getElementById("attempts-next-retry");
  retryElement.textContent = delivery.status === "pending"
    ? `${retryMessage} Next retry at ${formatDate(delivery.next_attempt_at)}.`
    : retryMessage;
  retryElement.hidden = retryMessage.length === 0;
  renderAttemptHistory(result.attempts);
  renderAttemptActions(delivery);
  document.getElementById("attempts-dialog").showModal();
}

// Renders the complete attempt log using text nodes to keep response text safe.
function renderAttemptHistory(attempts) {
  const list = document.getElementById("attempts-list");
  list.replaceChildren();
  document.getElementById("attempts-empty").hidden = attempts.length !== 0;

  for (const attempt of attempts) {
    const card = document.createElement("article");
    card.className = "item-card";
    const heading = document.createElement("h3");
    heading.textContent =
      `Replay cycle ${attempt.replay_number + 1}, attempt ${attempt.attempt_number}`;
    const time = document.createElement("p");
    time.className = "item-subtitle";
    time.textContent = `Started ${formatDate(attempt.started_at)} · Duration ${attempt.duration_ms ?? "—"} ms`;
    const status = document.createElement("p");
    status.className = "item-subtitle";
    status.textContent = `Status code: ${attempt.status_code ?? "No response"}`;
    const outcome = document.createElement("pre");
    outcome.className = "detail-code attempt-outcome";
    outcome.textContent = attempt.response_snippet || attempt.error || "No response details recorded.";
    card.append(heading, time, status, outcome);
    list.append(card);
  }
}

// Shows replay only for completed deliveries, where the existing API accepts it.
function renderAttemptActions(delivery) {
  const actions = document.getElementById("attempts-actions");
  actions.replaceChildren();
  if (delivery.status === "succeeded" || delivery.status === "failed") {
    actions.append(makeActionButton("Replay delivery", "replay", delivery.id));
  }
}

// Filters the delivery list to all recent deliveries or terminal failures.
async function handleDeliveryFilter(event) {
  deliveryStatusFilter = event.currentTarget.id === "delivery-filter-failed" ? "failed" : "";
  try {
    await loadDeliveries();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Formats API timestamps using the viewer's local timezone.
function formatDate(value) {
  return new Date(value).toLocaleString();
}

// Adds a project for the signed-in account and refreshes the project selector.
async function handleCreateProject(event) {
  event.preventDefault();
  const name = document.getElementById("project-name").value.trim();
  try {
    await requestApi("/projects", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
    document.getElementById("project-form").reset();
    showMessage("dashboard-message", "Project created.", true);
    await loadProjects();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Adds an endpoint and displays its one-time signing secret in a safe text-only dialog.
async function handleCreateEndpoint(event) {
  event.preventDefault();
  const eventTypes = [];
  const enteredTypes = document.getElementById("endpoint-types").value.split(",");
  for (const enteredType of enteredTypes) {
    const eventType = enteredType.trim();
    if (eventType.length > 0) {
      eventTypes.push(eventType);
    }
  }
  const body = {
    url: document.getElementById("endpoint-url").value.trim(),
    description: document.getElementById("endpoint-description").value.trim() || undefined,
    event_types: eventTypes,
  };

  try {
    const result = await requestApi("/v1/endpoints", {
      method: "POST",
      body: JSON.stringify(body),
    });
    document.getElementById("endpoint-form").reset();
    displayOneTimeSecret(result.secret);
    showMessage("dashboard-message", "Endpoint created.", true);
    await loadEndpoints();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Updates an endpoint URL through the same SSRF checks as the API.
async function handleEndpointUrlUpdate(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const endpointId = encodeURIComponent(form.dataset.endpointId);
  const url = form.querySelector("input").value.trim();

  try {
    await requestApi(`/v1/endpoints/${endpointId}`, {
      method: "PATCH",
      body: JSON.stringify({ url }),
    });
    await loadEndpoints();
    showMessage("dashboard-message", "Endpoint URL updated.", true);
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Displays a newly created or rotated secret without logging or storing it.
function displayOneTimeSecret(secret) {
  document.getElementById("secret-value").textContent = secret;
  document.getElementById("secret-dialog").showModal();
}

// Sends a project event after confirming its JSON data is an object.
async function handleCreateEvent(event) {
  event.preventDefault();
  let data;
  try {
    data = JSON.parse(document.getElementById("event-data").value);
  } catch {
    showMessage("dashboard-message", "Event data must be valid JSON.");
    return;
  }

  if (data === null || Array.isArray(data) || typeof data !== "object") {
    showMessage("dashboard-message", "Event data must be a JSON object.");
    return;
  }

  const body = {
    type: document.getElementById("event-type").value.trim(),
    data,
  };
  try {
    const result = await requestApi("/v1/events", {
      method: "POST",
      body: JSON.stringify(body),
    });
    document.getElementById("event-form").reset();
    document.getElementById("event-data").value = "{}";
    showMessage("dashboard-message", `Event accepted. ${result.deliveries_created} deliveries queued.`, true);
    await Promise.all([loadEvents(), loadDeliveries()]);
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Handles endpoint enablement, endpoint test events, secret rotation, and delivery replay.
async function handleResourceAction(event) {
  const button = event.currentTarget;
  const action = button.dataset.action;
  const resourceId = encodeURIComponent(button.dataset.resourceId);

  try {
    if (action === "toggle") {
      const endpoint = await requestApi(`/v1/endpoints/${resourceId}`);
      await requestApi(`/v1/endpoints/${resourceId}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !endpoint.endpoint.enabled }),
      });
      await loadEndpoints();
      showMessage("dashboard-message", "Endpoint status updated.", true);
      return;
    }
    if (action === "test") {
      await requestApi(`/v1/endpoints/${resourceId}/test`, { method: "POST" });
      await loadDeliveries();
      showMessage("dashboard-message", "Test event queued.", true);
      return;
    }
    if (action === "rotate") {
      const result = await requestApi(`/v1/endpoints/${resourceId}/rotate-secret`, { method: "POST" });
      displayOneTimeSecret(result.secret);
      showMessage("dashboard-message", "Endpoint secret rotated.", true);
      return;
    }
    if (action === "details") {
      await openDeliveryAttempts(button.dataset.resourceId);
      return;
    }
    if (action === "replay") {
      await requestApi(`/v1/deliveries/${resourceId}/replay`, { method: "POST" });
      document.getElementById("attempts-dialog").close();
      await loadDeliveries();
      showMessage("dashboard-message", "Delivery replay queued.", true);
    }
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Loads the newly selected project's private endpoints, events, and deliveries.
async function handleProjectChange(event) {
  activeProjectId = event.currentTarget.value;
  deliveryStatusFilter = "";
  showMessage("dashboard-message", "");
  try {
    await loadProjectData();
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

// Reloads the project data after a manual refresh.
async function handleRefresh() {
  try {
    await loadProjectData();
    showMessage("dashboard-message", "Workspace refreshed.", true);
  } catch (error) {
    showMessage("dashboard-message", getErrorMessage(error));
  }
}

document.getElementById("login-form").addEventListener("submit", handleSignIn);
document.getElementById("register-form").addEventListener("submit", handleRegister);
document.querySelectorAll(".password-toggle").forEach((button) => {
  button.addEventListener("click", handlePasswordVisibilityToggle);
});
window.addEventListener("hashchange", handleAuthHashChange);
document.getElementById("logout-button").addEventListener("click", handleLogout);
document.getElementById("project-select").addEventListener("change", handleProjectChange);
document.getElementById("project-form").addEventListener("submit", handleCreateProject);
document.getElementById("endpoint-form").addEventListener("submit", handleCreateEndpoint);
document.getElementById("event-form").addEventListener("submit", handleCreateEvent);
document.getElementById("refresh-button").addEventListener("click", handleRefresh);
document.getElementById("delivery-filter-all").addEventListener("click", handleDeliveryFilter);
document.getElementById("delivery-filter-failed").addEventListener("click", handleDeliveryFilter);
loadDashboard();
