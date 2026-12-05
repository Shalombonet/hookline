// This file powers the dashboard using the existing cookie-authenticated API.

let activeProjectId = "";
let accountEmail = "";
let isDemoAccount = false;
let deliveryStatusSelect = "";
let eventTypeFilter = "";
let deliveryEndpointFilter = "";
let projectEndpoints = [];
const endpointTypeChips = [];
let noMatchConfirmed = false;
let lastSentEventId = "";
let lastSentEventType = "";
let eventsPage = 1;
let deliveriesPage = 1;
const maximumRetryCount = 5;
const authenticatedSessionHintKey = "hookline.authenticated";
const demoRetryEndpointDescription = "Retry and failure demo";

function getAccountStateKey(suffix) {
  return `hookline.${encodeURIComponent(accountEmail)}.${suffix}`;
}

function persistDashboardState() {
  if (!activeProjectId || !accountEmail) return;
  window.localStorage.setItem(getAccountStateKey("project"), activeProjectId);
  window.localStorage.setItem(getAccountStateKey("delivery-tab"), deliveryStatusSelect || "recent");
  window.localStorage.setItem(getAccountStateKey("event-filter"), eventTypeFilter);
  window.localStorage.setItem(getAccountStateKey("delivery-endpoint"), deliveryEndpointFilter);

  const url = new URL(window.location.href);
  url.searchParams.set("project", activeProjectId);
  if (deliveryStatusSelect) url.searchParams.set("tab", deliveryStatusSelect);
  else url.searchParams.delete("tab");
  if (eventTypeFilter) url.searchParams.set("eventType", eventTypeFilter);
  else url.searchParams.delete("eventType");
  if (deliveryEndpointFilter) url.searchParams.set("endpoint", deliveryEndpointFilter);
  else url.searchParams.delete("endpoint");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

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

// Sets an inline field error and exposes it to assistive technology.
function setFieldError(fieldId, errorId, message) {
  const field = document.getElementById(fieldId);
  const error = document.getElementById(errorId);
  error.textContent = message;
  error.hidden = message.length === 0;
  field.setAttribute("aria-invalid", String(message.length > 0));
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
  document.getElementById("event-sender-panel").hidden = !isDemoAccount;
  document.getElementById("endpoint-form").hidden = isDemoAccount;
  document.getElementById("demo-endpoints-note").hidden = !isDemoAccount;
  document.getElementById("project-sections").classList.toggle("demo-account", isDemoAccount);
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
  isDemoAccount = result.user.is_demo_account === true;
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
  isDemoAccount = result.user.is_demo_account === true;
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
    isDemoAccount = false;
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

    const urlProjectId = new URL(window.location.href).searchParams.get("project");
    const savedProjectId = window.localStorage.getItem(getAccountStateKey("project"));
    const projectIds = new Set(result.projects.map((project) => project.id));
    const requestedProjectId = urlProjectId || savedProjectId;
    activeProjectId = projectIds.has(requestedProjectId) ? requestedProjectId : result.projects[0].id;

    const url = new URL(window.location.href);
    const savedDeliveryStatus = url.searchParams.get("tab")
      || window.localStorage.getItem(getAccountStateKey("delivery-tab"))
      || "";
    deliveryStatusSelect = ["failed", "succeeded", "pending", "processing"].includes(savedDeliveryStatus)
      ? savedDeliveryStatus
      : "";
    eventTypeFilter = url.searchParams.get("eventType")
      || window.localStorage.getItem(getAccountStateKey("event-filter"))
      || "";
    deliveryEndpointFilter = url.searchParams.get("endpoint")
      || window.localStorage.getItem(getAccountStateKey("delivery-endpoint"))
      || "";
    document.getElementById("event-filter").value = eventTypeFilter;
    document.getElementById("delivery-status-filter").value = deliveryStatusSelect;
    selector.value = activeProjectId;
    persistDashboardState();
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
  projectEndpoints = result.endpoints;
  for (const endpoint of projectEndpoints) {
    rememberEndpointUrl(endpoint.url);
  }
  updateEndpointUrlRecents();
  renderEventTypeRecents();
  updateEventDeliveryPreview();
  updateDeliveryEndpointOptions();
  renderEndpoints(result.endpoints);
}

function updateDeliveryEndpointOptions() {
  const select = document.getElementById("delivery-endpoint-filter");
  select.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = "All endpoints";
  select.append(all);
  for (const endpoint of projectEndpoints) {
    const option = document.createElement("option");
    option.value = endpoint.id;
    option.textContent = endpoint.description || new URL(endpoint.url).host;
    select.append(option);
  }
  if (
    deliveryEndpointFilter &&
    !projectEndpoints.some((endpoint) => endpoint.id === deliveryEndpointFilter)
  ) {
    deliveryEndpointFilter = "";
    persistDashboardState();
  }
  select.value = deliveryEndpointFilter;
  updateDeliveryFilterSummary();
}

// Shows how many delivery filters are active while the controls stay collapsed.
function updateDeliveryFilterSummary() {
  const activeCount = [deliveryStatusSelect, deliveryEndpointFilter]
    .filter((value) => value.length > 0).length;
  document.querySelector("#delivery-filter-disclosure summary").textContent =
    activeCount ? `Filters (${activeCount})` : "Filters";
}

// Keeps only endpoint URLs in account-and-project local storage.
function getEndpointRecentKey() {
  return getAccountStateKey(`endpoint-urls.${encodeURIComponent(activeProjectId)}`);
}

function rememberEndpointUrl(url) {
  if (!url || !activeProjectId) return;
  const key = getEndpointRecentKey();
  const recent = JSON.parse(window.localStorage.getItem(key) || "[]");
  const urls = Array.isArray(recent) ? recent.filter((value) => typeof value === "string") : [];
  const next = [url, ...urls.filter((value) => value !== url)].slice(0, 50);
  window.localStorage.setItem(key, JSON.stringify(next));
}

function updateEndpointUrlRecents() {
  const key = getEndpointRecentKey();
  const saved = JSON.parse(window.localStorage.getItem(key) || "[]");
  const urls = new Set(Array.isArray(saved) ? saved : []);
  projectEndpoints.forEach((endpoint) => urls.add(endpoint.url));
  const datalist = document.getElementById("endpoint-recent-urls");
  datalist.replaceChildren();
  [...urls].forEach((url) => {
    const option = document.createElement("option");
    option.value = url;
    datalist.append(option);
  });
}

function getEventRecentKey() {
  return getAccountStateKey(`event-types.${encodeURIComponent(activeProjectId)}`);
}

function rememberEventType(eventType) {
  if (!eventType) return;
  const key = getEventRecentKey();
  const saved = JSON.parse(window.localStorage.getItem(key) || "[]");
  const types = Array.isArray(saved) ? saved.filter((value) => typeof value === "string") : [];
  const next = [eventType, ...types.filter((value) => value !== eventType)].slice(0, 12);
  window.localStorage.setItem(key, JSON.stringify(next));
  renderEventTypeRecents();
}

function renderEventTypeRecents() {
  const container = document.getElementById("event-type-recents");
  container.replaceChildren();
  if (!activeProjectId) return;
  const saved = JSON.parse(window.localStorage.getItem(getEventRecentKey()) || "[]");
  const types = Array.isArray(saved) ? saved.filter((value) => typeof value === "string") : [];
  for (const eventType of types) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.textContent = eventType;
    chip.addEventListener("click", () => {
      document.getElementById("event-type").value = eventType;
      noMatchConfirmed = false;
      updateEventDeliveryPreview();
    });
    container.append(chip);
  }
}

function getMatchingEndpoints(eventType) {
  return projectEndpoints.filter((endpoint) =>
    endpoint.enabled &&
    (!isDemoAccount || isDemoReceiverEndpoint(endpoint)) &&
    (endpoint.event_types.length === 0 || endpoint.event_types.includes(eventType)),
  );
}

// Confirms a demo endpoint targets its matching local built-in receiver route.
function isDemoReceiverEndpoint(endpoint) {
  try {
    const url = new URL(endpoint.url);
    const expectedPort = window.location.port || "80";
    const endpointPort = url.port || (url.protocol === "https:" ? "443" : "80");
    return (
      url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      endpointPort === expectedPort &&
      url.username.length === 0 &&
      url.password.length === 0 &&
      url.search.length === 0 &&
      url.hash.length === 0 &&
      new RegExp(`^/demo/receiver/${endpoint.id}/(success|fail|slow)$`).test(url.pathname)
    );
  } catch {
    return false;
  }
}

function updateEventDeliveryPreview() {
  noMatchConfirmed = false;
  const sendButton = document.querySelector("#event-form button[type='submit']");
  sendButton.textContent = "Send event";
  const eventType = document.getElementById("event-type").value.trim();
  const preview = document.getElementById("event-delivery-preview");
  const warning = document.getElementById("event-no-match-warning");
  if (!eventType) {
    preview.textContent = "Choose an event type.";
    warning.hidden = true;
    return;
  }
  const matches = getMatchingEndpoints(eventType);
  if (matches.length === 0) {
    preview.textContent = "Will be delivered to 0 endpoints";
    warning.hidden = false;
  } else {
    const names = matches.map((endpoint) =>
      endpoint.description || new URL(endpoint.url).host,
    );
    preview.textContent = `Matches ${matches.length} endpoint${matches.length === 1 ? "" : "s"}: ${names.join(", ")}`;
    warning.hidden = true;
  }
}

async function copyText(text, successMessage) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const temporary = document.createElement("textarea");
    temporary.value = text;
    document.body.append(temporary);
    temporary.select();
    document.execCommand("copy");
    temporary.remove();
  }
  showMessage("dashboard-message", successMessage, true);
}

function toggleEndpointMenu(button, menu) {
  const willOpen = menu.hidden;
  document.querySelectorAll(".endpoint-menu").forEach((openMenu) => {
    openMenu.hidden = true;
  });
  document.querySelectorAll(".endpoint-menu-button").forEach((menuButton) => {
    menuButton.setAttribute("aria-expanded", "false");
  });
  menu.hidden = !willOpen;
  button.setAttribute("aria-expanded", String(willOpen));
  if (willOpen) {
    menu.querySelector("button")?.focus();
  }
}

// Renders each endpoint with its current enabled state and safe management actions.
function renderEndpoints(endpoints) {
  const list = document.getElementById("endpoints-list");
  list.replaceChildren();
  const hasBlockedDemoEndpoint = isDemoAccount &&
    endpoints.some((endpoint) => !isDemoReceiverEndpoint(endpoint));
  document.getElementById("demo-delivery-safety-note").hidden = !hasBlockedDemoEndpoint;
  document.getElementById("endpoint-count").textContent = String(endpoints.length);
  document.getElementById("endpoints-empty").hidden = endpoints.length !== 0;
  document.getElementById("endpoints-empty").textContent =
    "No endpoints yet. Add a URL above to start receiving events.";
  const search = document.getElementById("endpoint-search");
  search.hidden = endpoints.length <= 5;
  search.setAttribute("aria-label", "Endpoint search");

  for (const endpoint of endpoints) {
    const card = document.createElement("article");
    card.className = "item-card endpoint-slim-row";

    const blockedForDemo = isDemoAccount && !isDemoReceiverEndpoint(endpoint);
    const statusDot = document.createElement("span");
    statusDot.className = `endpoint-status-dot ${blockedForDemo ? "blocked" : endpoint.enabled ? "enabled" : "disabled"}`;
    statusDot.setAttribute(
      "aria-label",
      blockedForDemo ? "Blocked: demo accounts cannot send to external URLs" : endpoint.enabled ? "Enabled" : "Disabled",
    );

    const main = document.createElement("div");
    main.className = "endpoint-main";
    const name = document.createElement("div");
    name.className = "endpoint-name";
    name.textContent = endpoint.description || new URL(endpoint.url).host;
    const urlLine = document.createElement("div");
    urlLine.className = "endpoint-url-line";
    const urlCode = document.createElement("code");
    urlCode.className = "endpoint-url-code";
    urlCode.textContent = endpoint.url;
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "copy-url-button";
    copyButton.textContent = "Copy";
    copyButton.setAttribute("aria-label", `Copy URL for ${name.textContent}`);
    copyButton.addEventListener("click", () => copyText(endpoint.url, "Endpoint URL copied."));
    urlLine.append(urlCode, copyButton);
    main.append(name, urlLine);
    if (blockedForDemo) {
      const warning = document.createElement("p");
      warning.className = "endpoint-blocked-note";
      warning.textContent = "Demo blocked: external URLs aren't sent.";
      main.append(warning);
    }

    const typeSummary = document.createElement("div");
    typeSummary.className = "endpoint-types-summary";
    if (endpoint.event_types.length === 0) {
      const allChip = document.createElement("span");
      allChip.className = "chip";
      allChip.textContent = "All events";
      typeSummary.append(allChip);
    } else {
      endpoint.event_types.slice(0, 2).forEach((type) => {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent = type;
        typeSummary.append(chip);
      });
      if (endpoint.event_types.length > 2) {
        const more = document.createElement("span");
        more.className = "chip";
        more.textContent = `+${endpoint.event_types.length - 2}`;
        typeSummary.append(more);
      }
    }

    const menuWrap = document.createElement("div");
    menuWrap.className = "endpoint-menu-wrap";
    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "endpoint-menu-button";
    menuButton.textContent = "...";
    menuButton.setAttribute("aria-label", `Actions for ${name.textContent}`);
    menuButton.setAttribute("aria-haspopup", "menu");
    menuButton.setAttribute("aria-expanded", "false");
    const menu = document.createElement("div");
    menu.className = "endpoint-menu";
    menu.setAttribute("role", "menu");
    menu.hidden = true;
    const menuItems = [
      ...(!blockedForDemo ? [["Edit", "edit"]] : []),
      [endpoint.enabled ? "Disable" : "Enable", "toggle"],
      ...(!blockedForDemo ? [["Send test", "test"]] : []),
      ["Rotate secret", "rotate"],
      ["Delete", "delete"],
    ];
    for (const [label, action] of menuItems) {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.textContent = label;
      item.dataset.endpointAction = action;
      item.dataset.endpointId = endpoint.id;
      if (blockedForDemo && action === "toggle" && !endpoint.enabled) {
        item.disabled = true;
      }
      item.addEventListener("click", handleEndpointMenuAction);
      menu.append(item);
    }
    menuButton.addEventListener("click", () => toggleEndpointMenu(menuButton, menu));
    menuWrap.append(menuButton, menu);
    card.append(statusDot, main, typeSummary, menuWrap);

    const demoMode = getDemoEndpointMode(endpoint);
    if (demoMode) {
      card.append(createDemoFailureSetting(endpoint, demoMode));
    }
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
  text.textContent = mode === "fail" ? "Failing on purpose" : "Simulate failure";
  const explanation = document.createElement("p");
  explanation.textContent =
    "This switch makes that endpoint answer HTTP 500 so retries can be watched.";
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
async function loadEvents(reset = true) {
  if (reset) eventsPage = 1;
  document.getElementById("events-page-summary").textContent = "Loading events...";
  const typeQuery = eventTypeFilter ? `&type=${encodeURIComponent(eventTypeFilter)}` : "";
  const result = await requestApi(`/v1/events?page=${eventsPage}&limit=20${typeQuery}`);
  renderEventTypeFilter(result.available_types);
  renderEvents(result.events, reset);
  const loaded = reset ? result.events.length : document.querySelectorAll("#events-list .event-link").length;
  const total = result.pagination.total;
  document.getElementById("events-page-summary").textContent =
    total === 0 ? "No more events" : `Showing ${Math.min(loaded, total)} of ${total}`;
  document.getElementById("events-load-more").hidden =
    loaded >= total;
}

// Populates the type filter from project-wide types, not just the current page.
function renderEventTypeFilter(types) {
  const select = document.getElementById("event-filter");
  const selectedType = eventTypeFilter;
  select.replaceChildren();
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "All event types";
  select.append(allOption);
  for (const type of types) {
    const option = document.createElement("option");
    option.value = type;
    option.textContent = type;
    select.append(option);
  }
  if (selectedType && !types.includes(selectedType)) {
    eventTypeFilter = "";
    persistDashboardState();
  }
  select.value = eventTypeFilter;
}

// Renders event rows with a button to inspect their delivery statuses.
function renderEvents(events, reset = true) {
  const list = document.getElementById("events-list");
  if (reset) list.replaceChildren();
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
async function loadDeliveries(reset = true) {
  if (reset) deliveriesPage = 1;
  document.getElementById("deliveries-page-summary").textContent = "Loading deliveries...";
  const status = deliveryStatusSelect;
  const statusQuery = status ? `&status=${encodeURIComponent(status)}` : "";
  const endpointQuery = deliveryEndpointFilter
    ? `&endpoint_id=${encodeURIComponent(deliveryEndpointFilter)}`
    : "";
  const result = await requestApi(
    `/v1/deliveries?page=${deliveriesPage}&limit=20${statusQuery}${endpointQuery}`,
  );
  renderDeliveries(result.deliveries, reset);
  const loaded = reset
    ? result.deliveries.length
    : document.querySelectorAll("#deliveries-list .item-card").length;
  const total = result.pagination.total;
  document.getElementById("deliveries-page-summary").textContent =
    total === 0 ? "No more deliveries" : `Showing ${Math.min(loaded, total)} of ${total}`;
  document.getElementById("deliveries-load-more").hidden =
    loaded >= total;
}

// Renders delivery status, retry timing, attempt details, and replay for completed deliveries.
function renderDeliveries(deliveries, reset = true) {
  const list = document.getElementById("deliveries-list");
  if (reset) list.replaceChildren();
  const empty = document.getElementById("deliveries-empty");
  empty.hidden = deliveries.length !== 0;
  empty.textContent = deliveryStatusSelect
    ? `No ${deliveryStatusSelect} deliveries in this project.`
    : "No deliveries yet.";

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
  if (isDemoAccount) {
    showMessage("dashboard-message", "Demo accounts cannot add external endpoints.");
    return;
  }
  const urlField = document.getElementById("endpoint-url");
  const urlError = urlField.value.trim().length === 0 ? "Enter the endpoint URL." : "";
  setFieldError("endpoint-url", "endpoint-url-error", urlError);
  if (urlError) {
    urlField.focus();
    return;
  }

  const eventTypes = [...endpointTypeChips];
  const typedTypes = document.getElementById("endpoint-types").value
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  for (const eventType of typedTypes) {
    if (!eventTypes.includes(eventType)) eventTypes.push(eventType);
  }
  const body = {
    url: document.getElementById("endpoint-url").value.trim(),
    description: document.getElementById("endpoint-description").value.trim() || undefined,
    event_types: eventTypes,
  };

  try {
    const existing = projectEndpoints.find((endpoint) => endpoint.url === body.url);
    if (existing) {
      const result = await requestApi(`/v1/endpoints/${encodeURIComponent(existing.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ event_types: eventTypes }),
      });
      rememberEndpointUrl(existing.url);
      document.getElementById("endpoint-form").reset();
      clearEndpointTypeChips();
      showMessage("dashboard-message", "Endpoint event types updated.", true);
      await loadEndpoints();
      return;
    }

    const result = await requestApi("/v1/endpoints", {
      method: "POST",
      body: JSON.stringify(body),
    });
    rememberEndpointUrl(body.url);
    document.getElementById("endpoint-form").reset();
    clearEndpointTypeChips();
    displayOneTimeSecret(result.secret);
    showMessage("dashboard-message", "Endpoint created.", true);
    await loadEndpoints();
  } catch (error) {
    showMessage("endpoint-form-message", getErrorMessage(error));
  }
}

function clearEndpointTypeChips() {
  endpointTypeChips.splice(0);
  renderEndpointTypeChips();
  document.getElementById("endpoint-types-all").setAttribute("aria-pressed", "true");
}

function renderEndpointTypeChips() {
  const list = document.getElementById("endpoint-type-chips");
  list.replaceChildren();
  for (const eventType of endpointTypeChips) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = eventType;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${eventType}`);
    remove.addEventListener("click", () => {
      const index = endpointTypeChips.indexOf(eventType);
      if (index >= 0) endpointTypeChips.splice(index, 1);
      renderEndpointTypeChips();
      document.getElementById("endpoint-types-all").setAttribute(
        "aria-pressed",
        String(endpointTypeChips.length === 0),
      );
    });
    chip.append(remove);
    list.append(chip);
  }
  document.getElementById("endpoint-types-all").setAttribute(
    "aria-pressed",
    String(endpointTypeChips.length === 0),
  );
}

function addEndpointTypeChip(value) {
  const eventType = value.trim();
  if (!/^[a-z0-9_.-]{1,64}$/.test(eventType)) return false;
  if (!endpointTypeChips.includes(eventType)) endpointTypeChips.push(eventType);
  renderEndpointTypeChips();
  return true;
}

function updateDuplicateEndpointMessage() {
  const url = document.getElementById("endpoint-url").value.trim();
  const existing = projectEndpoints.find((endpoint) => endpoint.url === url);
  const message = document.getElementById("endpoint-duplicate-message");
  const submit = document.getElementById("endpoint-submit");
  if (existing) {
    message.hidden = false;
    message.textContent =
      `Already registered as ${existing.description || new URL(existing.url).host}. This updates its event types instead of adding a copy`;
    submit.textContent = "Update event types";
  } else {
    message.hidden = true;
    message.textContent = "";
    submit.textContent = "Add endpoint";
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
  if (!isDemoAccount) {
    showMessage("dashboard-message", "Manual event sending is available only in the demo account.");
    return;
  }
  const typeField = document.getElementById("event-type");
  const typeError = typeField.value.trim().length === 0 ? "Enter an event type." : "";
  setFieldError("event-type", "event-type-error", typeError);
  if (typeError) {
    typeField.focus();
    return;
  }

  const eventType = typeField.value.trim();
  const matches = getMatchingEndpoints(eventType);
  if (matches.length === 0 && !noMatchConfirmed) {
    noMatchConfirmed = true;
    document.querySelector("#event-form button[type='submit']").textContent = "Confirm and send";
    document.getElementById("event-no-match-warning").hidden = false;
    typeField.focus();
    return;
  }

  const dataField = document.getElementById("event-data");
  let data;
  try {
    data = dataField.value.trim().length === 0 ? {} : JSON.parse(dataField.value);
  } catch {
    setFieldError("event-data", "event-data-error", "Event data must be valid JSON.");
    dataField.focus();
    return;
  }

  if (data === null || Array.isArray(data) || typeof data !== "object") {
    setFieldError("event-data", "event-data-error", "Event data must be a JSON object.");
    dataField.focus();
    return;
  }
  setFieldError("event-data", "event-data-error", "");

  const body = { type: document.getElementById("event-type").value.trim() };
  if (dataField.value.trim().length > 0) {
    body.data = data;
  }
  try {
    const result = await requestApi("/v1/events", {
      method: "POST",
      body: JSON.stringify(body),
    });
    rememberEventType(eventType);
    lastSentEventId = result.event_id;
    lastSentEventType = eventType;
    noMatchConfirmed = false;
    document.getElementById("event-form").reset();
    document.querySelector("#event-form button[type='submit']").textContent = "Send event";
    updateEventDeliveryPreview();
    const sendResult = document.getElementById("event-send-result");
    sendResult.hidden = false;
    document.getElementById("event-send-result-text").textContent =
      `Event ${result.event_id} was accepted with ${result.deliveries_created} delivery(ies) created.`;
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

// Opens one endpoint action from the compact row menu.
async function handleEndpointMenuAction(event) {
  const item = event.currentTarget;
  const action = item.dataset.endpointAction;
  const endpointId = item.dataset.endpointId;
  const endpoint = projectEndpoints.find((value) => value.id === endpointId);
  if (!endpoint) return;
  item.closest(".endpoint-menu").hidden = true;

  if (action === "edit") {
    openEndpointEditDialog(endpoint);
    return;
  }
  if (action === "toggle") {
    try {
      await requestApi(`/v1/endpoints/${encodeURIComponent(endpointId)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !endpoint.enabled }),
      });
      await loadEndpoints();
      showMessage("dashboard-message", endpoint.enabled ? "Endpoint disabled." : "Endpoint enabled.", true);
    } catch (error) {
      showMessage("dashboard-message", getErrorMessage(error));
    }
    return;
  }
  if (action === "test") {
    try {
      await requestApi(`/v1/endpoints/${encodeURIComponent(endpointId)}/test`, { method: "POST" });
      await loadDeliveries();
      showMessage("dashboard-message", "Test event queued.", true);
    } catch (error) {
      showMessage("dashboard-message", getErrorMessage(error));
    }
    return;
  }
  if (action === "rotate") {
    openEndpointConfirmation(
      "Rotate signing secret",
      `Rotate the secret for ${endpoint.description || new URL(endpoint.url).host}? The old secret will stop working.`,
      "Rotate secret",
      async () => {
        try {
          const result = await requestApi(`/v1/endpoints/${encodeURIComponent(endpointId)}/rotate-secret`, { method: "POST" });
          displayOneTimeSecret(result.secret);
          showMessage("dashboard-message", "Endpoint secret rotated.", true);
        } catch (error) {
          showMessage("dashboard-message", getErrorMessage(error));
        }
      },
    );
    return;
  }
  if (action === "delete") {
    openEndpointConfirmation(
      "Delete endpoint",
      `Delete ${endpoint.description || new URL(endpoint.url).host}? Existing delivery history remains, but new events will stop using this endpoint.`,
      "Delete",
      async () => {
        try {
          await requestApi(`/v1/endpoints/${encodeURIComponent(endpointId)}`, { method: "DELETE" });
          rememberEndpointUrl(endpoint.url);
          await loadEndpoints();
          showMessage("dashboard-message", "Endpoint deleted.", true);
        } catch (error) {
          showMessage("dashboard-message", getErrorMessage(error));
        }
      },
    );
  }
}

function openEndpointConfirmation(title, message, actionLabel, action) {
  document.getElementById("endpoint-confirm-title").textContent = title;
  document.getElementById("endpoint-confirm-message").textContent = message;
  document.getElementById("endpoint-confirm-action").textContent = actionLabel;
  document.getElementById("endpoint-confirm-action").onclick = async () => {
    document.getElementById("endpoint-confirm-dialog").close();
    await action();
  };
  document.getElementById("endpoint-confirm-dialog").showModal();
}

function openEndpointEditDialog(endpoint) {
  document.getElementById("endpoint-edit-title").textContent =
    `Edit ${endpoint.description || new URL(endpoint.url).host}`;
  document.getElementById("endpoint-edit-url").value = endpoint.url;
  document.getElementById("endpoint-edit-name").value = endpoint.description || "";
  document.getElementById("endpoint-edit-types").value = endpoint.event_types.join(", ");
  document.getElementById("endpoint-edit-form").dataset.endpointId = endpoint.id;
  document.getElementById("endpoint-edit-dialog").showModal();
}

// Loads the newly selected project's private endpoints, events, and deliveries.
async function handleProjectChange(event) {
  activeProjectId = event.currentTarget.value;
  deliveryStatusSelect = "";
  eventTypeFilter = "";
  deliveryEndpointFilter = "";
  document.getElementById("event-filter").value = "";
  document.getElementById("delivery-status-filter").value = "";
  document.getElementById("delivery-endpoint-filter").value = "";
  persistDashboardState();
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
document.getElementById("endpoint-url").addEventListener("input", updateDuplicateEndpointMessage);
document.getElementById("endpoint-name-toggle").addEventListener("click", (event) => {
  const button = event.currentTarget;
  const field = document.getElementById("endpoint-name-field");
  const shouldOpen = field.hidden;
  field.hidden = !shouldOpen;
  button.setAttribute("aria-expanded", String(shouldOpen));
  button.textContent = shouldOpen ? "Hide name" : "Add a name";
  if (shouldOpen) document.getElementById("endpoint-description").focus();
});
document.getElementById("endpoint-types-all").addEventListener("click", () => {
  clearEndpointTypeChips();
  document.getElementById("endpoint-types").value = "";
});
document.getElementById("endpoint-types").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === ",") {
    event.preventDefault();
    if (addEndpointTypeChip(event.currentTarget.value)) event.currentTarget.value = "";
  }
});
document.getElementById("endpoint-types").addEventListener("blur", (event) => {
  if (addEndpointTypeChip(event.currentTarget.value)) event.currentTarget.value = "";
});
document.getElementById("endpoint-search").addEventListener("input", (event) => {
  const query = event.currentTarget.value.trim().toLowerCase();
  document.querySelectorAll("#endpoints-list .endpoint-slim-row").forEach((row) => {
    row.hidden = query.length > 0 &&
      !row.textContent.toLowerCase().includes(query);
  });
});
document.getElementById("endpoint-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const endpointId = event.currentTarget.dataset.endpointId;
  const url = document.getElementById("endpoint-edit-url").value.trim();
  const name = document.getElementById("endpoint-edit-name").value.trim();
  const types = document.getElementById("endpoint-edit-types").value
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  if (!url) {
    setFieldError("endpoint-edit-url", "endpoint-edit-url-error", "Enter the endpoint URL.");
    document.getElementById("endpoint-edit-url").focus();
    return;
  }
  setFieldError("endpoint-edit-url", "endpoint-edit-url-error", "");
  try {
    await requestApi(`/v1/endpoints/${encodeURIComponent(endpointId)}`, {
      method: "PATCH",
      body: JSON.stringify({ url, description: name || null, event_types: types }),
    });
    document.getElementById("endpoint-edit-dialog").close();
    await loadEndpoints();
    showMessage("dashboard-message", "Endpoint updated.", true);
  } catch (error) {
    setFieldError("endpoint-edit-url", "endpoint-edit-url-error", getErrorMessage(error));
  }
});
document.getElementById("endpoint-confirm-cancel").addEventListener("click", () => {
  document.getElementById("endpoint-confirm-dialog").close();
});
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => {
    document.getElementById(button.dataset.closeDialog).close();
  });
});
document.getElementById("copy-secret-button").addEventListener("click", async () => {
  await copyText(document.getElementById("secret-value").textContent, "Endpoint secret copied.");
});
document.getElementById("event-form").addEventListener("submit", handleCreateEvent);
document.getElementById("event-type").addEventListener("input", updateEventDeliveryPreview);
document.getElementById("event-data").addEventListener("input", (event) => {
  setFieldError("event-data", "event-data-error", "");
});
document.getElementById("insert-event-example").addEventListener("click", () => {
  document.getElementById("event-data").value = '{ "orderId": "ORD-1042" }';
  setFieldError("event-data", "event-data-error", "");
});
document.getElementById("scroll-to-event").addEventListener("click", async () => {
  if (!lastSentEventId) return;
  eventTypeFilter = lastSentEventType;
  persistDashboardState();
  await loadEvents();
  const eventButton = document.querySelector(
    `#events-list .event-link[data-event-id="${CSS.escape(lastSentEventId)}"]`,
  );
  if (eventButton) {
    eventButton.scrollIntoView({ behavior: "smooth", block: "center" });
  } else {
    document.getElementById("events-list").scrollIntoView({ behavior: "smooth", block: "start" });
  }
});
document.getElementById("refresh-button").addEventListener("click", handleRefresh);
document.getElementById("event-filter").addEventListener("change", (event) => {
  eventTypeFilter = event.currentTarget.value;
  persistDashboardState();
  loadEvents(true).catch((error) => showMessage("dashboard-message", getErrorMessage(error)));
});
document.getElementById("events-load-more").addEventListener("click", () => {
  eventsPage += 1;
  loadEvents(false).catch((error) => showMessage("dashboard-message", getErrorMessage(error)));
});
document.getElementById("deliveries-load-more").addEventListener("click", () => {
  deliveriesPage += 1;
  loadDeliveries(false).catch((error) => showMessage("dashboard-message", getErrorMessage(error)));
});
document.getElementById("delivery-status-filter").addEventListener("change", (event) => {
  deliveryStatusSelect = event.currentTarget.value;
  document.getElementById("delivery-filter-disclosure").open = false;
  updateDeliveryFilterSummary();
  persistDashboardState();
  loadDeliveries(true).catch((error) => showMessage("dashboard-message", getErrorMessage(error)));
});
document.getElementById("delivery-endpoint-filter").addEventListener("change", (event) => {
  deliveryEndpointFilter = event.currentTarget.value;
  document.getElementById("delivery-filter-disclosure").open = false;
  updateDeliveryFilterSummary();
  persistDashboardState();
  loadDeliveries(true).catch((error) => showMessage("dashboard-message", getErrorMessage(error)));
});
document.addEventListener("click", (event) => {
  if (!event.target.closest(".endpoint-menu-wrap")) {
    document.querySelectorAll(".endpoint-menu").forEach((menu) => {
      menu.hidden = true;
    });
    document.querySelectorAll(".endpoint-menu-button").forEach((button) => {
      button.setAttribute("aria-expanded", "false");
    });
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    document.querySelectorAll(".endpoint-menu").forEach((menu) => {
      menu.hidden = true;
    });
  }
});
loadDashboard();
