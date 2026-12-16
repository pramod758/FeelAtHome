import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const config = window.HOSTEL_SUPABASE_CONFIG;
const loginView = document.getElementById("login-view");
const appView = document.getElementById("app-view");
const loginNotice = document.getElementById("login-notice");
const appNotice = document.getElementById("app-notice");
const today = new Date();
const todayISO = localDate(today);
const monthISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`;
let supabase;
let currentUser;
let tenants = [];
let charges = [];

function localDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatCurrency(value) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(new Date(`${value}T00:00:00`));
}

function formatMonth(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" }).format(new Date(`${value}T00:00:00`));
}

function showNotice(element, message) {
  element.textContent = message;
}

function showLogin(message = "") {
  loginView.hidden = false;
  appView.hidden = true;
  showNotice(loginNotice, message);
}

function getTenant(charge) {
  return charge.hostel_tenants || tenants.find((tenant) => tenant.id === charge.tenant_id) || {};
}

function amountPaid(charge) {
  return (charge.hostel_payments || []).reduce((total, payment) => total + Number(payment.amount), 0);
}

function balanceFor(charge) {
  return Math.max(0, Number(charge.amount) - amountPaid(charge));
}

function chargeStatus(charge) {
  const balance = balanceFor(charge);
  if (!balance) return { label: "Paid", className: "paid" };
  if (charge.due_date < todayISO) {
    return { label: amountPaid(charge) ? "Part paid · overdue" : "Overdue", className: "unpaid" };
  }
  if (amountPaid(charge)) return { label: "Part paid", className: "partial" };
  return { label: "Due", className: "current" };
}

function setTableMessage(tbody, empty, rows, message) {
  empty.hidden = rows.length > 0;
  empty.textContent = message;
  tbody.replaceChildren(...rows);
}

function cell(text, className = "") {
  const td = document.createElement("td");
  td.textContent = text;
  if (className) td.className = className;
  return td;
}

function residentCell(tenant) {
  const td = document.createElement("td");
  const name = document.createElement("span");
  name.className = "table-primary";
  name.textContent = tenant.full_name || "Resident";
  td.append(name);
  if (tenant.phone) {
    const phone = document.createElement("small");
    phone.className = "table-secondary";
    phone.textContent = tenant.phone;
    td.append(phone);
  }
  return td;
}

function statusCell(charge) {
  const status = chargeStatus(charge);
  const td = document.createElement("td");
  const badge = document.createElement("span");
  badge.className = `status ${status.className}`;
  badge.textContent = status.label;
  td.append(badge);
  return td;
}

function createButton(text, callback, className = "row-action") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", callback);
  return button;
}

function makeReceiptButton(payment) {
  return createButton("View receipt", () => openReceipt(payment), "receipt-button");
}

function allChargePayments() {
  return charges.flatMap((charge) => (charge.hostel_payments || []).map((payment) => ({
    ...payment,
    charge_id: charge.id,
    billing_month: charge.billing_month,
    tenant: getTenant(charge)
  })));
}

function renderOverview() {
  const activeTenants = tenants.filter((tenant) => tenant.is_active);
  const openCharges = charges.filter((charge) => balanceFor(charge) > 0);
  const overdueCharges = openCharges.filter((charge) => charge.due_date < todayISO);
  const currentPayments = allChargePayments().filter((payment) => payment.payment_date.slice(0, 7) === todayISO.slice(0, 7));
  const collected = currentPayments.reduce((total, payment) => total + Number(payment.amount), 0);
  const outstanding = openCharges.reduce((total, charge) => total + balanceFor(charge), 0);
  const overdue = overdueCharges.reduce((total, charge) => total + balanceFor(charge), 0);
  document.getElementById("stat-residents").textContent = String(activeTenants.length);
  document.getElementById("stat-collected").textContent = formatCurrency(collected);
  document.getElementById("stat-payment-count").textContent = `${currentPayments.length} payment${currentPayments.length === 1 ? "" : "s"} recorded this month`;
  document.getElementById("stat-outstanding").textContent = formatCurrency(outstanding);
  document.getElementById("stat-overdue").textContent = formatCurrency(overdue);
  document.getElementById("stat-overdue-count").textContent = `${overdueCharges.length} overdue charge${overdueCharges.length === 1 ? "" : "s"}`;
  document.getElementById("current-month").textContent = formatMonth(monthISO);

  const dueRows = [...openCharges].sort((a, b) => a.due_date.localeCompare(b.due_date)).slice(0, 6).map((charge) => {
    const tenant = getTenant(charge);
    const row = document.createElement("tr");
    row.append(residentCell(tenant), cell(tenant.room_number || "—"), cell(formatDate(charge.due_date)), cell(formatCurrency(balanceFor(charge)), "table-primary"));
    const action = document.createElement("td");
    action.append(createButton("Record", () => focusPayment(charge.id)));
    row.append(action);
    return row;
  });
  setTableMessage(document.getElementById("overview-dues"), document.getElementById("overview-dues-empty"), dueRows, "All charges are paid. Nice work!");

  const latest = allChargePayments().sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5);
  const recentRows = latest.map((payment) => {
    const row = document.createElement("tr");
    row.append(residentCell(payment.tenant), cell(formatDate(payment.payment_date)), cell(methodLabel(payment.method)), cell(formatCurrency(payment.amount), "table-primary"));
    const receipt = document.createElement("td");
    receipt.append(makeReceiptButton(payment));
    row.append(receipt);
    return row;
  });
  setTableMessage(document.getElementById("recent-payments"), document.getElementById("recent-payments-empty"), recentRows, "No payments have been recorded yet.");

  document.getElementById("report-unpaid").textContent = formatCurrency(outstanding);
  document.getElementById("report-past-due").textContent = formatCurrency(overdue);
  document.getElementById("report-open-count").textContent = String(openCharges.length);
}

function renderTenants() {
  const search = document.getElementById("resident-search").value.trim().toLowerCase();
  const filtered = tenants.filter((tenant) => [tenant.full_name, tenant.room_number, tenant.phone]
    .some((value) => String(value || "").toLowerCase().includes(search)));
  document.getElementById("resident-count").textContent = `${tenants.filter((tenant) => tenant.is_active).length} active`;
  const rows = filtered.map((tenant) => {
    const row = document.createElement("tr");
    row.append(residentCell(tenant), cell(tenant.room_number), cell(tenant.phone || "—"), cell(formatCurrency(tenant.monthly_rent)));
    const status = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = `status ${tenant.is_active ? "paid" : "current"}`;
    badge.textContent = tenant.is_active ? "Active" : "Inactive";
    status.append(badge);
    const action = document.createElement("td");
    const deleteButton = createButton("Delete", () => deleteResident(tenant), "row-action delete-action");
    const hasCharges = charges.some((charge) => charge.tenant_id === tenant.id);
    if (hasCharges) {
      deleteButton.disabled = true;
      deleteButton.title = "Delete unpaid charges first. Charges with payment history cannot be deleted.";
    }
    action.append(deleteButton);
    row.append(status, action);
    return row;
  });
  setTableMessage(document.getElementById("resident-list"), document.getElementById("resident-empty"), rows, tenants.length ? "No residents match your search." : "Add a resident to get started.");

}

function renderCharges() {
  const search = document.getElementById("charge-search").value.trim().toLowerCase();
  const filtered = [...charges].filter((charge) => {
    const tenant = getTenant(charge);
    return `${tenant.full_name || ""} ${tenant.room_number || ""} ${formatMonth(charge.billing_month)}`.toLowerCase().includes(search);
  }).sort((a, b) => b.billing_month.localeCompare(a.billing_month) || a.due_date.localeCompare(b.due_date));
  const rows = filtered.map((charge) => {
    const row = document.createElement("tr");
    row.append(residentCell(getTenant(charge)), cell(formatMonth(charge.billing_month)), cell(formatDate(charge.due_date)), cell(formatCurrency(charge.amount)), cell(formatCurrency(amountPaid(charge))), cell(formatCurrency(balanceFor(charge)), "table-primary"), statusCell(charge));
    const action = document.createElement("td");
    const deleteButton = createButton("Delete", () => deleteCharge(charge), "row-action delete-action");
    const hasPayments = (charge.hostel_payments || []).length > 0;
    if (hasPayments) {
      deleteButton.disabled = true;
      deleteButton.title = "Charges with payment records cannot be deleted.";
    }
    action.append(deleteButton);
    row.append(action);
    return row;
  });
  setTableMessage(document.getElementById("charge-list"), document.getElementById("charge-empty"), rows, charges.length ? "No charges match your search." : "Monthly charges will be generated automatically.");
}

function renderPayments() {
  const search = document.getElementById("payment-search").value.trim().toLowerCase();
  const allPayments = allChargePayments().sort((a, b) => b.payment_date.localeCompare(a.payment_date) || b.created_at.localeCompare(a.created_at));
  const filtered = allPayments.filter((payment) => `${payment.tenant.full_name || ""} ${payment.tenant.room_number || ""} ${payment.reference || ""} ${methodLabel(payment.method)}`.toLowerCase().includes(search));
  const rows = filtered.map((payment) => {
    const row = document.createElement("tr");
    row.append(residentCell(payment.tenant), cell(formatMonth(payment.billing_month)), cell(formatDate(payment.payment_date)), cell(methodLabel(payment.method)), cell(payment.reference || "—"), cell(formatCurrency(payment.amount), "table-primary"));
    const receipt = document.createElement("td");
    receipt.append(makeReceiptButton(payment));
    const action = document.createElement("td");
    action.append(createButton("Delete", () => deletePayment(payment), "row-action delete-action"));
    row.append(receipt, action);
    return row;
  });
  setTableMessage(document.getElementById("payment-list"), document.getElementById("payment-empty"), rows, allPayments.length ? "No payments match your search." : "Payments you record will appear here.");
}

function renderDues() {
  const search = document.getElementById("dues-search").value.trim().toLowerCase();
  const openCharges = charges.filter((charge) => balanceFor(charge) > 0)
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .filter((charge) => {
      const tenant = getTenant(charge);
      return `${tenant.full_name || ""} ${tenant.room_number || ""}`.toLowerCase().includes(search);
    });
  const rows = openCharges.map((charge) => {
    const tenant = getTenant(charge);
    const row = document.createElement("tr");
    row.append(residentCell(tenant), cell(tenant.room_number || "—"), cell(formatMonth(charge.billing_month)), cell(formatDate(charge.due_date)), cell(formatCurrency(charge.amount)), cell(formatCurrency(amountPaid(charge))), cell(formatCurrency(balanceFor(charge)), "table-primary"), statusCell(charge));
    const action = document.createElement("td");
    action.append(createButton("Record payment", () => focusPayment(charge.id)));
    row.append(action);
    return row;
  });
  setTableMessage(document.getElementById("dues-list"), document.getElementById("dues-empty"), rows, charges.some((charge) => balanceFor(charge) > 0) ? "No charges match your search." : "No balances outstanding.");
}

function renderAll() {
  renderOverview();
  renderTenants();
  renderCharges();
  renderPayments();
  renderDues();
  updatePaymentChargeOptions();
}

function methodLabel(method) {
  const labels = { cash: "Cash", upi: "UPI", bank_transfer: "Bank transfer", card: "Card", other: "Other" };
  return labels[method] || "Other";
}

function updatePaymentChargeOptions() {
  const select = document.getElementById("payment-charge");
  const previous = select.value;
  select.replaceChildren(new Option("Choose outstanding charge", ""));
  const open = charges.filter((charge) => balanceFor(charge) > 0).sort((a, b) => a.due_date.localeCompare(b.due_date));
  open.forEach((charge) => {
    const tenant = getTenant(charge);
    const label = `${tenant.full_name || "Resident"} · Room ${tenant.room_number || "—"} · ${formatMonth(charge.billing_month)} · ${formatCurrency(balanceFor(charge))} due`;
    select.add(new Option(label, charge.id));
  });
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  updatePaymentBalance();
}

function updatePaymentBalance() {
  const charge = charges.find((item) => item.id === document.getElementById("payment-charge").value);
  const amount = document.getElementById("payment-amount");
  const hint = document.getElementById("payment-balance-hint");
  if (!charge) {
    hint.textContent = "Choose an outstanding charge to see its current balance.";
    amount.removeAttribute("max");
    return;
  }
  const balance = balanceFor(charge);
  hint.textContent = `Remaining balance: ${formatCurrency(balance)}. Enter an amount up to this balance.`;
  amount.max = balance.toFixed(2);
}

async function loadData() {
  showNotice(appNotice, "");
  await ensureMonthlyCharges();
  const [tenantResult, chargeResult] = await Promise.all([
    supabase.from("hostel_tenants").select("id, full_name, phone, room_number, monthly_rent, joined_on, is_active, created_at").order("full_name"),
    supabase.from("hostel_charges").select("id, tenant_id, billing_month, amount, due_date, created_at, hostel_tenants(id, full_name, phone, room_number), hostel_payments(id, amount, payment_date, method, reference, notes, created_at)").order("billing_month", { ascending: false })
  ]);
  if (tenantResult.error || chargeResult.error) {
    const error = tenantResult.error || chargeResult.error;
    showNotice(appNotice, `Could not load hostel records: ${error.message}. Check that the setup SQL has been run.`);
    return;
  }

  tenants = tenantResult.data;
  charges = chargeResult.data;
  renderAll();
}

async function ensureMonthlyCharges() {
  const { error } = await supabase.rpc("generate_hostel_monthly_charges", {
    target_month: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-01`
  });
  if (error) {
    showNotice(appNotice, `Monthly charge generation failed: ${error.message}. Run the latest hostel-setup.sql in the hostel Supabase project, then refresh.`);
    return null;
  }
}

async function openApp(user) {
  const { data: profile, error } = await supabase.from("hostel_staff").select("id, email, full_name").eq("id", user.id).maybeSingle();
  if (error) {
    showLogin(`Could not verify staff access: ${error.message}`);
    return;
  }
  if (!profile) {
    await supabase.auth.signOut();
    showLogin("This account has not been granted access to the hostel app. Ask the hostel administrator.");
    return;
  }
  currentUser = user;
  loginView.hidden = true;
  appView.hidden = false;
  const displayName = profile.full_name || profile.email || "Staff";
  document.getElementById("user-name").textContent = displayName;
  document.getElementById("user-email").textContent = profile.email || "";
  document.getElementById("user-avatar").textContent = displayName.charAt(0).toUpperCase();
  document.getElementById("today-label").textContent = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium" }).format(today);
  document.getElementById("payment-date").value = todayISO;
  document.getElementById("resident-joined-on").value = todayISO;
  await loadData();
}


function focusPayment(chargeId) {
  document.getElementById("payment-charge").value = chargeId;
  updatePaymentBalance();
  window.location.hash = "payments";
  document.getElementById("payment-amount").focus();
}

function openReceipt(payment) {
  const dialog = document.getElementById("receipt-dialog");
  const content = document.getElementById("receipt-content");
  const fields = [
    ["Received from", payment.tenant.full_name || "Resident"],
    ["Room", payment.tenant.room_number || "—"],
    ["Payment date", formatDate(payment.payment_date)],
    ["For billing month", formatMonth(payment.billing_month)],
    ["Payment method", methodLabel(payment.method)],
    ["Reference", payment.reference || "—"]
  ];
  content.replaceChildren();
  const brand = document.createElement("div");
  brand.className = "receipt-brand";
  const mark = document.createElement("span");
  mark.className = "brand-icon";
  mark.textContent = "H";
  const brandText = document.createElement("span");
  const name = document.createElement("strong");
  name.textContent = "HOSTEL";
  const caption = document.createElement("small");
  caption.textContent = "PAYMENT LEDGER";
  brandText.append(name, caption);
  brand.append(mark, brandText);
  const title = document.createElement("h2");
  title.className = "receipt-title";
  title.id = "receipt-heading";
  title.textContent = "Payment receipt";
  const id = document.createElement("p");
  id.className = "receipt-id";
  id.textContent = `Receipt · ${payment.id.slice(0, 8).toUpperCase()}`;
  const amount = document.createElement("div");
  amount.className = "receipt-amount";
  const amountLabel = document.createElement("small");
  amountLabel.textContent = "AMOUNT RECEIVED";
  const amountValue = document.createElement("strong");
  amountValue.textContent = formatCurrency(payment.amount);
  amount.append(amountLabel, amountValue);
  const details = document.createElement("div");
  details.className = "receipt-details";
  fields.forEach(([label, value]) => {
    const field = document.createElement("div");
    const fieldLabel = document.createElement("small");
    fieldLabel.textContent = label;
    const fieldValue = document.createElement("strong");
    fieldValue.textContent = value;
    field.append(fieldLabel, fieldValue);
    details.append(field);
  });
  const note = document.createElement("p");
  note.className = "receipt-thanks";
  note.textContent = payment.notes || "Thank you. Please keep this receipt for your records.";
  content.append(brand, title, id, amount, details, note);
  dialog.showModal();
}

async function deleteResident(tenant) {
  if (charges.some((charge) => charge.tenant_id === tenant.id)) {
    showNotice(appNotice, "Delete this resident's unpaid charges first. Charges with payment history must be kept.");
    return;
  }
  if (!window.confirm(`Permanently delete ${tenant.full_name} and their resident record? This cannot be undone.`)) return;

  const { error } = await supabase.from("hostel_tenants").delete().eq("id", tenant.id);
  if (error) {
    showNotice(appNotice, `Could not delete resident: ${error.message}`);
    return;
  }
  await loadData();
}

async function deleteCharge(charge) {
  if ((charge.hostel_payments || []).length) {
    showNotice(appNotice, "This charge has payment records and cannot be deleted.");
    return;
  }
  const tenant = getTenant(charge);
  if (!window.confirm(`Delete the ${formatMonth(charge.billing_month)} charge for ${tenant.full_name || "this resident"}? It will not be generated again.`)) return;

  const { error } = await supabase.rpc("delete_hostel_charge", {
    target_charge_id: charge.id
  });
  if (error) {
    showNotice(appNotice, `Could not delete charge: ${error.message}. Run the latest hostel-setup.sql in Supabase if the delete function is unavailable.`);
    return;
  }
  await loadData();
}

async function deletePayment(payment) {
  const tenantName = payment.tenant.full_name || "this resident";
  if (!window.confirm(`Delete the ${formatCurrency(payment.amount)} payment from ${tenantName}? The active payment record will be removed, but a staff audit copy will be retained.`)) return;

  const { error } = await supabase.rpc("delete_hostel_payment", {
    target_payment_id: payment.id
  });
  if (error) {
    showNotice(appNotice, `Could not delete payment: ${error.message}. Run the latest hostel-setup.sql in Supabase if the delete function is unavailable.`);
    return;
  }
  await loadData();
}

document.getElementById("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  showNotice(loginNotice, "");
  const { data, error } = await supabase.auth.signInWithPassword({
    email: document.getElementById("login-email").value.trim(),
    password: document.getElementById("login-password").value
  });
  if (error) {
    showNotice(loginNotice, `Could not sign in: ${error.message}`);
    return;
  }
  await openApp(data.user);
});

document.getElementById("signout-button").addEventListener("click", async () => {
  const { error } = await supabase.auth.signOut();
  if (error) {
    showNotice(appNotice, `Could not sign out: ${error.message}`);
    return;
  }
  currentUser = undefined;
  showLogin();
});

document.getElementById("refresh-button").addEventListener("click", loadData);
document.getElementById("resident-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  const { error } = await supabase.from("hostel_tenants").insert({
    full_name: String(values.get("full_name")).trim(),
    room_number: String(values.get("room_number")).trim(),
    phone: String(values.get("phone")).trim() || null,
    monthly_rent: Number(values.get("monthly_rent")),
    joined_on: values.get("joined_on"),
    is_active: true
  });
  if (error) {
    showNotice(appNotice, `Could not add resident: ${error.message}`);
    return;
  }
  form.reset();
  showNotice(appNotice, "Resident added.");
  await loadData();
});

document.getElementById("payment-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  const charge = charges.find((item) => item.id === values.get("charge_id"));
  const paymentAmount = Number(values.get("amount"));
  if (!charge || paymentAmount <= 0 || paymentAmount > balanceFor(charge)) {
    showNotice(appNotice, "Enter a payment amount greater than zero and no more than the remaining balance.");
    return;
  }
  const { error } = await supabase.from("hostel_payments").insert({
    charge_id: charge.id,
    amount: paymentAmount,
    payment_date: values.get("payment_date"),
    method: values.get("method"),
    reference: String(values.get("reference")).trim() || null,
    notes: String(values.get("notes")).trim() || null,
    recorded_by: currentUser.id
  });
  if (error) {
    showNotice(appNotice, `Could not record payment: ${error.message}`);
    return;
  }
  form.reset();
  document.getElementById("payment-date").value = todayISO;
  showNotice(appNotice, "Payment saved.");
  await loadData();
});

document.getElementById("payment-charge").addEventListener("change", updatePaymentBalance);
document.getElementById("resident-search").addEventListener("input", renderTenants);
document.getElementById("charge-search").addEventListener("input", renderCharges);
document.getElementById("payment-search").addEventListener("input", renderPayments);
document.getElementById("dues-search").addEventListener("input", renderDues);
document.getElementById("receipt-close").addEventListener("click", () => document.getElementById("receipt-dialog").close());
document.getElementById("receipt-print").addEventListener("click", () => {
  document.body.classList.add("printing-receipt");
  window.print();
  document.body.classList.remove("printing-receipt");
});
document.getElementById("print-dues").addEventListener("click", () => {
  document.body.classList.add("printing-report");
  window.print();
  document.body.classList.remove("printing-report");
});
document.querySelectorAll(".nav-link, .action-card, .inline-link").forEach((link) => {
  link.addEventListener("click", () => {
    const target = link.getAttribute("href");
    const title = document.getElementById("page-title");
    const names = { "#overview": "Overview", "#residents": "Residents", "#charges": "Monthly charges", "#payments": "Payments", "#dues": "Dues & reports" };
    if (names[target]) title.textContent = names[target];
    document.querySelectorAll(".nav-link").forEach((nav) => nav.classList.toggle("active", nav.getAttribute("href") === target));
  });
});

async function initialize() {
  if (!config || !config.url || !config.publishableKey) {
    showLogin("The separate hostel Supabase project is not configured yet. Add its URL and publishable key in assets/hostel-config.js.");
    return;
  }
  supabase = createClient(config.url, config.publishableKey);
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    showLogin(`Could not check your session: ${error.message}`);
    return;
  }
  if (data.session) await openApp(data.session.user);
  else showLogin();
}

initialize();
