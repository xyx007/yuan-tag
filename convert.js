// 汇率表的含义是 1 人民币等于多少外币，换算要除以汇率。
// 裸 ¥/￥ 先看页面币种声明，再根据语言或域名判断。
globalThis.CnyConvert = (() => {
  const NUMBER = String.raw`(?:[+-]\s*)?\d+(?:[.,' ]\d+)*`;
  const NUMBER_END = String.raw`(?!\d|[.,']+\d| \d)`;
  const GROUPED_INTEGER = /^\d{1,3}([.,' ])\d{3}(?:\1\d{3})*$/;
  const SOUTH_ASIAN_GROUPED_INTEGER = /^\d{1,2}(?:,\d{2})+,\d{3}$/;
  const SOUTH_ASIAN_GROUPING = new Set(["inr", "bdt", "pkr", "npr"]);
  // Local price formatting can use a period for thousands on translated pages.
  const PERIOD_GROUPING = new Set(["bob", "idr", "ves", "vnd"]);
  const LATIN_OR_CYRILLIC = String.raw`\p{Script=Latin}\p{Script=Cyrillic}`;

  const CODES = new Set(Intl.supportedValuesOf("currency"));
  const CODE_ALIASES = { NTD: "twd", TL: "try", CNY: null, RMB: null };
  const DECLARATION_ALIASES = { NTD: "twd", RMB: "cny" };
  // Case-sensitive labels avoid matching ordinary words such as "try 30 days".
  const CASE_SENSITIVE = new Set(["TRY", "PEN", "COP", "RON", "BOB", "VES", "GEL", "MAD", "ALL", "BAM", "CUP", "SOS", "TOP", "S/", "LE", "R"]);

  const dollarCurrencies = Object.freeze(["usd", "twd", "hkd", "aud", "cad", "sgd", "nzd", "mxn", "brl", "ars", "clp", "cop", "uyu"]);
  const SHARED_LABELS = {
    KR: "kr", "KR.": "kr", RS: "rs", "RS.": "rs", "₨": "rs", BS: "bs", "BS.": "bs",
    "£": "pound", LE: "pound", "جنيه": "pound", "دينار": "dinar",
    R: "rand", LEI: "lei", FCFA: "cfa", "F CFA": "cfa",
  };
  const SHARED_CURRENCIES = {
    kr: new Set(["sek", "nok", "dkk", "isk"]),
    rs: new Set(["inr", "pkr", "lkr", "npr", "mur", "scr"]),
    bs: new Set(["bob", "ves"]),
    pound: new Set(["egp"]),
    dinar: new Set(["iqd"]),
    rand: new Set(["zar"]),
    lei: new Set(["ron"]),
    cfa: new Set(["xaf", "xof"]),
  };
  const REGIONAL_CURRENCIES = new Map(Object.entries({
    se: "sek", no: "nok", dk: "dkk", is: "isk", in: "inr", pk: "pkr", lk: "lkr", np: "npr", mu: "mur", sc: "scr",
    bo: "bob", ve: "ves", eg: "egp", iq: "iqd",
  }));
  const SYMBOLS = {
    US$: "usd",
    HK$: "hkd",
    NT$: "twd",
    A$: "aud",
    AU$: "aud",
    C$: "cad",
    CA$: "cad",
    S$: "sgd",
    SG$: "sgd",
    NZ$: "nzd",
    MX$: "mxn",
    R$: "brl",
    AR$: "ars",
    CL$: "clp",
    COL$: "cop",
    $U: "uyu",
    RP: "idr",
    "RP.": "idr",
    RUPIAH: "idr",
    "BS.S": "ves",
    RM: "myr",
    "S/": "pen",
    "€": "eur",
    "E£": "egp",
    "£E": "egp",
    "L.E.": "egp",
    "L.E": "egp",
    "₩": "krw",
    "฿": "thb",
    "₺": "try",
    "₹": "inr",
    "₫": "vnd",
    "₱": "php",
    "৳": "bdt",
    "₽": "rub",
    "₪": "ils",
    "₦": "ngn",
    "ZŁ": "pln",
    "KČ": "czk",
    "د.إ.": "aed",
    "د.إ": "aed",
    "ر.س.": "sar",
    "ر.س": "sar",
    "د.ك.": "kwd",
    "د.ك": "kwd",
    "ر.ق.": "qar",
    "ر.ق": "qar",
    "د.ب.": "bhd",
    "د.ب": "bhd",
    "ر.ع.": "omr",
    "ر.ع": "omr",
    "د.ع.": "iqd",
    "د.ع": "iqd",
    "دينار عراقي": "iqd",
    "ج.م.": "egp",
    "ج.م": "egp",
    "جنيه مصري": "egp",
  };

  const HAN_WORDS = {
    美元: "usd",
    美金: "usd",
    日元: "jpy",
    欧元: "eur",
    英镑: "gbp",
    港币: "hkd",
    港幣: "hkd",
    港元: "hkd",
    新台币: "twd",
    新台幣: "twd",
    新臺幣: "twd",
    台币: "twd",
    台幣: "twd",
    臺幣: "twd",
    韩元: "krw",
    韓元: "krw",
    泰铢: "thb",
    泰銖: "thb",
    土耳其里拉: "try",
    印度卢比: "inr",
    印度盧比: "inr",
    越南盾: "vnd",
    印尼盾: "idr",
    印尼卢比: "idr",
    印尼盧比: "idr",
    菲律宾比索: "php",
    菲律賓披索: "php",
    马来西亚林吉特: "myr",
    马币: "myr",
    馬幣: "myr",
    瑞士法郎: "chf",
    瑞典克朗: "sek",
    挪威克朗: "nok",
    丹麦克朗: "dkk",
    波兰兹罗提: "pln",
    俄罗斯卢布: "rub",
    阿联酋迪拉姆: "aed",
    沙特里亚尔: "sar",
    巴西雷亚尔: "brl",
    墨西哥比索: "mxn",
    玻利维亚诺: "bob",
    玻利維亞諾: "bob",
    伊拉克第纳尔: "iqd",
    伊拉克第納爾: "iqd",
    埃及镑: "egp",
    埃及鎊: "egp",
    人民币: null,
    人民幣: null,
  };
  const OTHER_SUFFIXES = {
    ドル: "usd",
    円: "jpy",
    ユーロ: "eur",
    ポンド: "gbp",
    ウォン: "krw",
    Đ: "vnd",
    元: null,
  };
  const LABELS = { ...CODE_ALIASES, ...HAN_WORDS, ...OTHER_SUFFIXES, ...SYMBOLS };

  const SYMBOL_ALIASES = alternatives(Object.keys(SYMBOLS));
  const SHARED = alternatives(Object.keys(SHARED_LABELS));
  const YEN_WITH_COUNTRY = String.raw`(?:[Jj][Pp]|[Cc][Nn])\s*[¥￥]`;
  const SYMBOL = String.raw`${SYMBOL_ALIASES}|${SHARED}|${YEN_WITH_COUNTRY}|[$¥￥]`;
  const CODE = alternatives([...new Set([...CODES, ...Object.keys(CODE_ALIASES)])]);
  const HAN = alternatives(Object.keys(HAN_WORDS));
  const SUFFIX = String.raw`${CODE}|${HAN}|${alternatives(Object.keys(OTHER_SUFFIXES))}|(?:${SYMBOL_ALIASES}|${SHARED}|${YEN_WITH_COUNTRY})(?!\s*${NUMBER})`;
  const NEXT_PRICE = String.raw`\s+${NUMBER}|\s*(?:[+-]\s*)?(?:${SYMBOL})\s*${NUMBER}`;
  const RIBU = alternatives(["RIBU"]);
  const PRICE_WITH_KNOWN_CURRENCY = new RegExp([
    String.raw`^(?<leadSign>[+-]\s*)?(?:(?<prefix>${SYMBOL}|${CODE}|${HAN})\s*)?`,
    String.raw`(?<number>${NUMBER})(?:\s*(?<ribu>${RIBU}))?(?:\s*(?<suffix>${SUFFIX}))?$`,
  ].join(""), "u");
  const PATTERN = [
    String.raw`(?:(?<!\d)(?<leadSign>[+-])\s*)?`,
    String.raw`(?:(?<qualified>(?<![${LATIN_OR_CYRILLIC}])(?:${CODE})|${HAN})\s*(?<qualifiedSign>[+-]\s*)?(?:${SYMBOL})|`,
    String.raw`(?<![${LATIN_OR_CYRILLIC}])(?<symbol>${SYMBOL}|${CODE})|(?<word>${HAN}))`,
    String.raw`\s*(?<prefixNumber>${NUMBER})${NUMBER_END}(?:\s*(?<prefixRibu>${RIBU}))?`,
    // Leave a currency prefix followed by a second amount for the next match.
    String.raw`(?:\s*${suffixPattern("trailing", "trailingCode")}(?![${LATIN_OR_CYRILLIC}\d]|${NEXT_PRICE}))?(?![${LATIN_OR_CYRILLIC}])`,
    String.raw`|(?<![${LATIN_OR_CYRILLIC}\d+.,'-])(?<!\d )(?<suffixNumber>${NUMBER})${NUMBER_END}(?:\s*(?<suffixRibu>${RIBU}))?\s*${suffixPattern("suffix", "suffixCode")}(?![${LATIN_OR_CYRILLIC}\d])`,
  ].join("");

  function suffixPattern(labelGroup, codeGroup) {
    return String.raw`(?<${labelGroup}>${SUFFIX})(?:\s*(?<${codeGroup}>${CODE})(?!${NEXT_PRICE}))?`;
  }

  function alternatives(labels) {
    return labels.sort((a, b) => b.length - a.length).map((label) => {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (CASE_SENSITIVE.has(label)) return escaped;
      return escaped.replace(/\p{L}/gu, (letter) => {
        const upper = letter.toUpperCase();
        const lower = letter.toLowerCase();
        return upper !== lower && upper.length === 1 && lower.length === 1 ? `[${upper}${lower}]` : letter;
      });
    }).join("|");
  }

  function pageYen(lang, host, ...declarations) {
    const currency = declaredCurrency(declarations);
    if (currency === "cny" || currency === "jpy") return currency;
    const language = String(lang || "").toLowerCase();
    const hostname = String(host || "").toLowerCase();
    if (language.startsWith("zh") || hostname.endsWith(".cn") || hostname.endsWith(".hk")) return "cny";
    return "jpy";
  }

  function declaredCurrency(declarations) {
    // Use the first applicable source, leaving conflicting declarations unresolved.
    for (const values of declarations) {
      const currencies = new Set();
      for (const value of values) {
        const code = typeof value === "string" ? value.trim().toUpperCase() : "";
        if (/^[A-Z]{3}$/.test(code)) currencies.add(DECLARATION_ALIASES[code] ?? code.toLowerCase());
      }
      if (currencies.size) return currencies.size === 1 ? [...currencies][0] : null;
    }
    return undefined;
  }

  function regionFromHost(host) {
    const labels = (host || "").toLowerCase().replace(/\.$/, "").split(".");
    return labels.length > 1 ? labels.at(-1) : undefined;
  }

  function pageDollar(host, ...declarations) {
    const currency = declaredCurrency(declarations);
    if (currency !== undefined) return dollarCurrencies.includes(currency) ? currency : null;
    const region = regionFromHost(host);
    if (region === "tw") return "twd";
    if (region === "hk") return "hkd";
    return "usd";
  }

  function pageSharedCurrency(lang, host, ...declarations) {
    const currency = declaredCurrency(declarations);
    if (currency !== undefined) {
      return Object.values(SHARED_CURRENCIES).some((family) => family.has(currency)) ? currency : null;
    }
    const regional = REGIONAL_CURRENCIES.get(regionFromHost(host));
    if (regional || !lang) return regional ?? null;
    try {
      const locale = new Intl.Locale(lang);
      const region = locale.maximize().region;
      const inferred = REGIONAL_CURRENCIES.get(region?.toLowerCase());
      // An Arabic language tag alone does not identify an Egyptian page.
      if (!locale.region && inferred === "egp") return null;
      return inferred ?? null;
    } catch {
      return null;
    }
  }

  function normalize(text) {
    return text.replace(/[，٬]/g, ",").replace(/[．٫]/g, ".").replaceAll("＄", "$").replaceAll("￦", "₩")
      .replace(/[’‘]/g, "'").replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/[\u00a0\u2009\u202f]/g, " ").replace(/[−－]/g, "-").replaceAll("＋", "+")
      .replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10))
      .replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
      .replace(/[০-৯]/g, (digit) => String(digit.charCodeAt(0) - 0x09e6))
      .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
  }

  function pageDecimal(lang) {
    try {
      const decimal = new Intl.NumberFormat(lang || "en").formatToParts(1.1).find((part) => part.type === "decimal")?.value;
      return decimal ? normalize(decimal) : ".";
    } catch {
      return ".";
    }
  }

  function siteDollarKey(host) {
    return `siteDollarCurrency:${host}`;
  }

  function isGroupedInteger(text, currency) {
    return GROUPED_INTEGER.test(text) || (SOUTH_ASIAN_GROUPING.has(currency) && SOUTH_ASIAN_GROUPED_INTEGER.test(text));
  }

  function parseNumber(raw, leadSign, decimal, currency) {
    if (leadSign && /^[+-]/.test(raw)) return null;
    const sign = leadSign || raw[0];
    let integer = raw.replace(/^[+-]\s*/, "");
    let fraction = "";
    const last = Math.max(integer.lastIndexOf(","), integer.lastIndexOf("."));
    if (last !== -1) {
      const separator = integer[last];
      const periodGrouping = separator === "." && PERIOD_GROUPING.has(currency);
      const grouped = isGroupedInteger(integer, currency) && (periodGrouping || separator !== decimal || integer.indexOf(separator) !== last);
      if (!grouped) {
        fraction = integer.slice(last + 1);
        integer = integer.slice(0, last);
        if (!/^\d{1,6}$/.test(fraction) || integer.includes(separator)) return null;
      }
    }
    if (!/^\d+$/.test(integer) && !isGroupedInteger(integer, currency)) return null;
    const digits = integer.replace(/[.,' ]/g, "");
    if (digits.length > 12) return null;
    const amount = Number(`${digits}.${fraction}`);
    return sign === "-" && amount !== 0 ? -amount : amount;
  }

  function parsePriceNumber(raw, leadSign, decimal, currency, ribu) {
    if (ribu && currency !== "idr") return null;
    const amount = parseNumber(raw, leadSign, decimal, currency);
    if (!ribu || amount == null) return amount;
    const scaled = amount * 1000;
    return Math.abs(scaled) < 1e12 ? scaled : null;
  }

  function readCurrencyCode(text) {
    const label = text.trim();
    const upper = label.toUpperCase();
    if (CASE_SENSITIVE.has(upper) && label !== upper) return undefined;
    if (Object.hasOwn(CODE_ALIASES, upper)) return CODE_ALIASES[upper] ?? "cny";
    return CODES.has(upper) ? upper.toLowerCase() : undefined;
  }

  function wordCode(word) {
    if (!word) return undefined;
    const upper = word.toUpperCase();
    if (/^(?:JP|CN)\s*[¥￥]$/.test(upper)) return upper.startsWith("JP") ? "jpy" : null;
    if (Object.hasOwn(LABELS, upper)) return LABELS[upper];
    return CODES.has(upper) ? upper.toLowerCase() : undefined;
  }

  function symbolCode(symbol, yen, dollar, sharedCurrency) {
    if (symbol === "$") return dollar;
    if (symbol === "¥" || symbol === "￥") return yen === "cny" ? null : "jpy";
    const family = SHARED_LABELS[symbol.toUpperCase()];
    if (SHARED_CURRENCIES[family]?.has(sharedCurrency)) return sharedCurrency;
    return symbol === "£" ? "gbp" : null;
  }

  function currencyMatchesLabel(label, currency) {
    const code = wordCode(label);
    if (code !== undefined) return (code ?? "cny") === currency;
    if (label === "$") return true;
    if (label === "¥" || label === "￥") return currency === "jpy" || currency === "cny";
    return symbolCode(label, "jpy", "usd", currency) === currency;
  }

  function readPriceWithCurrency(text, currency, decimal) {
    const groups = PRICE_WITH_KNOWN_CURRENCY.exec(normalize(text).trim())?.groups;
    if (!groups || [groups.prefix, groups.suffix].some((label) => label && !currencyMatchesLabel(label, currency))) return null;
    return parsePriceNumber(groups.number, groups.leadSign?.trim(), decimal, currency, groups.ribu);
  }

  function findAmounts(text, yen = "jpy", decimal = ".", dollar = "usd", sharedCurrency = null) {
    if (!text) return [];
    const source = normalize(text);
    const re = new RegExp(PATTERN, "gu");
    const found = [];
    for (let match = re.exec(source); match; match = re.exec(source)) {
      const groups = match.groups;
      if (groups.leadSign && groups.qualifiedSign) continue;
      const suffixLabel = groups.trailing ?? groups.suffix;
      const trailingCode = groups.trailingCode ?? groups.suffixCode;
      const suffix = trailingCode ?? suffixLabel;
      const prefix = groups.qualified ?? groups.word ?? groups.symbol;
      const bareDollar = !suffix && prefix === "$";
      const suffixCurrency = wordCode(suffix);
      const labelCurrency = wordCode(suffixLabel);
      if (trailingCode && labelCurrency !== undefined && labelCurrency !== suffixCurrency) continue;
      const prefixCurrency = wordCode(prefix);
      if (prefixCurrency !== undefined && suffixCurrency !== undefined && prefixCurrency !== suffixCurrency) continue;
      const explicit = suffixCurrency === undefined ? prefixCurrency : suffixCurrency;
      const code = explicit === undefined ? symbolCode(suffix ?? prefix, yen, dollar, sharedCurrency) : explicit;
      if (!code || code === "cny") continue;
      const sign = groups.leadSign ?? groups.qualifiedSign?.trim();
      const amount = parsePriceNumber(groups.prefixNumber ?? groups.suffixNumber, sign, decimal, code,
        groups.prefixRibu ?? groups.suffixRibu);
      if (amount == null) continue;
      found.push({ start: match.index, end: match.index + match[0].length, currency: code, amount, bareDollar });
    }
    return found;
  }

  function toCny(amount, currency, rates) {
    const rate = rates?.[String(currency).toLowerCase()];
    if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(amount)) return null;
    const cny = amount / rate;
    return Number.isFinite(cny) ? cny : null;
  }

  function formatCny(amount) {
    if (amount > 0 && amount < 0.01) return "< ¥0.01";
    if (amount < 0 && amount > -0.01) return "> −¥0.01";
    const body = amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return amount < 0 ? `≈ −¥${body.slice(1)}` : `≈ ¥${body}`;
  }

  return {
    findAmounts, readCurrencyCode, readPriceWithCurrency, toCny, formatCny,
    pageYen, pageDollar, pageSharedCurrency, pageDecimal, dollarCurrencies, siteDollarKey,
  };
})();
