import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const convert = readFileSync(new URL("./convert.js", import.meta.url), "utf8");
const watch = readFileSync(new URL("./watch.js", import.meta.url), "utf8");
const HOST = "shop.test";
const TABLE = { usd: 0.125, jpy: 20 };
const settle = () => new Promise((resolve) => setImmediate(resolve));

class FixtureNode {
  constructor(name, value = "") {
    this.name = name;
    this.nodeType = name === "#text" ? 3 : 1;
    this.nodeValue = value;
    this.parentNode = null;
    this.childNodes = [];
    this.dataset = {};
    this.attributes = {};
    this.style = {};
    this.className = "";
    this.ariaHidden = null;
  }

  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() { return this.name === "html" || Boolean(this.parentNode?.isConnected); }
  get length() { return this.nodeValue.length; }
  get nextSibling() {
    const siblings = this.parentNode?.childNodes;
    return siblings?.[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((child) => child.textContent).join(""); }
  get innerText() {
    if (this.nodeType === 3) return this.nodeValue;
    if (this.matches("script, style, meta, link") || !this.checkVisibility()) return "";
    return this.childNodes.map((child) => child.innerText).join("");
  }
  set textContent(value) {
    for (const child of [...this.childNodes]) child.remove();
    this.append(value);
  }

  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }

  append(...nodes) {
    this.insert(this.childNodes.length, nodes);
  }

  after(node) {
    const parent = this.parentNode;
    parent?.insert(parent.childNodes.indexOf(this) + 1, [node]);
  }

  splitText(offset) {
    const tail = new FixtureNode("#text", this.nodeValue.slice(offset));
    this.nodeValue = this.nodeValue.slice(0, offset);
    this.after(tail);
    return tail;
  }

  insert(index, nodes) {
    const children = nodes.map((node) => typeof node === "string" ? new FixtureNode("#text", node) : node);
    for (const child of children) {
      child.remove();
      child.parentNode = this;
    }
    this.childNodes.splice(index, 0, ...children);
  }

  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.childNodes;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }

  matches(selectors) {
    return selectors.split(", ").some((selector) => {
      const attribute = /^([a-z]+)?\[([\w-]+)(?:(~?)="([^"]+)")?\]$/.exec(selector);
      if (attribute) {
        const [, tag, name, operator, expected] = attribute;
        const value = name === "aria-hidden" ? this.ariaHidden : this.attributes[name];
        if (!tag && name === "data-cny") return "cny" in this.dataset;
        return (!tag || this.name === tag) && (expected === undefined ? value != null :
          operator === "~" ? value?.split(/\s+/).includes(expected) : value === expected);
      }
      return selector === this.name || (selector === ".sr-only" && this.className.split(/\s+/).includes("sr-only"));
    });
  }

  closest(selectors) {
    return this.matches(selectors) ? this : this.parentElement?.closest(selectors) ?? null;
  }

  contains(node) {
    return this === node || this.childNodes.some((child) => child.contains(node));
  }

  checkVisibility() {
    return this.style.display !== "none" && this.style.visibility !== "hidden" && (this.parentElement?.checkVisibility() ?? true);
  }

  querySelectorAll(selectors) {
    return [...this.descendants()].filter((node) => node.nodeType === 1 && node.matches(selectors));
  }

  querySelector(selectors) {
    return this.querySelectorAll(selectors)[0] ?? null;
  }

  *descendants() {
    for (const child of this.childNodes) {
      yield child;
      yield* child.descendants();
    }
  }
}

function fixture(cachedRates = TABLE, initiallyEnabled = false, host = HOST, initialDollar = null, initialRateDate = null) {
  const createElement = (name) => new FixtureNode(name);
  const root = createElement("html");
  const head = createElement("head");
  const body = createElement("body");
  const foreignStyle = createElement("style");
  const foreignMark = createElement("span");
  const foreignDone = createElement("span");
  const link = createElement("a");
  const price = createElement("p");
  root.lang = "en";
  root.dataset = { cnyOn: "website-owned", cnyCount: "website-owned" };
  foreignStyle.id = "cny-style";
  foreignMark.dataset.cny = "";
  foreignDone.dataset.cnyDone = "";
  foreignMark.append("Website note");
  link.append("Website link");
  foreignDone.append(link);
  price.append("Price: $10");
  head.append(foreignStyle);
  body.append(foreignMark, foreignDone, price);
  root.append(head, body);

  let enabledHosts = initiallyEnabled ? { [host]: true } : {};
  let savedDollar = initialDollar;
  let rateDate = initialRateDate;
  const dollarKey = `siteDollarCurrency:${host}`;
  const changes = [];
  const messages = [];
  const requests = [];
  let observers = 0;
  let deliver;
  let onMessage;
  let now = 0;
  let timerId = 0;
  const timers = new Map();
  const context = createContext({
    document: {
      documentElement: root, body, createElement, querySelectorAll: (selector) => root.querySelectorAll(selector),
      getElementById: (id) => [...root.descendants()].find((element) => element.id === id) ?? null,
    },
    location: { hostname: host, href: `https://${host}/` }, URL, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    getComputedStyle: (element) => element.style,
    setTimeout(callback, delay) {
      timers.set(++timerId, { callback, at: now + delay });
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    MutationObserver: class {
      constructor(callback) { observers += 1; deliver = callback; }
      observe() {}
      disconnect() { deliver = undefined; }
      takeRecords() { return []; }
    },
    chrome: {
      storage: {
        local: { get: async (defaults) => "enabledHosts" in defaults
          ? { enabledHosts }
          : { rates: cachedRates, rateDate, fetchedAt: cachedRates ? Date.now() : 0, [dollarKey]: savedDollar } },
        onChanged: { addListener: (listener) => changes.push(listener) },
      },
      runtime: {
        onMessage: { addListener: (listener) => { onMessage = listener; } },
        sendMessage: async (message) => {
          if (message.type === "rates") return new Promise((resolve) => requests.push(resolve));
          messages.push(message);
        },
      },
    },
  });

  runInContext(convert, context);
  runInContext(watch, context);
  return {
    root, body, head, foreignStyle, foreignMark, foreignDone, link, price, messages, requests,
    observerCount: () => observers,
    dollarContext() {
      let response;
      onMessage({ type: "cny-auto-dollar", host }, {}, (result) => { response = result; });
      return response;
    },
    reinject: () => runInContext(watch, context),
    element(name, ...children) {
      const node = createElement(name);
      node.append(...children);
      return node;
    },
    append(target, node) {
      target.append(node);
      deliver?.([{ type: "childList", target, addedNodes: [node], removedNodes: [] }]);
    },
    remove(node) {
      const target = node.parentNode;
      node.remove();
      deliver?.([{ type: "childList", target, addedNodes: [], removedNodes: [node] }]);
    },
    changeText(target, value) {
      target.nodeValue = value;
      deliver?.([{ type: "characterData", target }]);
    },
    mutate(records) {
      deliver?.(records);
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    setEnabled(on) {
      const oldValue = enabledHosts;
      enabledHosts = on ? { [host]: true } : {};
      for (const listener of changes) listener({ enabledHosts: { oldValue, newValue: enabledHosts } }, "local");
    },
    setDollar(currency, targetHost = host) {
      const key = `siteDollarCurrency:${targetHost}`;
      if (key === dollarKey) savedDollar = currency;
      for (const listener of changes) listener({ [key]: { newValue: currency } }, "local");
    },
    setRateDate(date) {
      const oldValue = rateDate;
      rateDate = date;
      for (const listener of changes) listener({ rateDate: { oldValue, newValue: date } }, "local");
    },
  };
}

test("initially disabled and later disabled preserve the webpage's own nodes and attributes", async () => {
  const page = fixture();
  const checkSite = () => {
    assert.deepEqual(page.head.childNodes, [page.foreignStyle]);
    assert.deepEqual(page.body.childNodes, [page.foreignMark, page.foreignDone, page.price]);
    assert.deepEqual(page.foreignDone.childNodes, [page.link]);
    assert.deepEqual(page.foreignDone.dataset, { cnyDone: "" });
    assert.deepEqual(page.root.dataset, { cnyOn: "website-owned", cnyCount: "website-owned" });
  };

  await settle();
  checkSite();
  assert.equal(page.messages.some((message) => message.on), false);
  page.setEnabled(true);
  await settle();
  checkSite();
  assert.equal(page.price.textContent, "Price: $10≈ ¥80.00");
  assert.equal(page.messages.at(-1).count, 1);

  page.setEnabled(false);
  await settle();
  checkSite();
  assert.equal(page.price.textContent, "Price: $10");
  assert.equal(page.messages.at(-1).on, false);
  assert.equal(page.messages.at(-1).count, 0);
});

test("a content script on a new visit automatically applies the saved site preference", async () => {
  const page = fixture(TABLE, true);
  await settle();

  assert.equal(page.price.textContent, "Price: $10≈ ¥80.00");
  assert.match(page.price.querySelector("[data-cny]").title, /汇率日期 未知$/);
  assert.equal(page.messages.at(-1).on, true);
  assert.equal(page.messages.at(-1).count, 1);
});

test("a date-only cache update refreshes annotation details alongside the original price", async () => {
  const page = fixture(TABLE, true, HOST, null, "2026-11-30");
  await settle();
  assert.equal(page.price.querySelector("[data-cny]").title, "识别币种 USD\n参考汇率 1 USD ≈ ¥8\n汇率日期 2026-11-30");

  page.setRateDate("2026-12-01");
  await settle();
  const mark = page.price.querySelector("[data-cny]");
  assert.match(mark.title, /汇率日期 2026-12-01$/);
  assert.equal(mark.attributes["aria-description"], "识别币种 USD。参考汇率 1 USD ≈ ¥8。汇率日期 2026-12-01");
  assert.equal(page.price.textContent, "Price: $10≈ ¥80.00");
});

test("sub-cent annotations distinguish small amounts from zero and a full cent", async () => {
  const page = fixture({ ...TABLE, jpy: 1000 }, true);
  const cases = [
    ["$0.000001/1K tokens", "< ¥0.01"],
    ["USD 0.0001/1K tokens", "< ¥0.01"],
    ["USD 0.0012/1K tokens", "< ¥0.01"],
    ["-USD 0.0001/1K tokens", "> −¥0.01"],
    ["JP¥10", "≈ ¥0.01"],
    ["USD 0", "≈ ¥0.00"],
  ];
  const prices = cases.map(([text]) => page.element("p", text));
  page.body.append(...prices);
  await settle();

  assert.deepEqual(
    prices.map((price) => price.querySelector("[data-cny]")?.textContent),
    cases.map(([, label]) => label),
  );
  assert.equal(prices[0].textContent, "$0.000001< ¥0.01/1K tokens");
});

test("the page labels supported local currency formats using their own rates", async () => {
  const page = fixture({ ...TABLE, try: 5, inr: 10, hkd: 1.25, twd: 4 }, true);
  await settle();

  const cases = [
    ["200 TL", "40.00"],
    ["₹१२,३४५", "1,234.50"],
    ["HK$500", "400.00"],
    ["新臺幣1,200", "300.00"],
  ];
  const prices = cases.map(([text]) => page.element("p", text));
  page.append(page.body, page.element("div", ...prices));
  page.advance(200);

  assert.deepEqual(prices.map((price) => price.textContent), cases.map(([text, cny]) => `${text}≈ ¥${cny}`));
  assert.equal(page.messages.at(-1).count, 5);
});

test("local prices for BOB, IDR, IQD and EGP are annotated and reported to the popup", async () => {
  const rates = { ...TABLE, bob: 1, idr: 2500, iqd: 200, egp: 8 };
  const cases = [
    ["retail.bo", "en", "Bs. ", "1.250", "bob", "1,250.00"],
    ["retail.co.id", "en", "Rp. ", "150.000", "idr", "60.00"],
    ["retail.iq", "ar-IQ", "٢٥٬٠٠٠ ", "د.ع.", "iqd", "125.00"],
    ["retail.eg", "ar-EG", "٢٤٠ ", "ج.م.", "egp", "30.00"],
  ];
  for (const [host, lang, first, second, currency, cny] of cases) {
    const page = fixture(rates, true, host);
    page.root.lang = lang;
    page.price.textContent = "";
    page.price.append(page.element("span", first), page.element("span", second));
    await settle();

    assert.equal(page.price.textContent, `${first}${second}≈ ¥${cny}`);
    assert.equal(page.messages.at(-1).count, 1);
    const context = page.dollarContext();
    assert.equal(context.hasBareDollar, false);
    assert.deepEqual(Array.from(context.priceCurrencies), [currency]);
  }
});

test("the page scans Arabic and Bangla digit prices and keeps labeled dollar symbols explicit", async () => {
  const page = fixture({ ...TABLE, sar: 0.5, bdt: 20, brl: 0.8 }, true);
  page.root.lang = "ar-SA";
  page.price.textContent = "IVA R$80,00";
  const arabic = page.element("p", "١٢٥٫٠٠ ر.س.");
  const bangla = page.element("p", "১২,৩৪৫.৬০৳");
  page.body.append(arabic, bangla);
  await settle();

  assert.equal(page.price.textContent, "IVA R$80,00≈ ¥100.00");
  assert.equal(arabic.textContent, "١٢٥٫٠٠ ر.س.≈ ¥250.00");
  assert.equal(bangla.textContent, "১২,৩৪৫.৬০৳≈ ¥617.28");
  assert.equal(page.dollarContext().hasBareDollar, false);
});

test("bare dollars use the local rate on Taiwan and Hong Kong sites", async () => {
  for (const [host, expected] of [["retail.com.tw", "300.00"], ["retail.com.hk", "960.00"]]) {
    const page = fixture({ ...TABLE, twd: 4, hkd: 1.25 }, true, host);
    page.price.textContent = "$1,200";
    const usd = page.element("p", page.element("span", "$1,200"), page.element("span", " USD"));
    page.body.append(usd);
    await settle();

    assert.equal(page.price.textContent, `$1,200≈ ¥${expected}`);
    assert.equal(usd.textContent, "$1,200 USD≈ ¥9,600.00");
  }
});

test("changing currency metadata recalculates bare dollars and respects explicit USD", async () => {
  const page = fixture({ ...TABLE, twd: 4, hkd: 1.25 }, true, "retail.com.tw");
  page.price.textContent = "$1,200";
  const usd = page.element("p", "USD $1,200");
  page.body.append(usd);
  await settle();
  assert.equal(page.price.textContent, "$1,200≈ ¥300.00");

  const meta = page.element("meta");
  meta.attributes.property = "product:price:currency";
  meta.content = "USD";
  page.append(page.head, meta);
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200≈ ¥9,600.00");
  assert.equal(page.dollarContext().currency, "usd");

  const schema = page.element("script", JSON.stringify({ "@graph": [{ offers: [{ priceCurrency: "HKD" }] }] }));
  schema.attributes.type = "application/ld+json";
  page.append(page.body, page.element("div", schema));
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200");
  assert.equal(page.dollarContext().currency, null);

  page.remove(meta);
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200≈ ¥960.00");

  page.root.dataset.currency = "TWD";
  page.mutate([{ type: "attributes", target: page.root, attributeName: "data-currency" }]);
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200≈ ¥300.00");
  assert.equal(usd.textContent, "USD $1,200≈ ¥9,600.00");
});

test("switching a page to CNY removes redundant marks and keeps explicit yen prices", async () => {
  const page = fixture(TABLE, true);
  page.root.dataset.currency = "JPY";
  page.price.textContent = "¥100";
  const yuan = page.element("p", page.element("span", "CN "), page.element("span", "￥200"));
  const yen = page.element("p", "JP¥400");
  page.body.append(yuan, yen);
  await settle();

  assert.equal(page.price.textContent, "¥100≈ ¥5.00");
  assert.equal(yuan.textContent, "CN ￥200");
  assert.equal(yen.textContent, "JP¥400≈ ¥20.00");

  page.root.dataset.currency = "CNY";
  page.mutate([{ type: "attributes", target: page.root, attributeName: "data-currency" }]);
  page.advance(200);

  assert.equal(page.price.textContent, "¥100");
  assert.equal(yuan.textContent, "CN ￥200");
  assert.equal(yen.textContent, "JP¥400≈ ¥20.00");
  assert.equal(page.messages.at(-1).count, 1);
  assert.deepEqual(Array.from(page.dollarContext().priceCurrencies), ["jpy"]);
});

test("a live currency change updates shared kr prices and preserves an explicit code across elements", async () => {
  const page = fixture({ ...TABLE, sek: 2, nok: 4 }, true, "retail.se", "usd");
  page.price.textContent = "1200 kr";
  const nok = page.element("p", page.element("span", "1200 kr"), page.element("span", " NOK"));
  page.body.append(nok);
  await settle();

  assert.equal(page.price.textContent, "1200 kr≈ ¥600.00");
  assert.equal(nok.textContent, "1200 kr NOK≈ ¥300.00");

  page.root.dataset.currency = "NOK";
  page.mutate([{ type: "attributes", target: page.root, attributeName: "data-currency" }]);
  page.advance(200);
  assert.equal(page.price.textContent, "1200 kr≈ ¥300.00");
  assert.equal(nok.textContent, "1200 kr NOK≈ ¥300.00");

  page.root.dataset.currency = "USD";
  page.mutate([{ type: "attributes", target: page.root, attributeName: "data-currency" }]);
  page.advance(200);
  assert.equal(page.price.textContent, "1200 kr");
  assert.equal(nok.textContent, "1200 kr NOK≈ ¥300.00");
  assert.equal(page.messages.at(-1).count, 1);
  assert.equal(page.dollarContext().hasBareDollar, false);
});

test("Rs prices use the Pakistani site's currency while a price labeled INR keeps its own rate", async () => {
  const page = fixture({ ...TABLE, inr: 10, pkr: 20 }, true, "retail.pk");
  page.price.textContent = "Rs. 1,200";
  const inr = page.element("p", "Rs. 1,200 INR");
  page.body.append(inr);
  await settle();

  assert.equal(page.price.textContent, "Rs. 1,200≈ ¥60.00");
  assert.equal(inr.textContent, "Rs. 1,200 INR≈ ¥120.00");
});

test("a saved override wins over site detection and only affects bare dollars", async () => {
  const page = fixture({ ...TABLE, twd: 4, hkd: 1.25, sgd: 0.2 }, true, "retail.com.tw", "hkd");
  page.root.dataset.currency = "TWD";
  page.price.textContent = "$1,200";
  const usd = page.element("p", "$1,200 USD");
  const twd = page.element("p", "NT$1,200");
  page.body.append(usd, twd);
  await settle();
  assert.equal(page.price.textContent, "$1,200≈ ¥960.00");
  assert.equal(page.dollarContext().currency, "twd");

  page.setDollar("sgd", "another.test");
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200≈ ¥960.00");

  page.setDollar("sgd");
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200≈ ¥6,000.00");
  assert.equal(usd.textContent, "$1,200 USD≈ ¥9,600.00");
  assert.equal(twd.textContent, "NT$1,200≈ ¥300.00");

  page.setDollar(undefined);
  page.advance(200);
  assert.equal(page.price.textContent, "$1,200≈ ¥300.00");
  assert.equal(usd.textContent, "$1,200 USD≈ ¥9,600.00");
  assert.equal(page.requests.length, 0);
});

test("the popup detects visible bare prices independently of rates and unambiguous currency detection", async () => {
  const page = fixture(null, true, "retail.com.tw");
  page.price.textContent = "USD $1,200";
  const cad = page.element("p", page.element("span", "$500"), page.element("span", " CAD"));
  const hidden = page.element("p", "$250 and EUR 350");
  hidden.style.display = "none";
  const label = page.element("span", "USD $10");
  label.className = "sr-only";
  const animation = page.element("span", "$10");
  animation.ariaHidden = "true";
  page.body.append(hidden, cad, page.element("p", label, animation));
  await settle();
  assert.equal(page.dollarContext().hasBareDollar, false);
  assert.deepEqual(Array.from(page.dollarContext().priceCurrencies), ["usd", "cad"]);

  page.root.dataset.currency = "EUR";
  const bare = page.element("p", page.element("span", "$"), page.element("b", "1,200"));
  page.append(page.body, bare);
  const result = page.dollarContext();
  assert.equal(result.hasBareDollar, true);
  assert.equal(result.currency, null);

  page.remove(bare);
  assert.equal(page.dollarContext().hasBareDollar, false);
});

test("microdata matches visible prices and keeps currencies within their own offer", async () => {
  const page = fixture({ ...TABLE, cad: 0.25, hkd: 1 });
  const cad = page.element("meta");
  cad.attributes = { itemprop: "priceCurrency", content: "CAD" };
  const numericPrice = page.element("p", page.element("span", "25.00"));
  numericPrice.attributes = { itemprop: "price", content: "25.00" };
  const canadian = page.element("div", cad, numericPrice);
  canadian.attributes.itemscope = "";

  const hkd = page.element("meta");
  hkd.attributes = { itemprop: "priceCurrency", content: "HKD" };
  const storedPrice = page.element("meta");
  storedPrice.attributes = { itemprop: "price", content: "25.00" };
  const displayedPrice = page.element("span", "$25.00");
  const hiddenCopy = page.element("span", "$25.00");
  hiddenCopy.style.display = "none";
  const hongKong = page.element("div", hkd, storedPrice, displayedPrice, hiddenCopy);
  hongKong.attributes.itemscope = "";

  page.body.append(canadian, hongKong);
  page.setEnabled(true);
  await settle();

  assert.equal(numericPrice.querySelector("[data-cny]")?.textContent, "≈ ¥100.00");
  assert.match(numericPrice.querySelector("[data-cny]").title, /^识别币种 CAD/);
  assert.equal(hongKong.querySelectorAll("[data-cny]").length, 1);
  assert.equal(displayedPrice.nextSibling.textContent, "≈ ¥25.00");
  assert.match(displayedPrice.nextSibling.title, /^识别币种 HKD/);
  assert.match(page.price.querySelector("[data-cny]").title, /^识别币种 USD/);
});

test("RDFa prefers a matching amount, tracks metadata changes and falls back on a stale amount", async () => {
  const page = fixture({ ...TABLE, cad: 0.25, hkd: 1 });
  const price = page.element("span", "$12");
  price.attributes = { property: "price", content: "12.00" };
  const currency = page.element("meta");
  currency.attributes = { property: "priceCurrency", content: "CAD" };
  const offer = page.element("div", price, currency);
  offer.attributes.typeof = "Offer";
  page.body.append(offer);
  page.setEnabled(true);
  await settle();
  assert.match(offer.querySelector("[data-cny]").title, /^识别币种 CAD/);

  currency.attributes.content = "HKD";
  page.mutate([{ type: "attributes", target: currency, attributeName: "content" }]);
  page.advance(200);
  assert.match(offer.querySelector("[data-cny]").title, /^识别币种 HKD/);

  price.attributes.content = "99.00";
  page.mutate([{ type: "attributes", target: price, attributeName: "content" }]);
  page.advance(200);
  assert.match(offer.querySelector("[data-cny]").title, /^识别币种 USD/);
});

test("JSON-LD binds matching offers to visible elements without applying sibling or unrelated offers", async () => {
  const page = fixture({ ...TABLE, cad: 0.25, hkd: 1, aud: 0.5 });
  const exact = page.element("p", page.element("span", "$20"));
  exact.id = "linked";
  const ambiguous = page.element("div", page.element("p", "$40"), page.element("p", "$40"));
  ambiguous.id = "ambiguous";
  const marked = page.element("p", "$30");
  marked.attributes.itemprop = "price";
  const differentPage = page.element("p", "$50");
  differentPage.attributes.itemprop = "price";
  const schema = page.element("script", JSON.stringify({ "@graph": [
    { "@type": "Offer", "@id": "#linked", price: 20, priceCurrency: "CAD" },
    { "@type": "Offer", url: "#ambiguous", price: 40, priceCurrency: "HKD" },
    { "@type": "Offer", price: "30.00", priceCurrency: "HKD" },
    { "@type": "Offer", url: "https://elsewhere.test/", price: 50, priceCurrency: "AUD" },
  ] }));
  schema.attributes.type = "application/ld+json";
  page.head.append(schema);
  page.body.append(exact, ambiguous, marked, differentPage);
  page.setEnabled(true);
  await settle();

  assert.deepEqual(exact.querySelectorAll("[data-cny]").map((mark) => mark.textContent), ["≈ ¥80.00"]);
  assert.match(exact.querySelector("[data-cny]").title, /^识别币种 CAD/);
  assert.equal(ambiguous.querySelectorAll("[data-cny]").length, 2);
  assert.ok(ambiguous.querySelectorAll("[data-cny]").every((mark) => mark.title.startsWith("识别币种 USD")));
  assert.match(marked.querySelector("[data-cny]").title, /^识别币种 HKD/);
  assert.match(differentPage.querySelector("[data-cny]").title, /^识别币种 USD/);
});

test("linked structured data follows visibility and skips prices already shown in CNY", async () => {
  const page = fixture({ ...TABLE, cad: 0.25 });
  const cad = page.element("p", "$20");
  cad.id = "cad";
  cad.style.display = "none";
  const yuan = page.element("p", "¥20");
  yuan.id = "cny";
  const schema = page.element("script", JSON.stringify([
    { "@type": "Offer", "@id": "#cad", price: 20, priceCurrency: "CAD" },
    { "@type": "Offer", "@id": "#cny", price: 20, priceCurrency: "CNY" },
  ]));
  schema.attributes.type = "application/ld+json";
  page.head.append(schema);
  page.body.append(cad, yuan);
  page.setEnabled(true);
  await settle();
  assert.equal(cad.querySelector("[data-cny]"), null);
  assert.equal(yuan.querySelector("[data-cny]"), null);

  cad.style.display = "";
  page.mutate([{ type: "attributes", target: cad, attributeName: "style" }]);
  page.advance(200);
  assert.match(cad.querySelector("[data-cny]").title, /^识别币种 CAD/);
  assert.equal(yuan.querySelector("[data-cny]"), null);
});

test("an unlinked JSON-LD offer is used only for a unique visible price with a compatible currency label", async () => {
  const page = fixture({ ...TABLE, cad: 0.25, gbp: 0.1 });
  const schema = page.element("script", JSON.stringify({ "@type": "Offer", price: 18, priceCurrency: "CAD" }));
  schema.attributes.type = "application/ld+json";
  page.head.append(schema);
  const price = page.element("p", "$18");
  const pounds = page.element("p", "£18");
  const count = page.element("p", "18");
  page.body.append(price, pounds, count);
  page.setEnabled(true);
  await settle();

  assert.match(price.querySelector("[data-cny]").title, /^识别币种 CAD/);
  assert.match(pounds.querySelector("[data-cny]").title, /^识别币种 GBP/);
  assert.equal(count.querySelector("[data-cny]"), null);

  const duplicate = page.element("p", "$18");
  page.append(page.body, duplicate);
  page.advance(200);
  assert.match(price.querySelector("[data-cny]").title, /^识别币种 USD/);
  assert.match(duplicate.querySelector("[data-cny]").title, /^识别币种 USD/);
});

test("a table annotates only visible prices when switching between CNY and USD", async () => {
  const page = fixture({ ...TABLE, usd: 1 / 6.6605851, bob: 1.8 });
  page.root.lang = "zh-CN";
  page.price.textContent = "Pricing table";
  const sourcePrice = page.element("td", "BOB 34.99");
  const cny = page.element("span", "¥19.56");
  const usd = page.element("span", "$2.93");
  usd.style.display = "none";
  const estimate = page.element("td", cny, usd);
  const hiddenSymbol = page.element("span", "$");
  hiddenSymbol.style.display = "none";
  const count = page.element("td", hiddenSymbol, "350");
  const table = page.element("table", page.element("tr", sourcePrice, estimate, count));
  const wrapper = page.element("div", table);
  wrapper.dataset.currency = "CNY";
  page.body.append(wrapper);
  page.setEnabled(true);
  await settle();

  assert.match(sourcePrice.querySelector("[data-cny]").title, /^识别币种 BOB/);
  assert.equal(estimate.querySelector("[data-cny]"), null);
  assert.equal(count.querySelector("[data-cny]"), null);
  assert.deepEqual(Array.from(page.dollarContext().priceCurrencies), ["bob"]);

  function showCurrency(currency) {
    wrapper.dataset.currency = currency;
    cny.style.display = currency === "CNY" ? "" : "none";
    usd.style.display = currency === "USD" ? "" : "none";
    page.mutate([{ type: "attributes", target: wrapper, attributeName: "data-currency" }]);
    page.advance(200);
  }

  showCurrency("USD");
  const mark = estimate.querySelector("[data-cny]");
  assert.equal(mark.textContent, "≈ ¥19.52");
  assert.match(mark.title, /^识别币种 USD/);
  assert.equal(page.dollarContext().hasBareDollar, true);

  showCurrency("CNY");
  assert.equal(estimate.querySelector("[data-cny]"), null);
  assert.equal(page.dollarContext().hasBareDollar, false);
});

test("an updated stylesheet annotates newly visible quote rows without new price nodes", async () => {
  const page = fixture({ ...TABLE, idr: 2500, tzs: 350 });
  const firstPrice = page.element("td", page.element("span", "Rp 75ribu"), page.element("span", "IDR"));
  const nextPrice = page.element("td", page.element("span", "TZS\u00a012,500"), page.element("span", "TZS"));
  const nextRow = page.element("tr", nextPrice);
  nextRow.style.display = "none";
  const rule = page.element("style", '.quotes tr[data-page="1"] { display: none; }');
  const wrapper = page.element("div", rule, page.element("table", page.element("tr", firstPrice), nextRow));
  page.body.append(wrapper);
  page.setEnabled(true);
  await settle();

  assert.equal(firstPrice.querySelector("[data-cny]")?.textContent, "≈ ¥30.00");
  assert.equal(nextPrice.querySelector("[data-cny]"), null);
  nextRow.style.display = "";
  page.changeText(rule.childNodes[0], '.quotes tr[data-page="2"] { display: none; }');
  page.advance(200);

  assert.equal(firstPrice.querySelectorAll("[data-cny]").length, 1);
  assert.equal(nextPrice.querySelector("[data-cny]")?.textContent, "≈ ¥35.71");
  assert.match(nextPrice.querySelector("[data-cny]").title, /^识别币种 TZS/);
});

test("a change to the bare dollar override survives an older rates request", async () => {
  const page = fixture(null, true, "retail.com.tw", "twd");
  page.price.textContent = "$1,200";
  await settle();
  assert.equal(page.requests.length, 1);

  page.setDollar("hkd");
  page.requests[0]({ rates: { ...TABLE, twd: 4, hkd: 1.25 }, rateDate: "2026-12-01" });
  await settle();

  assert.equal(page.price.textContent, "$1,200≈ ¥960.00");
  assert.equal(page.price.querySelector("[data-cny]").title, "识别币种 HKD\n参考汇率 1 HKD ≈ ¥0.8\n汇率日期 2026-12-01");
});

test("pending rates cannot restore annotations or the enabled icon after turning off", async () => {
  const page = fixture(null);
  await settle();
  page.setEnabled(true);
  await settle();
  assert.equal(page.requests.length, 1);
  page.setEnabled(false);
  await settle();

  const stateAfterOff = page.messages.length;
  page.requests[0]({ rates: TABLE });
  await settle();

  assert.equal(page.price.textContent, "Price: $10");
  assert.equal(page.observerCount(), 0);
  assert.equal(page.messages.length, stateAfterOff);
  assert.equal(page.messages.at(-1).on, false);
});

test("reinjection is idempotent and an older request cannot replace a newer activation", async () => {
  const page = fixture(null);
  page.reinject();
  await settle();
  page.setEnabled(true);
  await settle();
  page.setEnabled(false);
  page.setEnabled(true);
  await settle();
  assert.equal(page.requests.length, 2);

  page.requests[1]({ rates: { ...TABLE, usd: 0.25 } });
  await settle();
  assert.equal(page.price.textContent, "Price: $10≈ ¥40.00");
  page.requests[0]({ rates: TABLE });
  await settle();
  assert.equal(page.price.textContent, "Price: $10≈ ¥40.00");
  assert.equal(page.observerCount(), 1);
});

test("removing a price or its whole container updates the count, including zero", async () => {
  const page = fixture();
  const otherPrice = page.element("p", "$20");
  page.append(page.body, otherPrice);
  page.setEnabled(true);
  await settle();
  assert.equal(page.messages.at(-1).count, 2);

  page.remove(page.price);
  page.advance(200);
  assert.equal(page.messages.at(-1).count, 1);

  page.remove(otherPrice.childNodes[0]);
  page.advance(200);
  assert.equal(otherPrice.textContent, "");
  assert.equal(page.messages.at(-1).count, 0);
  assert.equal(page.messages.at(-1).on, true);
});

test("continuous mutations do not postpone the first or following batches", async () => {
  const page = fixture();
  page.setEnabled(true);
  await settle();

  for (const [text, expected] of [["$20", "$20≈ ¥160.00"], ["$30", "$30≈ ¥240.00"]]) {
    const newPrice = page.element("p", text);
    page.append(page.body, newPrice);
    for (let i = 0; i < 4; i += 1) {
      page.advance(49);
      page.append(page.body, page.element("div", "Background update"));
    }
    page.advance(4);
    assert.equal(newPrice.textContent, expected);
  }
  assert.equal(page.messages.at(-1).count, 3);
});

test("a comment change does not interrupt price changes in the same batch", async () => {
  const page = fixture(TABLE, true);
  await settle();

  const newPrice = page.element("p", "JP¥3,850 / 月");
  page.body.append(newPrice);
  page.mutate([
    { type: "characterData", target: { nodeType: 8, parentElement: page.body } },
    { type: "childList", target: page.body, addedNodes: [newPrice], removedNodes: [] },
  ]);
  page.advance(200);

  assert.equal(newPrice.textContent, "JP¥3,850≈ ¥192.50 / 月");
  assert.equal(page.messages.at(-1).count, 2);
});

test("split prices are annotated once, with updates and cleanup preserving the original elements", async () => {
  const page = fixture();
  const symbol = page.element("span", "$");
  const integer = page.element("b", "12");
  const cents = page.element("sup", ".99");
  const amount = page.element("span", symbol, integer, cents);
  const price = page.element("p", amount);
  page.append(page.body, price);
  page.setEnabled(true);
  await settle();

  assert.equal(price.textContent, "$12.99≈ ¥103.92");
  assert.deepEqual(amount.childNodes, [symbol, integer, cents]);
  assert.equal(price.childNodes[0], amount);
  assert.equal(page.messages.at(-1).count, 2);

  page.changeText(integer.childNodes[0], "15");
  page.advance(200);
  assert.equal(price.textContent, "$15.99≈ ¥127.92");
  assert.deepEqual(amount.childNodes, [symbol, integer, cents]);
  assert.equal(price.childNodes.length, 2);

  page.remove(cents);
  page.advance(200);
  assert.equal(price.textContent, "$15≈ ¥120.00");

  page.setEnabled(false);
  assert.equal(price.textContent, "$15");
  assert.deepEqual(amount.childNodes, [symbol, integer]);
  assert.deepEqual(price.childNodes, [amount]);
});

test("adjacent price and currency elements are paired within a price run", async () => {
  const page = fixture({ ...TABLE, eur: 0.2, mdl: 2, cny: 1 });
  const codeFirst = page.element("span", "USD");
  const firstAmount = page.element("span", page.element("b", "10"));
  const secondAmount = page.element("span", "4,99 €");
  const secondCode = page.element("span", "EUR");
  const price = page.element("p", codeFirst, firstAmount, secondAmount, secondCode);
  const autoCode = page.element("p", page.element("span", "25"), page.element("span", "MDL"));
  const splitNumber = page.element("p", page.element("span", "1,"), page.element("span", "200"), page.element("span", "USD"));
  const nativePrice = page.element("p", page.element("span", "¥19.56"), page.element("span", "CNY"));
  const noRate = page.element("p", page.element("span", "20"), page.element("span", "ZMW"));
  const separate = page.element("div", page.element("p", "10"), page.element("p", "MDL"));
  page.body.append(price, autoCode, splitNumber, nativePrice, noRate, separate);
  page.setEnabled(true);
  await settle();

  assert.deepEqual(price.querySelectorAll("[data-cny]").map((mark) => mark.textContent), ["≈ ¥80.00", "≈ ¥24.95"]);
  assert.equal(autoCode.querySelector("[data-cny]")?.textContent, "≈ ¥12.50");
  assert.equal(splitNumber.querySelector("[data-cny]")?.textContent, "≈ ¥9,600.00");
  for (const element of [nativePrice, noRate, separate]) assert.equal(element.querySelector("[data-cny]"), null);

  page.setEnabled(false);
  assert.deepEqual(price.childNodes, [codeFirst, firstAmount, secondAmount, secondCode]);
});

test("neighboring inline fragments are reconsidered when a currency or digit node is inserted", async () => {
  const page = fixture();
  const price = page.element("p", page.element("span", "$"));
  const separate = page.element("div", page.element("p", "$"), page.element("p", "20"));
  const lineBreak = page.element("p", page.element("span", "$"), page.element("br"), page.element("span", "20"));
  page.append(page.body, price);
  page.append(page.body, separate);
  page.append(page.body, lineBreak);
  page.setEnabled(true);
  await settle();

  page.append(price, page.element("span", "20"));
  page.advance(200);
  assert.equal(price.textContent, "$20≈ ¥160.00");
  assert.equal(separate.textContent, "$20");
  assert.equal(lineBreak.textContent, "$20");
  assert.equal(page.messages.at(-1).count, 2);
});

test("two amounts in one text retain their positions and restore the original text node", async () => {
  const page = fixture();
  const price = page.element("p", "$10 or $20 shipped");
  const original = price.childNodes[0];
  page.append(page.body, price);
  page.setEnabled(true);
  await settle();
  assert.equal(price.textContent, "$10≈ ¥80.00 or $20≈ ¥160.00 shipped");

  page.changeText(original, "$30 or $40 shipped");
  page.advance(200);
  assert.equal(price.textContent, "$30≈ ¥240.00 or $40≈ ¥320.00 shipped");

  page.setEnabled(false);
  assert.deepEqual(price.childNodes, [original]);
  assert.equal(price.textContent, "$30 or $40 shipped");
});

test("Business seat prices use the full price label instead of the rolling digit tracks", async () => {
  const page = fixture();
  page.root.lang = "zh-CN";
  const freeLabel = page.element("span", "JP¥0");
  freeLabel.className = "sr-only";
  const freeCurrency = page.element("span", "JP¥");
  const freeAmount = page.element("span", "0");
  freeCurrency.ariaHidden = freeAmount.ariaHidden = "true";
  page.price.childNodes[0].remove();
  page.price.append(freeLabel, freeCurrency, freeAmount);
  page.setEnabled(true);
  await settle();
  assert.equal(freeAmount.nextSibling?.textContent, "≈ ¥0.00");
  assert.equal(page.messages.at(-1).count, 1);

  function seat(amount, name) {
    const label = page.element("span", `JP¥${amount}`);
    label.className = "sr-only";
    const digits = Array.from(amount, (character) => {
      if (character === ",") return character;
      const track = page.element("span", ...Array.from("0123456789", (digit) => page.element("span", digit)));
      return page.element("span", page.element("span", character), track);
    });
    const visual = page.element("span", "JP¥", page.element("span", ...digits));
    visual.ariaHidden = "true";
    const animated = page.element("span", label, visual);
    const period = page.element("span", " / 月");
    const amountWithPeriod = page.element("span", animated, period);
    const row = page.element("div", page.element("div", name), amountWithPeriod);
    return { label, visual, animated, period, amountWithPeriod, row };
  }

  const standard = seat("3,850", "标准席位");
  const premium = seat("19,250", "高阶席位");
  const business = page.element("div", standard.row, premium.row);
  page.append(page.body, business);
  page.advance(200);

  function checkSeat({ animated, visual, label, amountWithPeriod, period }, expected) {
    const [amount, mark, suffix] = amountWithPeriod.childNodes;
    assert.equal(amountWithPeriod.childNodes.length, 3);
    assert.equal(amount, animated);
    assert.equal(mark?.textContent, expected);
    assert.equal(suffix, period);
    assert.deepEqual(animated.childNodes, [label, visual]);
    assert.equal(visual.querySelectorAll("[data-cny]").length, 0);
  }

  checkSeat(standard, "≈ ¥192.50");
  checkSeat(premium, "≈ ¥962.50");
  assert.equal(page.messages.at(-1).count, 3);

  // An animated billing-period change can update the full label while the digits are rolling.
  page.changeText(standard.label.childNodes[0], "JP¥3,050");
  page.advance(200);
  checkSeat(standard, "≈ ¥152.50");
  checkSeat(premium, "≈ ¥962.50");

  page.remove(business);
  page.advance(200);
  assert.equal(page.messages.at(-1).count, 1);
});
