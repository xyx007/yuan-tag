// 只标注主文档。单页最多 500 处。
(() => {
  if (globalThis.__cnyWatchInstalled) return;
  globalThis.__cnyWatchInstalled = true;

  const CAP = 500;
  const BATCH_DELAY = 200;
  const DAY = 24 * 60 * 60 * 1000;
  const SKIP = "script, style, noscript, textarea, input, select, option, svg, [contenteditable]:not([contenteditable='false'])";
  const SCOPE = "body, address, article, aside, blockquote, caption, dd, details, dialog, div, dl, dt, fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hgroup, li, main, nav, ol, p, pre, section, summary, table, tbody, td, tfoot, th, thead, tr, ul";
  const BREAK = "br, hr, img, iframe, video, canvas";
  const INLINE_PRICE_BOUNDARY = `${SCOPE}, ${BREAK}, ${SKIP}, .sr-only`;
  const JSON_LD = 'script[type="application/ld+json"]';
  const PRICE_FIELD = '[itemprop~="price"], [property~="price"]';
  const PRICE_CURRENCY_FIELD = '[itemprop~="priceCurrency"], [property~="priceCurrency"]';
  const OFFER_SCOPE = "[itemscope], [typeof]";
  const PRICE_SOURCE = `${PRICE_FIELD}, ${PRICE_CURRENCY_FIELD}, ${JSON_LD}`;
  const CURRENCY_METADATA = `meta[name="currency"], meta[property="product:price:currency"], meta[property="og:price:currency"], meta[itemprop~="priceCurrency"], ${JSON_LD}`;
  const CURRENCY_ATTRIBUTES = ["lang", "data-currency", "content", "name", "property", "itemprop", "type"];
  const host = location.hostname;
  const convert = globalThis.CnyConvert;
  const { dollarCurrencies, siteDollarKey } = convert;
  const dollarKey = siteDollarKey(host);
  const annotations = new Map();
  const markNodes = new WeakSet();
  const pending = new Set();
  const rateFormat = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 8 });

  let enabled = false;
  let preferenceVersion = 0;
  let annotationVersion = 0;
  let rateSnapshot = null;
  let yen = "jpy";
  let decimal = ".";
  let dollar = "usd";
  let sharedCurrency = null;
  let manualDollar = null;
  let dollarPreferenceVersion = 0;
  let currencyContextDirty = false;
  let jsonLdPrices = null;
  let structuredPrices = null;
  let pagePriceScan = null;
  let observer = null;
  let timer = null;
  let reportedState;

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    const dollarChange = changes[dollarKey];
    if (dollarChange) {
      dollarPreferenceVersion += 1;
      const saved = dollarChange.newValue;
      manualDollar = dollarCurrencies.includes(saved) ? saved : null;
      if (observer && rateSnapshot) {
        currencyContextDirty = true;
        scheduleFlush();
      }
    }
    const hosts = changes.enabledHosts;
    if (hosts && isEnabled(hosts.oldValue) !== isEnabled(hosts.newValue)) {
      preferenceVersion += 1;
      setEnabled(isEnabled(hosts.newValue));
    } else if ((changes.rates || changes.rateDate) && enabled) {
      refreshAnnotations();
    }
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.host !== host) return undefined;
    if (message.type === "cny-ready") {
      sendResponse(true);
      return undefined;
    }
    if (message.type === "cny-auto-dollar") {
      sendResponse(enabled ? readPageCurrencies() : { hasBareDollar: false, currency: null, priceCurrencies: [] });
      return undefined;
    }
    if (message.type === "cny-sync") {
      sync().then(sendResponse, () => sendResponse(null));
      return true;
    }
    return undefined;
  });

  sync().catch(() => {});

  function isEnabled(hosts) {
    return hosts?.[host] === true;
  }

  async function sync() {
    const version = ++preferenceVersion;
    const stored = await chrome.storage.local.get({ enabledHosts: {} });
    if (version === preferenceVersion) setEnabled(isEnabled(stored.enabledHosts));
    return { on: enabled };
  }

  function setEnabled(on) {
    if (enabled === on) return;
    enabled = on;
    if (on) {
      report();
      refreshAnnotations();
    } else {
      annotationVersion += 1;
      disconnect();
      clearMarks();
      rateSnapshot = null;
      report();
    }
  }

  async function refreshAnnotations() {
    const version = ++annotationVersion;
    const dollarVersion = dollarPreferenceVersion;
    try {
      const { [dollarKey]: saved, ...stored } = await chrome.storage.local.get({
        rates: null, rateDate: null, fetchedAt: 0, [dollarKey]: null,
      });
      const snapshot = await ensureRates(stored);
      if (version !== annotationVersion || !enabled || !snapshot) return;
      rateSnapshot = snapshot;
      if (dollarVersion === dollarPreferenceVersion) {
        manualDollar = dollarCurrencies.includes(saved) ? saved : null;
      }
      disconnect();
      updateCurrencyContext();
      clearMarks();
      queueScopes(document.body);
      flush();
      startWatch();
    } catch {
      // The page or its extension context may have been closed.
    }
  }

  function disconnect() {
    clearTimeout(timer);
    timer = null;
    currencyContextDirty = false;
    jsonLdPrices = null;
    structuredPrices = null;
    pagePriceScan = null;
    pending.clear();
    observer?.disconnect();
    observer = null;
  }

  async function ensureRates(stored) {
    if (hasRates(stored.rates) && Date.now() - stored.fetchedAt < DAY) return stored;
    try {
      const loaded = await chrome.runtime.sendMessage({ type: "rates" });
      if (hasRates(loaded?.rates)) return loaded;
    } catch {
      // 页面正在关闭时消息会失败，下面退回缓存。
    }
    return hasRates(stored.rates) ? stored : null;
  }

  function hasRates(table) {
    return typeof table?.usd === "number" && table.usd > 0;
  }

  function updateCurrencyContext() {
    const root = document.documentElement;
    const declarations = currencyDeclarations();
    const nextYen = convert.pageYen(root.lang, host, ...declarations);
    const nextDecimal = convert.pageDecimal(root.lang);
    const nextDollar = manualDollar ?? convert.pageDollar(host, ...declarations);
    const nextSharedCurrency = convert.pageSharedCurrency(root.lang, host, ...declarations);
    const changed = nextYen !== yen || nextDecimal !== decimal || nextDollar !== dollar || nextSharedCurrency !== sharedCurrency;
    yen = nextYen;
    decimal = nextDecimal;
    dollar = nextDollar;
    sharedCurrency = nextSharedCurrency;
    return changed;
  }

  function currencyDeclarations() {
    const documentCurrency = [document.documentElement.dataset.currency, document.body?.dataset.currency];
    return [documentCurrency, declaredPriceCurrencies()];
  }

  function readPageCurrencies() {
    const body = document.body;
    if (!body) return { hasBareDollar: false, currency: null, priceCurrencies: [] };
    if (!observer) startWatch();
    pagePriceScan ??= createPagePriceScan(body);

    const { currency, context, scopes, candidates } = pagePriceScan;
    const priceCurrencies = new Set();
    for (const scope of scopes) {
      const cached = candidates.get(scope);
      if (cached?.length === 0 || scope.closest(SKIP)) continue;
      const prices = cached ?? Array.from(readScope(scope, context), ({ elements, match }) => ({
        elements,
        currency: match.currency,
        bareDollar: match.bareDollar,
      }));
      if (!cached) candidates.set(scope, prices);

      for (const price of prices) {
        if (price.bareDollar) {
          if (price.elements.every(isVisiblePrice)) return { hasBareDollar: true, currency, priceCurrencies: [] };
        } else if (priceCurrencies.size < 2 && !priceCurrencies.has(price.currency) && price.elements.every(isVisiblePrice)) {
          priceCurrencies.add(price.currency);
        }
      }
    }
    return { hasBareDollar: false, currency: null, priceCurrencies: [...priceCurrencies] };
  }

  function createPagePriceScan(body) {
    const lang = document.documentElement.lang;
    const declarations = currencyDeclarations();
    return {
      currency: convert.pageDollar(host, ...declarations),
      context: {
        yen: convert.pageYen(lang, host, ...declarations),
        decimal: convert.pageDecimal(lang),
        // Detect bare dollars even when the page has no unambiguous currency.
        dollar: "usd",
        sharedCurrency: convert.pageSharedCurrency(lang, host, ...declarations),
      },
      scopes: [body, ...body.querySelectorAll(SCOPE)],
      candidates: new WeakMap(),
    };
  }

  function isVisiblePrice(element) {
    if (element?.closest(".sr-only")) return false;
    while (element && getComputedStyle(element).display === "contents") element = element.parentElement;
    return element?.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) ?? false;
  }

  function declaredPriceCurrencies() {
    const currencies = [];
    for (const element of document.querySelectorAll(CURRENCY_METADATA)) {
      if (!element.matches("meta")) continue;
      const owner = element.closest(OFFER_SCOPE) ?? element.parentElement;
      if (element.matches(PRICE_CURRENCY_FIELD) && owner?.querySelector(PRICE_FIELD)) continue;
      currencies.push(element.content);
    }
    for (const entry of readJsonLdPrices()) {
      if (!Object.hasOwn(entry, "price")) currencies.push(entry.priceCurrency);
    }
    return currencies;
  }

  function readJsonLdPrices() {
    if (jsonLdPrices) return jsonLdPrices;
    const prices = [];
    for (const element of document.querySelectorAll(JSON_LD)) {
      let data;
      try {
        data = JSON.parse(element.textContent);
      } catch {
        continue;
      }
      const objects = [data];
      while (objects.length) {
        const object = objects.pop();
        if (!object || typeof object !== "object") continue;
        if (typeof object.priceCurrency === "string") prices.push(object);
        for (const value of Object.values(object)) {
          if (value && typeof value === "object") objects.push(value);
        }
      }
    }
    jsonLdPrices = prices;
    return prices;
  }

  function machinePrice(raw) {
    if (typeof raw !== "number" && (typeof raw !== "string" || !/^[+-]?\d+(?:\.\d+)?$/.test(raw.trim()))) return null;
    const amount = Number(raw);
    return Number.isFinite(amount) ? amount : null;
  }

  function samePagePriceReference(reference) {
    if (typeof reference !== "string") return null;
    try {
      const page = new URL(location.href);
      const url = new URL(reference, page);
      const hash = url.hash;
      page.hash = url.hash = "";
      return page.href === url.href ? { id: decodeURIComponent(hash.slice(1)) } : null;
    } catch {
      return null;
    }
  }

  function structuredDisplayText(element) {
    let text = (element.innerText ?? "").trimEnd();
    for (let index = element.childNodes.length - 1; markNodes.has(element.childNodes[index]); index -= 1) {
      const mark = element.childNodes[index].textContent;
      if (text.endsWith(mark)) text = text.slice(0, -mark.length).trimEnd();
    }
    return text;
  }

  function visibleStructuredAmount(element, currency, expected) {
    if (element.closest(SKIP) || !isVisiblePrice(element)) return null;
    const lang = element.closest("[lang]")?.lang || document.documentElement.lang;
    const amount = convert.readPriceWithCurrency(structuredDisplayText(element), currency, convert.pageDecimal(lang));
    return amount != null && (expected == null || amount === expected) ? amount : null;
  }

  function findStructuredAnchor(root, currency, amount, { linked = false, local = false } = {}) {
    if (!document.body?.contains(root) || !isVisiblePrice(root)) return null;
    const currencyHint = /[^\p{Decimal_Number}\s.,'’+−-]/u;
    const scope = local ? root.closest(OFFER_SCOPE) : null;
    let anchor = (!local || !root.querySelector(OFFER_SCOPE)) &&
      (linked || currencyHint.test(structuredDisplayText(root))) &&
      visibleStructuredAmount(root, currency, amount) != null ? root : null;
    for (const element of root.querySelectorAll(`${PRICE_FIELD}, span, strong, b, data, p, div, td, output`)) {
      if (local && element.closest(OFFER_SCOPE) !== scope) continue;
      // A numeric-only label inside a container might be a quantity or an ID.
      if (!element.matches(PRICE_FIELD) && !currencyHint.test(structuredDisplayText(element))) continue;
      if (visibleStructuredAmount(element, currency, amount) == null) continue;
      if (anchor && !anchor.contains(element)) return null;
      anchor = element;
    }
    return anchor;
  }

  function getStructuredPrices() {
    if (structuredPrices) return structuredPrices;
    const fields = [...document.querySelectorAll(PRICE_FIELD)];
    const matches = new Map();
    const roots = new Set();

    function remember(element, currency, amount, priority) {
      const previous = matches.get(element);
      if (!previous || priority > previous.priority) {
        matches.set(element, { currency, amount, priority });
      } else if (priority === previous.priority && (previous.currency !== currency || previous.amount !== amount)) {
        matches.set(element, { priority });
      }
    }

    for (const field of fields) {
      const scope = field.closest(OFFER_SCOPE);
      const owner = scope ?? field.parentElement;
      if (!owner || owner === document.body) continue;
      const codes = new Set([...owner.querySelectorAll(PRICE_CURRENCY_FIELD)]
        .filter((element) => element.closest(OFFER_SCOPE) === scope)
        .map((element) => convert.readCurrencyCode(element.getAttribute("content") ?? element.getAttribute("value") ?? element.textContent)));
      if (codes.size !== 1 || codes.has(undefined)) continue;
      const [currency] = codes;
      const raw = field.getAttribute("content") ?? field.getAttribute("value");
      const expected = raw == null ? null : machinePrice(raw);
      if (raw != null && expected == null) continue;
      roots.add(owner);
      const anchor = field.matches("meta, link") && expected != null
        ? findStructuredAnchor(owner, currency, expected, { local: true }) : field;
      if (!anchor) continue;
      const amount = visibleStructuredAmount(anchor, currency, expected);
      if (amount != null) remember(anchor, currency, amount, 2);
    }

    const offers = [];
    for (const price of readJsonLdPrices()) {
      const amount = machinePrice(price.price);
      const currency = convert.readCurrencyCode(price.priceCurrency);
      if (amount == null || !currency) continue;
      const links = [price["@id"], price.url].filter((value) => typeof value === "string" && value);
      const references = links.map(samePagePriceReference).filter(Boolean);
      if (links.length && !references.length) continue;
      offers.push({ amount, currency, references, type: price["@type"] });
    }

    for (const { amount, currency, references, type } of offers) {
      const id = references.find(({ id }) => id && document.getElementById(id))?.id;
      const target = id ? document.getElementById(id) : null;
      if (target) {
        roots.add(target);
        const anchor = findStructuredAnchor(target, currency, amount, { linked: true });
        if (anchor) remember(anchor, currency, amount, 1);
      } else {
        const candidates = fields.filter((field) => visibleStructuredAmount(field, currency, amount) != null);
        if (candidates.length === 1) remember(candidates[0], currency, amount, 0);
        for (const field of fields) roots.add(field);
        if (!candidates.length && offers.length === 1 && ["Offer", "https://schema.org/Offer"].includes(type)) {
          const root = document.body?.querySelector("main") ?? document.body;
          if (!root) continue;
          roots.add(root);
          const anchor = findStructuredAnchor(root, currency, amount);
          if (anchor) remember(anchor, currency, amount, 0);
        }
      }
    }

    const ancestors = new Set();
    for (const root of roots) {
      for (let node = root.parentElement; node && !ancestors.has(node); node = node.parentElement) ancestors.add(node);
    }
    structuredPrices = { matches, roots, ancestors };
    return structuredPrices;
  }

  function touchesStructuredPrice(element) {
    if (!structuredPrices?.roots.size) return false;
    for (let node = element; node; node = node.parentElement) {
      if (structuredPrices.roots.has(node)) return true;
    }
    return false;
  }

  function startWatch() {
    observer = new MutationObserver((records) => {
      let bodyChanged = false;
      let stylesheetChanged = false;
      let structuredDataChanged = false;
      let structuredScopeChanged = false;
      for (const record of records) {
        const { type, target, addedNodes, attributeName } = record;
        const element = target.nodeType === Node.TEXT_NODE ? target.parentElement : target;
        if (element?.nodeType !== Node.ELEMENT_NODE || markNodes.has(element)) continue;
        const touchesPrice = touchesStructuredPrice(element) ||
          (type === "attributes" && structuredPrices?.ancestors.has(element));
        if (type === "attributes" && ["style", "hidden", "open"].includes(attributeName) && !touchesPrice) continue;
        structuredDataChanged ||= changesStructuredData(record, element);
        structuredScopeChanged ||= touchesPrice;
        const scope = element.closest(SCOPE);
        const contextChanged = (pagePriceScan !== null || (rateSnapshot !== null && !currencyContextDirty)) &&
          changesCurrencyContext(record, element);
        if (pagePriceScan) {
          if (contextChanged || (scope && changesPriceScopes(record))) pagePriceScan = null;
          else if (scope) pagePriceScan.candidates.delete(scope);
        }

        if (!rateSnapshot) continue;
        stylesheetChanged ||= changesStylesheet(record, element);
        currencyContextDirty ||= contextChanged;
        if (type === "attributes" && record.attributeName === "data-currency") {
          if (scope) pending.add(scope);
          queueScopes(element === document.documentElement ? document.body : element);
        }
        if (type === "attributes" || element.closest(SKIP)) continue;
        if (document.body?.contains(element)) {
          pending.add(scope);
        } else if (target === document.documentElement) {
          bodyChanged = true;
        } else {
          continue;
        }
        if (type === "childList") {
          for (const node of addedNodes) queueScopes(node);
        }
      }
      if (structuredDataChanged) {
        jsonLdPrices = null;
        if (rateSnapshot) currencyContextDirty = true;
      }
      const refreshStructured = structuredDataChanged || structuredScopeChanged ||
        (stylesheetChanged && structuredPrices?.roots.size);
      if (refreshStructured) {
        structuredPrices = null;
        pagePriceScan = null;
      }
      if (rateSnapshot && (stylesheetChanged || refreshStructured)) queueScopes(document.body);
      // Keep the deadline from the first change even if the page keeps mutating.
      if (pending.size || bodyChanged || currencyContextDirty) scheduleFlush();
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: [...CURRENCY_ATTRIBUTES, "class", "aria-hidden", "contenteditable",
        "id", "value", "itemscope", "typeof", "style", "hidden", "open"],
    });
  }

  function scheduleFlush() {
    if (timer === null) timer = setTimeout(flush, BATCH_DELAY);
  }

  function changesCurrencyContext({ type, attributeName, addedNodes, removedNodes }, element) {
    if (type === "attributes") {
      return CURRENCY_ATTRIBUTES.includes(attributeName) &&
        (element === document.documentElement || element === document.body || element.matches("meta, script"));
    }
    if (element.matches(CURRENCY_METADATA)) return true;
    if (type !== "childList") return false;
    return element === document.documentElement || Array.from(addedNodes).some(hasCurrencyMetadata) ||
      Array.from(removedNodes).some(hasCurrencyMetadata);
  }

  function changesStructuredData({ type, attributeName, addedNodes, removedNodes }, element) {
    if (type === "attributes") {
      if (["itemprop", "property", "itemscope", "typeof"].includes(attributeName)) return true;
      if (attributeName === "type") return element.matches("script");
      if (attributeName === "id") return Boolean(jsonLdPrices?.length);
      return (attributeName === "content" || attributeName === "value") && element.matches(PRICE_SOURCE);
    }
    if (element.closest(PRICE_SOURCE)) return true;
    return type === "childList" && [...addedNodes, ...removedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && (node.matches(PRICE_SOURCE) || node.querySelector(PRICE_SOURCE)));
  }

  function hasCurrencyMetadata(node) {
    return node.nodeType === Node.ELEMENT_NODE && (node.matches(CURRENCY_METADATA) || node.querySelector(CURRENCY_METADATA));
  }

  function changesPriceScopes({ type, addedNodes, removedNodes }) {
    return type === "childList" && [...addedNodes, ...removedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && (node.matches(SCOPE) || node.querySelector(SCOPE)));
  }

  function changesStylesheet({ type, addedNodes, removedNodes }, element) {
    return element.matches("style") || (type === "childList" && [...addedNodes, ...removedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && node.matches("style")));
  }

  function queueScopes(node) {
    if (node?.nodeType !== Node.ELEMENT_NODE || !document.body?.contains(node) || markNodes.has(node) || node.closest(SKIP)) return;
    if (node.matches(SCOPE)) pending.add(node);
    for (const scope of node.querySelectorAll(SCOPE)) pending.add(scope);
  }

  function flush() {
    timer = null;
    try {
      if (currencyContextDirty) {
        currencyContextDirty = false;
        if (updateCurrencyContext()) {
          clearMarks();
          pending.clear();
          queueScopes(document.body);
        }
      }
      for (const scope of annotations.keys()) {
        if (pending.has(scope) || !document.body?.contains(scope)) clearScope(scope);
      }
      let remaining = CAP - countMarks();
      for (const scope of pending) {
        if (remaining <= 0) break;
        if (!document.body?.contains(scope) || scope.closest(SKIP)) continue;
        remaining -= annotateScope(scope, remaining);
      }
    } finally {
      pending.clear();
      observer?.takeRecords();
    }
    report();
  }

  function* readScope(scope, { yen, decimal, dollar, sharedCurrency }) {
    const structured = getStructuredPrices().matches;
    const visualCopies = new Set();
    const priceHint = /[\d０-９०-९০-৯٠-٩۰-۹]/;
    let text = "";
    let parts = [];

    function structuredMatch(element) {
      const price = structured.get(element);
      return price?.currency && isVisiblePrice(element)
        ? { node: element, match: { ...price, bareDollar: false }, elements: [element] } : null;
    }

    function* readRun() {
      let index = 0;
      if (priceHint.test(text)) {
        for (const match of convert.findAmounts(text, yen, decimal, dollar, sharedCurrency)) {
          while (parts[index].end <= match.start) index += 1;
          const first = index;
          while (parts[index].end < match.end) index += 1;
          const { node, end } = parts[index];
          // Check the full price, including currency symbols split across inline elements.
          const elements = parts.slice(first, index + 1).map(({ node }) => node.parentElement);
          yield { node, offset: node.length - (end - match.end), match, elements };
        }
      }
      text = "";
      parts = [];
    }

    function readScreenReaderPrice(label) {
      const price = label.textContent.trim();
      const [match] = convert.findAmounts(price, yen, decimal, dollar, sharedCurrency);
      if (match?.start !== 0 || match.end !== price.length) return null;

      let anchor = null;
      for (let sibling = label.nextSibling; sibling; sibling = sibling.nextSibling) {
        if (sibling.nodeType === Node.COMMENT_NODE || (sibling.nodeType === Node.TEXT_NODE && !sibling.nodeValue.trim())) continue;
        if (sibling.nodeType !== Node.ELEMENT_NODE || !sibling.matches('[aria-hidden="true"]') || sibling.matches(SCOPE) || sibling.matches(SKIP)) break;
        visualCopies.add(sibling);
        anchor = sibling;
      }
      // The visual copy can contain all the digits used by a price animation.
      return anchor ? { node: anchor, match, elements: [anchor] } : null;
    }

    function nextContentSibling(node) {
      let sibling = node.nextSibling;
      while (sibling && (markNodes.has(sibling) || sibling.nodeType === Node.COMMENT_NODE ||
        (sibling.nodeType === Node.TEXT_NODE && !sibling.nodeValue.trim()))) sibling = sibling.nextSibling;
      return sibling;
    }

    function inlineTextFragment(node) {
      if (node?.nodeType === Node.TEXT_NODE) return node.nodeValue;
      if (node?.nodeType !== Node.ELEMENT_NODE || node.childNodes.length !== 1 ||
        node.matches(INLINE_PRICE_BOUNDARY)) return "";
      const [child] = node.childNodes;
      return child.nodeType === Node.TEXT_NODE ? child.nodeValue : "";
    }

    function currencyLabel(node) {
      if (node?.nodeType !== Node.ELEMENT_NODE || markNodes.has(node) || visualCopies.has(node)) return undefined;
      return convert.readCurrencyCode(inlineTextFragment(node));
    }

    function collectInlinePrice(node, fragments) {
      if (markNodes.has(node) || node.nodeType === Node.COMMENT_NODE) return true;
      if (structured.get(node)?.currency) return false;
      if (node.nodeType === Node.TEXT_NODE) {
        fragments.push(node);
        return true;
      }
      return node.nodeType === Node.ELEMENT_NODE && !visualCopies.has(node) &&
        !node.matches(INLINE_PRICE_BOUNDARY) &&
        Array.from(node.childNodes).every((child) => collectInlinePrice(child, fragments));
    }

    function readNodePair(first, second) {
      if (!second) return null;
      const leadingCurrency = currencyLabel(first);
      const currency = leadingCurrency ?? currencyLabel(second);
      if (!currency) return null;

      const priceNode = leadingCurrency ? second : first;
      const label = leadingCurrency ? first : second;
      const fragments = [];
      if (!collectInlinePrice(priceNode, fragments)) return null;
      const price = fragments.map((fragment) => fragment.nodeValue).join("");

      // Leave a number split across sibling fragments to the text-run parser.
      const before = leadingCurrency ? "" : text;
      const next = leadingCurrency ? nextContentSibling(priceNode) : null;
      const after = next && !currencyLabel(nextContentSibling(next)) ? inlineTextFragment(next) : "";
      if ((/\p{Decimal_Number}[\s.,'’]*$/u.test(before) && /^\s*\p{Decimal_Number}/u.test(price)) ||
        (/\p{Decimal_Number}\s*$/u.test(price) && /^\s*[\p{Decimal_Number}.,'’]/u.test(after))) return null;

      const amount = convert.readPriceWithCurrency(price, currency, decimal);
      if (amount == null) return null;
      const elements = fragments.filter((node) => node.nodeValue.trim()).map((node) => node.parentElement);
      elements.push(label);
      return { node: second, match: { currency, amount, bareDollar: false }, elements };
    }

    function* visitChildren(parent) {
      for (let child = parent.childNodes[0]; child; child = child.nextSibling) {
        const price = !child.matches?.(SCOPE) && structuredMatch(child);
        if (price) {
          yield* readRun();
          if (price.match.currency !== "cny") yield price;
          continue;
        }
        const second = nextContentSibling(child);
        const pair = structured.get(second)?.currency ? null : readNodePair(child, second);
        if (pair) {
          yield* readRun();
          if (pair.match.currency !== "cny") yield pair;
          child = second;
        } else {
          yield* visit(child);
        }
      }
    }

    function* visit(node) {
      if (markNodes.has(node) || visualCopies.has(node)) return;
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.length) return;
        text += node.nodeValue;
        parts.push({ node, end: text.length });
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(SCOPE) || node.matches(BREAK) || node.matches(SKIP)) {
          yield* readRun();
          return;
        }
        const price = node.matches(".sr-only") ? readScreenReaderPrice(node) : null;
        if (price) {
          yield* readRun();
          yield price;
          return;
        }
        yield* visitChildren(node);
      }
    }

    if (structured.size) {
      for (let ancestor = scope.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (structured.get(ancestor)?.currency) return;
      }
    }
    const price = structuredMatch(scope);
    if (price) {
      if (price.match.currency !== "cny") yield price;
      return;
    }
    yield* visitChildren(scope);
    yield* readRun();
  }

  function annotateScope(scope, limit) {
    const { rates, rateDate } = rateSnapshot;
    const placements = [];
    for (const { node, offset, match, elements } of readScope(scope, { yen, decimal, dollar, sharedCurrency })) {
      if (!elements.every(isVisiblePrice)) continue;
      const value = convert.toCny(match.amount, match.currency, rates);
      if (value == null) continue;
      placements.push({ node, offset, value, currency: match.currency });
      if (placements.length === limit) break;
    }
    if (!placements.length) return 0;

    const marks = [];
    const splits = [];
    annotations.set(scope, { marks, splits });
    // Insert right to left so splitting a text node cannot invalidate another offset.
    for (const { node, offset, value, currency } of placements.reverse()) {
      if (offset != null && offset < node.length) {
        const tail = node.splitText(offset);
        splits.push({ node, tail, prefix: node.nodeValue });
      }
      const mark = createMark(convert.formatCny(value), currency, convert.toCny(1, currency, rates), rateDate);
      if (node === scope) {
        scope.append(mark);
      } else {
        let anchor = node;
        while (!anchor.nextSibling && anchor.parentNode !== scope) anchor = anchor.parentNode;
        anchor.after(mark);
      }
      marks.push(mark);
    }
    return marks.length;
  }

  function createMark(text, currency, unitRate, rateDate) {
    const mark = document.createElement("span");
    mark.dataset.cny = "";
    mark.style.cssText = "color:#0a7a32 !important;font-weight:600;margin-inline-start:.25em;white-space:nowrap;unicode-bidi:isolate";
    mark.textContent = text;
    const code = currency.toUpperCase();
    const details = [`识别币种 ${code}`];
    if (unitRate != null) details.push(`参考汇率 1 ${code} ≈ ¥${rateFormat.format(unitRate)}`);
    details.push(`汇率日期 ${rateDate ?? "未知"}`);
    mark.title = details.join("\n");
    mark.setAttribute("aria-description", details.join("。"));
    markNodes.add(mark);
    return mark;
  }

  function clearScope(scope) {
    const { marks, splits } = annotations.get(scope);
    annotations.delete(scope);
    for (const mark of marks) mark.remove();
    // Restore the original text node unless the page already rewrote it.
    for (const { node, tail, prefix } of splits.reverse()) {
      if (node.nextSibling !== tail) continue;
      if (node.nodeValue === prefix) node.nodeValue += tail.nodeValue;
      tail.remove();
    }
  }

  function clearMarks() {
    for (const scope of annotations.keys()) clearScope(scope);
  }

  function countMarks() {
    let count = 0;
    for (const { marks } of annotations.values()) {
      for (const mark of marks) if (mark.isConnected) count += 1;
    }
    return count;
  }

  function report() {
    const count = countMarks();
    const state = enabled ? count : null;
    if (state === reportedState) return;
    reportedState = state;
    chrome.runtime.sendMessage({ type: "cny-state", on: enabled, count }).catch(() => {
      if (reportedState === state) reportedState = undefined;
    });
  }
})();
