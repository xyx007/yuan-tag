const RATE_URL = "https://latest.currency-api.pages.dev/v1/currencies/cny.min.json";
const FALLBACK_RATE_URL = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.min.json";
export const RATE_CACHE_DEFAULTS = { rates: null, rateDate: null, fetchedAt: 0 };
const DAY = 24 * 60 * 60 * 1000;
let pendingLoad = null;

export function isRateTable(rates) {
  return typeof rates?.usd === "number" && rates.usd > 0 && typeof rates.jpy === "number" && rates.jpy > 0;
}

export function isFreshRateCache({ rates, fetchedAt }) {
  return isRateTable(rates) && Date.now() - fetchedAt < DAY;
}

export function loadRates(force = false) {
  if (pendingLoad) {
    // A manual refresh can arrive while the shared cache read is pending.
    pendingLoad.force ||= force;
    return pendingLoad.promise;
  }

  const request = { force };
  pendingLoad = request;
  request.promise = readOrRefreshRates(request);
  return request.promise;
}

async function readOrRefreshRates(request) {
  try {
    const stored = await chrome.storage.local.get(RATE_CACHE_DEFAULTS);
    if (!request.force && isFreshRateCache(stored)) return { ...stored, stale: false };
    return await fetchRates(stored);
  } finally {
    pendingLoad = null;
  }
}

async function fetchRates(stored) {
  try {
    const data = await requestRateData(RATE_URL).catch(() => requestRateData(FALLBACK_RATE_URL));
    const snapshot = { rates: data.cny, rateDate: parseRateDate(data.date), fetchedAt: Date.now() };
    await chrome.storage.local.set(snapshot);
    return { ...snapshot, stale: false };
  } catch (error) {
    if (isRateTable(stored.rates)) return { ...stored, stale: true };
    throw error;
  }
}

async function requestRateData(url) {
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(String(response.status));
  const data = await response.json();
  if (!isRateTable(data?.cny)) throw new Error("汇率格式不对");
  return data;
}

function parseRateDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}
