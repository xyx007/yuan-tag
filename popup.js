import "./convert.js";
import { isFreshRateCache, isRateTable, RATE_CACHE_DEFAULTS } from "./rates.js";
import { sitePermission, WEBSITE_ACCESS } from "./site-access.js";

const { toCny, dollarCurrencies, siteDollarKey } = globalThis.CnyConvert;
const DEFAULT_RATE_CURRENCIES = ["usd", "jpy"];
const currencyNames = new Intl.DisplayNames(["zh-CN"], { type: "currency" });

const pageState = document.querySelector("#page-state");
const explain = document.querySelector("#explain");
const enabledInput = document.querySelector("#enabled");
const refreshButton = document.querySelector("#refresh");
const rateGrid = document.querySelector("#rate-grid");
const rateCurrencyHint = document.querySelector("#rate-currency-hint");
const rateWhen = document.querySelector("#rate-when");
const currencySetting = document.querySelector("#site-currency");
const currencySelect = document.querySelector("#dollar-currency");
const autoDollarOption = document.querySelector("#auto-dollar-option");
const manualCurrencyOptions = document.querySelector("#manual-currency-options");
const currencyStatus = document.querySelector("#currency-status");
let site = null;
let confirmedOn = false;
let hasWebsiteAccess = false;
let savedDollar = "";
let autoDollarRequest = 0;
let currencyContext = null;
let rateTable = null;

document.querySelector("#version").textContent = `v${chrome.runtime.getManifest().version}`;

enabledInput.addEventListener("change", () => toggleSite());
currencySelect.addEventListener("change", () => saveDollarCurrency());
refreshButton.addEventListener("click", () => refreshRates(true));

init().catch(() => {
  if (!site) pageState.textContent = "暂不可用";
  explain.textContent = "无法读取网站设置，请重新打开扩展。";
});

async function init() {
  const stored = await chrome.storage.local.get({
    enabledHosts: {},
    ...RATE_CACHE_DEFAULTS,
  });
  showRates({ ...stored, stale: !isFreshRateCache(stored) });
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const reason = tab?.id == null ? "未找到可换算的网页。" : skipReason(tab.url);
  const host = reason ? "" : new URL(tab.url).hostname;
  if (!reason) site = { tabId: tab.id, host };
  if (site) {
    hasWebsiteAccess = await chrome.permissions.contains(WEBSITE_ACCESS);
    confirmedOn = stored.enabledHosts?.[host] === true && (hasWebsiteAccess || await chrome.permissions.contains(sitePermission(host)));
  }
  enabledInput.checked = confirmedOn;
  enabledInput.disabled = Boolean(reason);
  showHost(host, reason, enabledInput.checked);
  if (site) await initDollarCurrency(host);
  if (!isFreshRateCache(stored)) {
    await refreshRates(false);
  } else {
    refreshButton.disabled = false;
  }
}

async function initDollarCurrency(host) {
  const key = siteDollarKey(host);
  const stored = await chrome.storage.local.get({ [key]: "" });
  for (const currency of dollarCurrencies) {
    const code = currency.toUpperCase();
    const option = document.createElement("option");
    option.value = currency;
    option.textContent = `${currencyNames.of(code)} (${code})`;
    manualCurrencyOptions.append(option);
  }
  savedDollar = dollarCurrencies.includes(stored[key]) ? stored[key] : "";
  currencySelect.value = savedDollar;
  currencySelect.disabled = false;
  refreshAutoDollar();
}

async function refreshAutoDollar() {
  const { tabId, host } = site;
  const request = ++autoDollarRequest;
  if (!confirmedOn) {
    currencyContext = null;
    currencySetting.hidden = true;
    renderRates();
    return;
  }
  const result = await chrome.tabs.sendMessage(tabId, { type: "cny-auto-dollar", host }, { frameId: 0 }).catch(() => null);
  if (request !== autoDollarRequest) return;

  currencyContext = result;
  currencySetting.hidden = result?.hasBareDollar !== true;
  if (!currencySetting.hidden) {
    const { currency } = result;
    const name = currency ? currencyNames.of(currency.toUpperCase()) : "币种不明确";
    autoDollarOption.textContent = `自动判断（${name}）`;
  }
  renderRates();
}

async function saveDollarCurrency() {
  if (!site || currencySetting.hidden || currencySelect.disabled) return;
  const value = currencySelect.value;
  const key = siteDollarKey(site.host);
  currencySelect.disabled = true;
  currencyStatus.textContent = "";
  try {
    if (dollarCurrencies.includes(value)) await chrome.storage.local.set({ [key]: value });
    else if (value === "") await chrome.storage.local.remove(key);
    else throw new Error("无效的币种设置");
    savedDollar = value;
    renderRates();
    if (value === "") refreshAutoDollar();
  } catch {
    currencyStatus.textContent = "未能保存币种，请重试。";
  } finally {
    currencySelect.value = savedDollar;
    currencySelect.disabled = false;
  }
}

async function toggleSite() {
  if (!site || enabledInput.disabled) return;
  const on = enabledInput.checked;
  enabledInput.checked = confirmedOn;
  enabledInput.disabled = true;
  explain.textContent = on ? "正在开启换算…" : "正在关闭换算…";
  try {
    const state = await chrome.runtime.sendMessage({ type: "cny-toggle", ...site, on });
    if (state?.permissionDenied) {
      hasWebsiteAccess = false;
      explain.textContent = "允许访问所有网站后，即可开启当前网站的换算。";
      return;
    }
    if (state?.on !== on) throw new Error("开关状态未确认");
    confirmedOn = state.on;
    if (on) hasWebsiteAccess = true;
    showHost(site.host, "", confirmedOn);
    refreshAutoDollar();
  } catch {
    explain.textContent = on ? "当前页面无法开启换算。" : "暂时无法关闭换算，请重试。";
  } finally {
    enabledInput.checked = confirmedOn;
    enabledInput.disabled = false;
  }
}

async function refreshRates(force) {
  refreshButton.disabled = true;
  rateWhen.textContent = "正在更新汇率…";
  try {
    const loaded = await chrome.runtime.sendMessage({ type: "rates", force });
    if (!loaded) throw new Error("暂无可用汇率");
    showRates(loaded);
  } catch {
    rateWhen.textContent = "汇率更新失败，请重试。";
  } finally {
    refreshButton.disabled = false;
  }
}

function showHost(host, reason, on) {
  if (reason) {
    pageState.textContent = "不可用";
    explain.textContent = reason;
    return;
  }
  pageState.textContent = host;
  if (on) {
    explain.textContent = "换算已开启，新出现的价格也会自动标注。";
  } else if (hasWebsiteAccess) {
    explain.textContent = "开启后，外币价格旁会显示人民币金额。";
  } else {
    explain.textContent = "首次开启时，Chrome 会请求访问所有网站。元价签只在已开启的网站换算。";
  }
}

function skipReason(url) {
  if (!url) return "请打开支持换算的网页。";
  let protocol;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return "无法读取此网页的地址。";
  }
  if (protocol !== "http:" && protocol !== "https:") return "此页面不支持价格换算。";
  return "";
}

function showRates({ rates, rateDate, fetchedAt, stale }) {
  rateTable = isRateTable(rates) ? rates : null;
  renderRates();
  if (!rateTable) {
    rateWhen.textContent = "暂无可用汇率。";
    return;
  }
  const details = [`汇率日期 ${rateDate ?? "未知"}`];
  if (fetchedAt) details.push(`获取时间 ${formatWhen(fetchedAt)}`);
  if (stale) details.unshift("沿用上次汇率");
  rateWhen.textContent = details.join("\n");
}

function renderRates() {
  const priceCurrencies = currencyContext?.priceCurrencies;
  let currencies = priceCurrencies?.length ? priceCurrencies : DEFAULT_RATE_CURRENCIES;
  if (currencyContext?.hasBareDollar === true) {
    const currency = savedDollar || currencyContext.currency;
    currencies = currency ? [currency] : [];
  }
  rateGrid.replaceChildren(...currencies.map(createRate));
  rateGrid.hidden = !currencies.length;
  rateCurrencyHint.hidden = Boolean(currencies.length);
}

function createRate(currency) {
  let units = currency === "jpy" ? 100 : 1;
  const amount = toCny(units, currency, rateTable);
  if (amount > 0 && amount < 0.1) units *= 10 ** Math.ceil(Math.log10(0.1 / amount));

  const row = document.createElement("div");
  const label = document.createElement("dt");
  const value = document.createElement("dd");
  label.textContent = `${units.toLocaleString("zh-CN")} ${currencyNames.of(currency.toUpperCase())}`;
  value.textContent = yuan(toCny(units, currency, rateTable));
  row.append(label, value);
  return row;
}

function yuan(amount) {
  if (amount == null) return "—";
  const body = amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `≈ ¥${body}`;
}

function formatWhen(ts) {
  const date = new Date(ts);
  const clock = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  const sameDay = new Date().toDateString() === date.toDateString();
  return `${sameDay ? "今天" : date.toLocaleDateString("zh-CN")} ${clock}`;
}
