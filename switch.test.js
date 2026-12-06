import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
const HOST = "shop.test";
const OTHER_HOST = "other.test";
const TAB_ID = 1;
const ORIGIN = `*://${HOST}/*`;
const OTHER_ORIGIN = `*://${OTHER_HOST}/*`;
const ALL_WEB_ORIGINS = "*://*/*";
const DOLLAR_KEY = `siteDollarCurrency:${HOST}`;
const OTHER_DOLLAR_KEY = `siteDollarCurrency:${OTHER_HOST}`;
const RATES = { usd: 0.125, jpy: 20, twd: 4, hkd: 1.25, eur: 0.1, vnd: 4000 };
const CLOUDFLARE_URL = "https://latest.currency-api.pages.dev/v1/currencies/cny.min.json";
const JSDELIVR_URL = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/cny.min.json";
const RATE_ORIGINS = [CLOUDFLARE_URL, JSDELIVR_URL].map((url) => `${new URL(url).origin}/*`);
const script = (host, origin) => ({
  id: `cny-site-${host}`, matches: [origin], js: ["convert.js", "watch.js"],
  runAt: "document_idle", persistAcrossSessions: true,
});
const settle = () => new Promise((resolve) => setImmediate(resolve));
let fixtureId = 0;

async function fixture(t, {
  injectFails = false, initiallyConnected = true, initiallyEnabled = false, initiallyGranted = initiallyEnabled,
  requestGranted = true, websiteAccess = false, extraTabs = [], sync, dollarPreferences = {}, currencySaveFails = false,
  automaticCurrency = "usd", hasBareDollar = true, priceCurrencies = [],
  rateCache = { rates: RATES, fetchedAt: Date.now() },
} = {}) {
  const elements = new Map();
  const listeners = new Map();
  const iconPaths = [];
  const badges = [];
  const titles = [];
  const writes = [];
  const rateWrites = [];
  const requests = [];
  const prompts = [];
  const events = [];
  const currencyStore = { ...dollarPreferences };
  const granted = new Set([OTHER_ORIGIN]);
  const registrations = new Map([[`cny-site-${OTHER_HOST}`, script(OTHER_HOST, OTHER_ORIGIN)]]);
  if (websiteAccess) granted.add(ALL_WEB_ORIGINS);
  if (initiallyGranted) granted.add(ORIGIN);
  if (initiallyEnabled && (initiallyGranted || websiteAccess)) {
    registrations.set(`cny-site-${HOST}`, script(HOST, ORIGIN));
  }
  let handleMessage;
  let handleRemoved;
  let handleInstalled;
  let handleStartup;
  let gesture = false;
  let activeTabId = TAB_ID;
  const tabs = [{ id: TAB_ID, url: `https://${HOST}/` }, ...extraTabs];
  const connected = new Set(extraTabs.map((tab) => tab.id));
  if (initiallyConnected) connected.add(TAB_ID);
  let enabledHosts = { [OTHER_HOST]: true };
  if (initiallyEnabled) enabledHosts[HOST] = true;
  let injections = 0;

  const receive = (message, sender = {}) => new Promise((resolve) => {
    if (handleMessage(message, sender, resolve) !== true) resolve();
  });
  const matches = (url, pattern) => `*://${new URL(url).hostname}/*` === pattern;
  const hasAccess = (pattern) => granted.has(pattern) || granted.has(ALL_WEB_ORIGINS);
  const revoke = (origin) => {
    if (granted.delete(origin)) handleRemoved({ origins: [origin] });
  };

  const document = {
    querySelector(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          checked: false,
          disabled: id === "#enabled" || id === "#dollar-currency",
          hidden: id === "#site-currency",
          value: "",
          textContent: "",
          children: [],
          append() {},
          replaceChildren(...children) { this.children = children; },
          addEventListener: (name, listener) => listeners.set(`${id}:${name}`, listener),
        });
      }
      return elements.get(id);
    },
    createElement: () => ({
      children: [],
      append(...children) { this.children.push(...children); },
    }),
  };

  const chrome = {
    runtime: {
      getManifest: () => manifest,
      onMessage: { addListener: (listener) => { handleMessage = listener; } },
      onInstalled: { addListener: (listener) => { handleInstalled = listener; } },
      onStartup: { addListener: (listener) => { handleStartup = listener; } },
      sendMessage: (message) => receive(message),
    },
    storage: {
      local: {
        get: async (defaults) => ({
          ...defaults, ...currencyStore, enabledHosts, ...rateCache,
        }),
        set: async (values) => {
          if ("enabledHosts" in values) {
            enabledHosts = values.enabledHosts;
            writes.push(enabledHosts);
          } else if ("rates" in values) {
            Object.assign(rateCache, values);
            rateWrites.push(values);
          } else {
            if (currencySaveFails) throw new Error("Storage unavailable");
            Object.assign(currencyStore, values);
          }
        },
        remove: async (key) => {
          if (currencySaveFails) throw new Error("Storage unavailable");
          delete currencyStore[key];
        },
      },
    },
    tabs: {
      onUpdated: { addListener() {} },
      query: async ({ active, url }) => tabs.filter((tab) => (!active || tab.id === activeTabId) && (!url || matches(tab.url, url))),
      get: async (id) => tabs.find((tab) => tab.id === id),
      sendMessage: async (tabId, message, options) => {
        assert.equal(options.frameId, 0);
        if (!connected.has(tabId)) throw new Error("No content script");
        if (message.type === "cny-ready") return true;
        if (message.type === "cny-auto-dollar") {
          assert.equal(message.host, new URL(tabs.find(({ id }) => id === tabId).url).hostname);
          return { currency: automaticCurrency, hasBareDollar, priceCurrencies };
        }
        const on = enabledHosts[message.host] === true;
        events.push({ operation: "sync", tabId, on });
        if (sync) return sync({ on, tabId, receive });
        await receive({ type: "cny-state", on, count: 0 }, { tab: { id: tabId } });
        return { on };
      },
    },
    permissions: {
      onRemoved: { addListener: (listener) => { handleRemoved = listener; } },
      getAll: async () => ({ origins: [...granted, ...RATE_ORIGINS] }),
      contains: async ({ origins }) => origins.every(hasAccess),
      request: async ({ origins }) => {
        assert.equal(gesture, true, "permission request must run while receiving the switch gesture");
        requests.push(origins);
        if (origins.every(hasAccess)) return true;
        prompts.push(origins);
        const allowed = await requestGranted;
        if (allowed) for (const origin of origins) granted.add(origin);
        return allowed;
      },
      remove: async ({ origins }) => {
        for (const origin of origins) {
          events.push({ operation: "remove", origin });
          revoke(origin);
        }
        return true;
      },
    },
    scripting: {
      getRegisteredContentScripts: async ({ ids } = {}) => [...registrations.values()].filter(({ id }) => !ids || ids.includes(id)),
      registerContentScripts: async (scripts) => {
        for (const entry of scripts) {
          assert.equal(entry.matches.every(hasAccess), true);
          assert.equal(registrations.has(entry.id), false);
          registrations.set(entry.id, entry);
          events.push({ operation: "register", id: entry.id });
        }
      },
      unregisterContentScripts: async ({ ids }) => {
        for (const id of ids) {
          registrations.delete(id);
          events.push({ operation: "unregister", id });
        }
      },
      executeScript: async ({ target }) => {
        injections += 1;
        const { url } = tabs.find(({ id }) => id === target.tabId);
        assert.equal(hasAccess(`*://${new URL(url).hostname}/*`), true);
        if (injectFails) throw new Error("Site access denied");
        connected.add(target.tabId);
      },
    },
    action: {
      setIcon: async ({ path }) => iconPaths.push(path[16]),
      setTitle: async ({ title }) => titles.push(title),
      setBadgeText: async ({ text }) => badges.push(text),
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {},
    },
  };

  const previous = { chrome: globalThis.chrome, document: globalThis.document };
  t.after(() => Object.assign(globalThis, previous));
  Object.assign(globalThis, { chrome, document });
  fixtureId += 1;
  await import(`./background.js?fixture=${fixtureId}`);
  await import(`./popup.js?fixture=${fixtureId}`);
  await settle();

  const currency = elements.get("#dollar-currency");
  return {
    get input() { return elements.get("#enabled"); },
    iconPaths, badges, titles, writes, rateWrites, requests, prompts, granted, registrations, events, currency, currencyStore,
    currencyStatus: () => elements.get("#currency-status").textContent,
    currencyHidden: () => elements.get("#site-currency").hidden,
    autoDollarLabel: () => elements.get("#auto-dollar-option").textContent,
    rateRows: () => elements.get("#rate-grid").children.map((row) => row.children.map(({ textContent }) => textContent)),
    rateStatus: () => elements.get("#rate-when").textContent,
    rateCurrencyHintHidden: () => elements.get("#rate-currency-hint").hidden,
    refreshRates: () => listeners.get("#refresh:click")(),
    requestRates: (tabId) => receive({ type: "rates" }, { tab: { id: tabId } }),
    chooseCurrency(value) {
      currency.value = value;
      return listeners.get("#dollar-currency:change")();
    },
    injectionCount: () => injections,
    message: () => elements.get("#explain").textContent,
    updateCount: (count) => receive({ type: "cny-state", on: true, count }, { tab: { id: TAB_ID } }),
    startup: () => handleStartup(),
    update: () => handleInstalled({ reason: "update" }),
    revoke: (origin = ORIGIN) => revoke(origin),
    scriptsFor: (url) => [...registrations.values()].filter(({ matches: patterns }) => (
      patterns.some((pattern) => hasAccess(pattern) && matches(url, pattern))
    )),
    async openSite(host) {
      activeTabId = tabs.length + 1;
      tabs.push({ id: activeTabId, url: `https://${host}/` });
      elements.clear();
      listeners.clear();
      await import(`./popup.js?fixture=${++fixtureId}`);
      await settle();
    },
    toggle(on) {
      elements.get("#enabled").checked = on;
      gesture = true;
      try {
        return listeners.get("#enabled:change")();
      } finally {
        gesture = false;
      }
    },
  };
}

test("the auto option shows the page currency without changing a manual selection", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, automaticCurrency: "twd", dollarPreferences: { [DOLLAR_KEY]: "hkd" } });
  assert.equal(app.currencyHidden(), false);
  assert.equal(app.autoDollarLabel(), "自动判断（新台币）");
  assert.equal(app.currency.value, "hkd");
  assert.deepEqual(app.rateRows(), [["1 港元", "≈ ¥0.80"]]);
  assert.deepEqual(app.requests, []);
});

test("the auto option shows conflicting declarations as ambiguous", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, automaticCurrency: null });
  assert.equal(app.currencyHidden(), false);
  assert.equal(app.autoDollarLabel(), "自动判断（币种不明确）");
  assert.equal(app.currency.value, "");
  assert.deepEqual(app.rateRows(), []);
  assert.equal(app.rateCurrencyHintHidden(), false);
  await app.chooseCurrency("twd");
  assert.deepEqual(app.rateRows(), [["1 新台币", "≈ ¥0.25"]]);
  assert.equal(app.rateCurrencyHintHidden(), true);
});

test("the currency setting stays hidden without a page script confirming bare dollars", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, initiallyEnabled: true });
  assert.equal(app.currencyHidden(), true);
  assert.deepEqual(app.requests, []);
  assert.equal(app.injectionCount(), 0);
});

test("explicit-only pages show the recognized rates and keep the saved override hidden", async (t) => {
  const app = await fixture(t, {
    initiallyEnabled: true, hasBareDollar: false, priceCurrencies: ["eur", "vnd"], dollarPreferences: { [DOLLAR_KEY]: "hkd" },
  });
  assert.equal(app.currencyHidden(), true);
  assert.equal(app.currency.value, "hkd");
  assert.deepEqual(app.currencyStore, { [DOLLAR_KEY]: "hkd" });
  assert.deepEqual(app.rateRows(), [["1 欧元", "≈ ¥10.00"], ["1,000 越南盾", "≈ ¥0.25"]]);
});

test("enabling a site with bare dollars shows the currency and turning it off hides the setting", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, automaticCurrency: "hkd" });
  assert.equal(app.currencyHidden(), true);
  await app.toggle(true);
  await settle();
  assert.equal(app.currencyHidden(), false);
  assert.equal(app.autoDollarLabel(), "自动判断（港元）");
  assert.deepEqual(app.rateRows(), [["1 港元", "≈ ¥0.80"]]);

  await app.toggle(false);
  await settle();
  assert.equal(app.currencyHidden(), true);
  assert.deepEqual(app.rateRows(), [["1 美元", "≈ ¥8.00"], ["100 日元", "≈ ¥5.00"]]);
});

test("the popup saves and clears a bare dollar override for only the current host", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, automaticCurrency: "twd", dollarPreferences: { [OTHER_DOLLAR_KEY]: "hkd" } });
  assert.equal(app.currency.value, "");
  assert.equal(app.currency.disabled, false);
  assert.equal(app.input.checked, true);
  assert.deepEqual(app.rateRows(), [["1 新台币", "≈ ¥0.25"]]);

  await app.chooseCurrency("hkd");
  assert.equal(app.currency.value, "hkd");
  assert.deepEqual(app.currencyStore, { [DOLLAR_KEY]: "hkd", [OTHER_DOLLAR_KEY]: "hkd" });
  assert.deepEqual(app.rateRows(), [["1 港元", "≈ ¥0.80"]]);

  await app.chooseCurrency("");
  assert.equal(app.currency.value, "");
  assert.deepEqual(app.rateRows(), [["1 新台币", "≈ ¥0.25"]]);
  assert.deepEqual(app.currencyStore, { [OTHER_DOLLAR_KEY]: "hkd" });
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.writes, []);
  assert.equal(app.granted.has(ORIGIN), true);
});

test("the popup restores the saved selection when a currency write fails", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, dollarPreferences: { [DOLLAR_KEY]: "hkd" }, currencySaveFails: true });
  assert.equal(app.currency.value, "hkd");
  await app.chooseCurrency("twd");

  assert.equal(app.currency.value, "hkd");
  assert.match(app.currencyStatus(), /未能保存/);
  assert.deepEqual(app.currencyStore, { [DOLLAR_KEY]: "hkd" });
  assert.deepEqual(app.rateRows(), [["1 港元", "≈ ¥0.80"]]);
});

test("refreshing rates uses the currency selected while the request was pending", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, automaticCurrency: "twd" });
  let resolve;
  const response = new Promise((done) => { resolve = done; });
  t.mock.method(globalThis, "fetch", () => response);
  const refresh = app.refreshRates();
  await app.chooseCurrency("hkd");
  resolve({ ok: true, json: async () => ({ cny: { ...RATES, hkd: 2 } }) });
  await refresh;

  assert.deepEqual(app.rateRows(), [["1 港元", "≈ ¥0.50"]]);
});

test("a manual refresh and concurrent tabs share a single fetch and cache write", async (t) => {
  const rateDate = "2026-11-30";
  const previousFetch = Date.now() - 60_000;
  const rateCache = { rates: RATES, fetchedAt: previousFetch };
  const app = await fixture(t, { rateCache });
  let resolve;
  const response = new Promise((done) => { resolve = done; });
  const fetch = t.mock.method(globalThis, "fetch", () => response);
  assert.match(app.rateStatus(), /^汇率日期 未知\n获取时间 /);

  const firstTab = app.requestRates(TAB_ID);
  const refresh = app.refreshRates();
  await settle();
  const secondTab = app.requestRates(2);
  assert.equal(fetch.mock.callCount(), 1);

  const rates = { ...RATES, usd: 0.25 };
  resolve({ ok: true, json: async () => ({ date: rateDate, cny: rates }) });
  const [first, second] = await Promise.all([firstTab, secondTab, refresh]);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [CLOUDFLARE_URL]);
  assert.equal(first.rateDate, rateDate);
  assert.deepEqual(second, first);
  assert.deepEqual(rateCache, { rates, rateDate, fetchedAt: first.fetchedAt });
  assert.deepEqual(app.rateWrites, [rateCache]);
  assert.ok(first.fetchedAt > previousFetch);
  assert.match(app.rateStatus(), /^汇率日期 2026-11-30\n获取时间 /);
});

test("the popup's automatic load and a tab share the first fetch with an empty cache", async (t) => {
  const rateCache = {};
  let resolve;
  const response = new Promise((done) => { resolve = done; });
  const fetch = t.mock.method(globalThis, "fetch", () => response);
  const app = await fixture(t, { rateCache });
  assert.equal(app.rateStatus(), "正在更新汇率…");
  const tab = app.requestRates(TAB_ID);

  const rateDate = "2026-11-30";
  resolve({ ok: true, json: async () => ({ date: rateDate, cny: RATES }) });
  assert.equal((await tab).rateDate, rateDate);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(app.rateWrites, [rateCache]);
  assert.match(app.rateStatus(), /^汇率日期 2026-11-30\n获取时间 /);
});

test("concurrent updates share the jsDelivr fallback after Cloudflare times out", async (t) => {
  const rateCache = { rates: RATES, rateDate: "2026-11-29", fetchedAt: Date.now() - 60_000 };
  const app = await fixture(t, { rateCache });
  let resolve;
  const fallback = new Promise((done) => { resolve = done; });
  const fetch = t.mock.method(globalThis, "fetch", async (url) => {
    if (url === CLOUDFLARE_URL) throw new DOMException("The operation timed out", "TimeoutError");
    return fallback;
  });

  const refresh = app.refreshRates();
  await settle();
  const tab = app.requestRates(TAB_ID);
  const rateDate = "2026-11-30";
  const rates = { ...RATES, usd: 0.25 };
  resolve({ ok: true, json: async () => ({ date: rateDate, cny: rates }) });
  const [, loaded] = await Promise.all([refresh, tab]);

  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [CLOUDFLARE_URL, JSDELIVR_URL]);
  assert.deepEqual(loaded, { ...rateCache, stale: false });
  assert.deepEqual(rateCache, { rates, rateDate, fetchedAt: loaded.fetchedAt });
  assert.deepEqual(app.rateWrites, [rateCache]);
  assert.match(app.rateStatus(), /^汇率日期 2026-11-30\n获取时间 /);
});

test("an invalid Cloudflare rate table falls back to jsDelivr on a cold load", async (t) => {
  const rateDate = "2026-11-30";
  const fetch = t.mock.method(globalThis, "fetch", async (url) => ({
    ok: true,
    json: async () => ({ date: rateDate, cny: url === CLOUDFLARE_URL ? { usd: 0 } : RATES }),
  }));

  const app = await fixture(t, { rateCache: {} });

  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [CLOUDFLARE_URL, JSDELIVR_URL]);
  assert.equal(app.rateWrites.length, 1);
  assert.deepEqual(app.rateWrites[0].rates, RATES);
  assert.match(app.rateStatus(), /^汇率日期 2026-11-30\n获取时间 /);
});

test("failure on both mirrors preserves the cache and allows a new refresh", async (t) => {
  const rateDate = "2026-11-30";
  const fetchedAt = Date.now() - 60_000;
  const rateCache = { rates: RATES, rateDate, fetchedAt };
  const app = await fixture(t, { rateCache });
  const initialStatus = app.rateStatus();
  const fetch = t.mock.method(globalThis, "fetch", async () => ({ ok: false, status: 503 }));

  await app.refreshRates();
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [CLOUDFLARE_URL, JSDELIVR_URL]);
  assert.equal(app.rateStatus(), `沿用上次汇率\n${initialStatus}`);
  assert.deepEqual(rateCache, { rates: RATES, rateDate, fetchedAt });
  assert.deepEqual(app.rateWrites, []);

  fetch.mock.mockImplementation(async () => ({
    ok: true, json: async () => ({ date: rateDate, cny: RATES }),
  }));
  await app.refreshRates();
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [CLOUDFLARE_URL, JSDELIVR_URL, CLOUDFLARE_URL]);
  assert.equal(rateCache.rateDate, rateDate);
  assert.ok(rateCache.fetchedAt > fetchedAt);
  assert.match(app.rateStatus(), /^汇率日期 2026-11-30\n获取时间 /);
});

test("failure on both mirrors with no cached rates reports an update error", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new TypeError("Network error"); });
  const app = await fixture(t, { rateCache: {} });

  assert.deepEqual(fetch.mock.calls.map(({ arguments: [url] }) => url), [CLOUDFLARE_URL, JSDELIVR_URL]);
  assert.deepEqual(app.rateWrites, []);
  assert.equal(app.rateStatus(), "汇率更新失败，请重试。");
});

test("failed injection leaves the site disabled and shows a recoverable popup error", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, injectFails: true });
  await app.toggle(true);

  assert.equal(app.injectionCount(), 1);
  assert.equal(app.input.checked, false);
  assert.equal(app.input.disabled, false);
  assert.match(app.message(), /无法开启/);
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.iconPaths, ["icons/off16.png"]);
  assert.equal(app.granted.has(ALL_WEB_ORIGINS), true);
  assert.deepEqual(app.scriptsFor(`https://${HOST}/`), []);
});

test("switch waits for confirmation and then stays in sync with the toolbar", async (t) => {
  let confirm;
  const acknowledgment = new Promise((resolve) => { confirm = resolve; });
  const app = await fixture(t, {
    initiallyConnected: false,
    async sync({ on, tabId, receive }) {
      if (on) await acknowledgment;
      await receive({ type: "cny-state", on, count: 0 }, { tab: { id: tabId } });
      return { on };
    },
  });

  const enabling = app.toggle(true);
  await settle();
  assert.equal(app.injectionCount(), 1);
  assert.equal(app.input.disabled, true);
  assert.equal(app.input.checked, false);
  assert.deepEqual(app.iconPaths, []);

  confirm();
  await enabling;
  assert.equal(app.input.checked, true);
  assert.equal(app.input.disabled, false);
  assert.match(app.message(), /换算已开启/);
  assert.deepEqual(app.iconPaths, ["icons/icon16.png"]);

  await app.toggle(false);
  assert.equal(app.input.checked, false);
  assert.deepEqual(app.iconPaths, ["icons/icon16.png", "icons/off16.png"]);
  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true, [HOST]: true }, { [OTHER_HOST]: true }]);
});

test("losing the content script before acknowledgment rolls back the preference", async (t) => {
  const app = await fixture(t, { sync: async () => { throw new Error("Tab navigated"); } });
  await app.toggle(true);
  assert.equal(app.input.checked, false);
  assert.match(app.message(), /无法开启/);
  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true, [HOST]: true }, { [OTHER_HOST]: true }]);
  assert.deepEqual(app.iconPaths, ["icons/off16.png"]);
  assert.equal(app.granted.has(ALL_WEB_ORIGINS), true);
  assert.equal(app.registrations.has(`cny-site-${HOST}`), false);
});

test("a saved site can be turned off after its content script is gone", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, initiallyEnabled: true });
  assert.equal(app.input.checked, true);
  await app.toggle(false);

  assert.equal(app.input.checked, false);
  assert.equal(app.injectionCount(), 0);
  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true }]);
  assert.deepEqual(app.iconPaths, ["icons/off16.png"]);
});

test("toolbar clears the badge when the last price is removed and keeps the site enabled", async (t) => {
  const app = await fixture(t);
  await app.updateCount(2);
  await app.updateCount(1);
  await app.updateCount(0);

  assert.deepEqual(app.badges, ["2", "1", ""]);
  assert.equal(app.titles.at(-1), "这个网站正在显示人民币");
  assert.equal(app.iconPaths.at(-1), "icons/icon16.png");
});

test("the manifest only permits website access through optional host grants", () => {
  assert.equal(manifest.content_scripts, undefined);
  assert.deepEqual(manifest.host_permissions, RATE_ORIGINS);
  assert.deepEqual(manifest.optional_host_permissions, ["*://*/*"]);
});

test("the first consent enables only the requested host and covers future site toggles", async (t) => {
  const app = await fixture(t, { initiallyConnected: false });
  const newHost = "new.test";
  assert.deepEqual(app.scriptsFor(`https://${HOST}/`), []);
  assert.deepEqual(app.requests, []);
  assert.match(app.message(), /请求访问所有网站/);
  await app.toggle(true);

  assert.equal(app.input.checked, true);
  assert.equal(app.injectionCount(), 1);
  assert.deepEqual(app.prompts, [[ALL_WEB_ORIGINS]]);
  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true, [HOST]: true }]);
  assert.equal(app.events.filter(({ operation }) => operation === "register").length, 1);
  assert.deepEqual(app.scriptsFor(`https://${HOST}/refreshed`), [script(HOST, ORIGIN)]);
  assert.deepEqual(app.scriptsFor(`http://${HOST}/later`), [script(HOST, ORIGIN)]);
  assert.deepEqual(app.scriptsFor(`https://sub.${HOST}/`), []);
  assert.deepEqual(app.scriptsFor(`https://${newHost}/`), []);

  await app.openSite(newHost);
  assert.equal(app.input.checked, false);
  await app.toggle(true);
  assert.equal(app.input.checked, true);
  assert.equal(app.injectionCount(), 2);
  assert.deepEqual(app.prompts, [[ALL_WEB_ORIGINS]]);
  assert.deepEqual(app.scriptsFor(`https://${newHost}/next`), [script(newHost, `*://${newHost}/*`)]);

  await app.toggle(false);
  assert.equal(app.input.checked, false);
  assert.equal(app.granted.has(ALL_WEB_ORIGINS), true);
  assert.deepEqual(app.scriptsFor(`https://${newHost}/next`), []);
  assert.deepEqual(app.scriptsFor(`https://${HOST}/next`), [script(HOST, ORIGIN)]);

  await app.toggle(true);
  assert.equal(app.input.checked, true);
  assert.deepEqual(app.prompts, [[ALL_WEB_ORIGINS]]);
});

test("two sites opened while consent is pending share the prompt and enable their own tabs", async (t) => {
  const permission = Promise.withResolvers();
  const app = await fixture(t, { initiallyConnected: false, requestGranted: permission.promise });
  const firstSwitch = app.toggle(true);
  await app.openSite("new.test");
  const secondSwitch = app.toggle(true);

  assert.deepEqual(app.prompts, [[ALL_WEB_ORIGINS]]);
  assert.deepEqual(app.writes, []);
  permission.resolve(true);
  await Promise.all([firstSwitch, secondSwitch]);

  assert.deepEqual(app.requests, [[ALL_WEB_ORIGINS]]);
  assert.equal(app.injectionCount(), 2);
  assert.deepEqual(app.writes.at(-1), { [OTHER_HOST]: true, [HOST]: true, "new.test": true });
});

test("refusing the request keeps the site disabled without saving or injecting", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, requestGranted: false });
  await app.toggle(true);

  assert.deepEqual(app.prompts, [[ALL_WEB_ORIGINS]]);
  assert.equal(app.input.checked, false);
  assert.equal(app.input.disabled, false);
  assert.match(app.message(), /允许访问所有网站/);
  assert.equal(app.granted.has(ALL_WEB_ORIGINS), false);
  assert.equal(app.injectionCount(), 0);
  assert.deepEqual(app.events, []);
  assert.deepEqual(app.writes, []);
});

test("turning off cleans the open tabs and removes the legacy grant while keeping the shared grant", async (t) => {
  const app = await fixture(t, {
    initiallyEnabled: true, websiteAccess: true,
    extraTabs: [{ id: 2, url: `http://${HOST}/other` }, { id: 3, url: `https://${OTHER_HOST}/` }],
  });
  await app.toggle(false);
  await settle();

  assert.equal(app.input.checked, false);
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true }]);
  assert.deepEqual(app.events, [
    { operation: "sync", tabId: 1, on: false },
    { operation: "sync", tabId: 2, on: false },
    { operation: "unregister", id: `cny-site-${HOST}` },
    { operation: "remove", origin: ORIGIN },
  ]);
  assert.deepEqual(app.scriptsFor(`https://${HOST}/next`), []);
  assert.equal(app.granted.has(ORIGIN), false);
  assert.equal(app.granted.has(ALL_WEB_ORIGINS), true);
  assert.deepEqual(app.scriptsFor(`https://${OTHER_HOST}/next`), [script(OTHER_HOST, OTHER_ORIGIN)]);
});

test("startup keeps the all-site grant without enabling any extra hosts", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, websiteAccess: true });
  await app.startup();

  assert.equal(app.granted.has(ALL_WEB_ORIGINS), true);
  assert.equal(app.injectionCount(), 0);
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.scriptsFor(`https://${HOST}/next`), []);
});

test("browser-side revocation removes saved settings and the registered script", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, initiallyGranted: false, websiteAccess: true });
  app.revoke(ALL_WEB_ORIGINS);
  await settle();

  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true }]);
  assert.equal(app.registrations.has(`cny-site-${HOST}`), false);
  assert.deepEqual(app.iconPaths, ["icons/off16.png"]);
});

test("upgrading requires a new permission for an old saved site", async (t) => {
  const app = await fixture(t, { initiallyEnabled: true, initiallyGranted: false });
  assert.equal(app.input.checked, false);
  await app.update();

  assert.deepEqual(app.writes, [{ [OTHER_HOST]: true }]);
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.scriptsFor(`https://${HOST}/next`), []);
});

test("startup revokes an unused grant left behind by an interrupted enable", async (t) => {
  const app = await fixture(t, { initiallyConnected: false, initiallyGranted: true });
  await app.startup();

  assert.equal(app.granted.has(ORIGIN), false);
  assert.deepEqual(app.writes, []);
  assert.deepEqual(app.events, [{ operation: "remove", origin: ORIGIN }]);
});
