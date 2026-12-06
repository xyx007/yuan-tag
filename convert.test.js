import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const source = readFileSync(new URL("./convert.js", import.meta.url), "utf8");
const { findAmounts, readPriceWithCurrency, toCny, formatCny, pageYen, pageDollar, pageSharedCurrency, pageDecimal } =
  runInContext(source, createContext());

function amounts(text, yen = "jpy") {
  return Array.from(findAmounts(text, yen), ({ currency, amount }) => ({ currency, amount }));
}

test("recognizes common currency labels and preserves the original text ranges", () => {
  const price = "Price: $12.99.";
  const [dollar] = findAmounts(price, "jpy");
  assert.equal(price.slice(dollar.start, dollar.end), "$12.99");
  assert.equal(dollar.currency, "usd");
  assert.equal(dollar.amount, 12.99);

  for (const [text, currency, amount] of [
    ["1,980円", "jpy", 1980],
    ["¥1,980", "jpy", 1980],
    ["JP¥1,300", "jpy", 1300],
    ["立省 JP¥260", "jpy", 260],
    ["JP¥1,560 /年", "jpy", 1560],
    ["￥１，９８０", "jpy", 1980],
    ["100美元", "usd", 100],
    ["美元 100", "usd", 100],
    ["US$12.99", "usd", 12.99],
    ["USD 1,234.50", "usd", 1234.5],
    ["1,234.50 USD", "usd", 1234.5],
    ["$12.99 USD", "usd", 12.99],
    ["€1.234,56", "eur", 1234.56],
    ["HK$50", "hkd", 50],
    ["NT$200", "twd", 200],
    ["A$10", "aud", 10],
    ["100ドル", "usd", 100],
  ]) {
    assert.deepEqual(amounts(text), [{ currency, amount }], text);
  }
  assert.deepEqual(amounts("JP¥1,300", "cny"), [{ currency: "jpy", amount: 1300 }]);

  const both = "$12.99（1,980円）";
  assert.deepEqual(
    Array.from(findAmounts(both, "jpy"), (hit) => both.slice(hit.start, hit.end)),
    ["$12.99", "1,980円"],
  );
});

test("ignores plain numbers and amounts already in renminbi", () => {
  for (const text of ["CN¥100", "1234", "100元", "人民币100", "CNY 88"]) {
    assert.deepEqual(amounts(text), [], text);
  }
  assert.deepEqual(amounts("￥100", "cny"), []);
  assert.deepEqual(amounts("¥100", "cny"), []);
});

test("converts with valid rates and formats amounts in yuan", () => {
  assert.equal(toCny(10, "usd", { usd: 0.14 }), 10 / 0.14);
  assert.equal(toCny(10, "USD", { usd: 0.14 }), 10 / 0.14);
  assert.equal(toCny(10, "eur", { usd: 0.14 }), null);
  assert.equal(toCny(10, "usd", { usd: 0 }), null);
  assert.equal(toCny(Number.POSITIVE_INFINITY, "usd", { usd: 0.14 }), null);

  assert.equal(formatCny(93), "≈ ¥93.00");
  assert.equal(formatCny(1234.5), "≈ ¥1,234.50");
  assert.equal(formatCny(10 / 0.14), "≈ ¥71.43");
});

test("distinguishes yuan from yen using the page language and host", () => {
  assert.equal(pageYen("ja-JP", "example.com"), "jpy");
  assert.equal(pageYen("en", "www.amazon.co.jp"), "jpy");
  assert.equal(pageYen("en", "example.com"), "jpy");
  assert.equal(pageYen("zh-CN", "example.com"), "cny");
  assert.equal(pageYen("zh-Hant", "example.com"), "cny");
  assert.equal(pageYen("en", "shop.example.cn"), "cny");
  assert.equal(pageYen("", "foo.hk"), "cny");
  assert.equal(pageYen("", ""), "jpy");
});

test("explicit currencies override ambiguous symbols and include the label in the match", () => {
  const text = "$10 CAD / $20AUD / ¥100 CNY / CAD$30 / HKD $40 / CNY ¥50";
  assert.deepEqual(Array.from(findAmounts(text), ({ start, end, currency, amount }) => (
    [text.slice(start, end), currency, amount]
  )), [["$10 CAD", "cad", 10], ["$20AUD", "aud", 20], ["CAD$30", "cad", 30], ["HKD $40", "hkd", 40]]);
  assert.deepEqual(amounts("USD 100 EUR 200"), [{ currency: "usd", amount: 100 }, { currency: "eur", amount: 200 }]);
  assert.deepEqual(amounts("$10 CAD$20"), [{ currency: "usd", amount: 10 }, { currency: "cad", amount: 20 }]);
  assert.deepEqual(amounts("hk$100"), [{ currency: "hkd", amount: 100 }]);
});

test("explicit renminbi labels are skipped in a mixed-currency price list", () => {
  const text = "CN ¥100 / CN￥88 / ¥120 人民幣 / 人民幣 ¥45 / ￥150 CN¥ / CNY ¥200 / RMB 300 / 400元 / JP¥1,000 / 2,000円 / USD 10";
  assert.deepEqual(amounts(text), [
    { currency: "jpy", amount: 1000 }, { currency: "jpy", amount: 2000 }, { currency: "usd", amount: 10 },
  ]);
});

test("website currency declarations distinguish yuan and yen for an unqualified symbol", () => {
  assert.equal(pageYen("en", "store.example", ["CNY"], ["JPY"]), "cny");
  assert.equal(pageYen("ja-JP", "store.example", [], ["CNY", "RMB"]), "cny");
  assert.equal(pageYen("zh-CN", "store.example", ["JPY"]), "jpy");
  assert.equal(pageYen("zh-CN", "store.example", ["CNY", "JPY"]), "cny");
});

test("site currency declarations take priority over exact regional domain suffixes", () => {
  assert.equal(pageDollar("shop.com.tw"), "twd");
  assert.equal(pageDollar("SHOP.COM.HK."), "hkd");
  assert.equal(pageDollar("shop.com.hk.example.com"), "usd");
  assert.equal(pageDollar("shop.com.tw", [" usd "]), "usd");
  assert.equal(pageDollar("shop.com", ["hkd"], ["TWD"]), "hkd");
  assert.equal(pageDollar("shop.com", ["NTD", "TWD"]), "twd");
  assert.equal(pageDollar("shop.com.hk", ["USD", "HKD"]), null);
  assert.equal(pageDollar("shop.com.hk", ["EUR"]), null);
});

test("shared labels use declarations, domain regions, then the page language", () => {
  const cases = [
    ["1 250,50 kr", "sv-SE", "store.se", [], "sek", 1250.50],
    ["kr 1 250,50", "en", "store.no", [], "nok", 1250.50],
    ["kr. 1.250,50", "da-DK", "store.example", [], "dkk", 1250.50],
    ["1 250 kr", "is-IS", "store.is", [], "isk", 1250],
    ["Rs. 1,25,000", "en", "store.co.in", [], "inr", 125000],
    ["₨1,250", "en", "store.pk", [], "pkr", 1250],
    ["1,250 Rs.", "en-LK", "store.example", [], "lkr", 1250],
    ["Rs 1,25,000", "ne-NP", "store.com.np", [], "npr", 125000],
    ["Rs 250", "en", "store.mu", [], "mur", 250],
    ["Rs 250", "en", "store.sc", [], "scr", 250],
    ["1 250 kr", "sv-SE", "store.se", [[" nok "]], "nok", 1250],
    ["Rs 250", "en-IN", "store.in", [[], ["PKR"]], "pkr", 250],
  ];
  for (const [text, lang, host, declarations, currency, amount] of cases) {
    const shared = pageSharedCurrency(lang, host, ...declarations);
    const [match] = findAmounts(text, "cny", pageDecimal(lang), "usd", shared);
    assert.equal(shared, currency, text);
    assert.equal(match?.currency, currency, text);
    assert.equal(match.amount, amount, text);
    assert.equal(text.slice(match.start, match.end), text);
  }
});

test("labels stay unresolved with conflicting, missing or incompatible currency hints", () => {
  for (const shared of [
    pageSharedCurrency("sv-SE", "store.se", ["SEK", "NOK"]),
    pageSharedCurrency("en", "store.se.example.com"),
    pageSharedCurrency("sv-SE", "store.se", ["USD"]),
    pageSharedCurrency("not_a_locale", "store.example"),
  ]) {
    assert.equal(shared, null);
    assert.equal(findAmounts("100 kr / Rs 250", "cny", ".", "usd", shared).length, 0);
  }
  assert.equal(findAmounts("100 kr", "cny", ".", "usd", "inr").length, 0);
  assert.equal(findAmounts("Rs 250", "cny", ".", "usd", "sek").length, 0);
});

test("explicit codes next to shared labels override the site currency", () => {
  for (const [text, shared, currency] of [
    ["NOK kr 1200", "sek", "nok"], ["NOK 1200 kr", "sek", "nok"], ["1200 kr NOK", "sek", "nok"],
    ["kr 1200 SEK", "nok", "sek"], ["1200 SEK", null, "sek"],
    ["PKR Rs. 1200", "inr", "pkr"], ["PKR 1200 Rs.", "inr", "pkr"], ["1200 Rs. PKR", "inr", "pkr"],
    ["Rs. 1200 INR", "pkr", "inr"], ["₨1200 INR", null, "inr"],
  ]) {
    const matches = findAmounts(text, "cny", ".", "usd", shared);
    assert.equal(matches.length, 1, text);
    assert.equal(matches[0].currency, currency, text);
    assert.equal(matches[0].amount, 1200, text);
    assert.equal(text.slice(matches[0].start, matches[0].end), text);
  }
  const neighboring = findAmounts("1200 kr NOK 500", "cny", ".", "usd", "sek");
  assert.deepEqual(Array.from(neighboring, ({ currency, amount }) => [currency, amount]), [["sek", 1200], ["nok", 500]]);
});

test("explicit price currencies override the site's bare dollar currency", () => {
  const text = "$1,200 / USD $1,200 / $1,200 USD / US$1,200 / 美元 $1,200 / HK$1,200 / $1,200 NZD";
  for (const currency of ["twd", "hkd"]) {
    assert.deepEqual(Array.from(findAmounts(text, "cny", ".", currency), ({ start, end, currency }) => (
      [text.slice(start, end), currency]
    )), [
      ["$1,200", currency], ["USD $1,200", "usd"], ["$1,200 USD", "usd"], ["US$1,200", "usd"],
      ["美元 $1,200", "usd"], ["HK$1,200", "hkd"], ["$1,200 NZD", "nzd"],
    ]);
  }
  assert.deepEqual(Array.from(findAmounts("$1,200 / USD $1,200", "cny", ".", null), (price) => price.currency), ["usd"]);
});

test("only dollar signs without a currency label mark a price as bare dollars", () => {
  const source = "$1,200 / ＄200 / USD $600 / $1,200 USD / HK$500 / NT$200 / €20";
  const bare = Array.from(findAmounts(source), ({ start, end, bareDollar }) => (
    bareDollar ? source.slice(start, end) : null
  )).filter(Boolean);
  assert.deepEqual(bare, ["$1,200", "＄200"]);
});

test("Latin American currencies can be declared for bare dollars without overriding price labels", () => {
  assert.equal(pageDollar("shop.example", ["CLP"]), "clp");
  assert.equal(pageDollar("shop.example", ["ARS", "USD"]), null);

  const text = "$1,200 / AR$200 / COL$300 / $U800 / USD $600 / $500 BRL";
  assert.deepEqual(Array.from(findAmounts(text, "cny", ".", "clp"), ({ currency, amount, bareDollar }) => (
    [currency, amount, bareDollar]
  )), [
    ["clp", 1200, true], ["ars", 200, false], ["cop", 300, false],
    ["uyu", 800, false], ["usd", 600, false], ["brl", 500, false],
  ]);
});

test("reads grouped and signed prices with their full original text", () => {
  for (const [text, currency, amount] of [
    ["€1\u202f234,56", "eur", 1234.56],
    ["1\u00a0234,56 EUR", "eur", 1234.56],
    ["−$10", "usd", -10],
    ["$-10", "usd", -10],
    ["- 10 USD", "usd", -10],
  ]) {
    const [hit] = findAmounts(text);
    assert.equal(text.slice(hit.start, hit.end), text);
    assert.equal(hit.currency, currency);
    assert.equal(hit.amount, amount);
  }
  assert.equal(findAmounts("€1.234", "jpy", pageDecimal("de-DE"))[0].amount, 1234);
  assert.equal(formatCny(-93), "≈ −¥93.00");
});

test("reads up to six decimal places and leaves the billing unit outside the match", () => {
  for (const [text, locale, price, currency, amount] of [
    ["$0.000001/1K tokens", "en", "$0.000001", "usd", 0.000001],
    ["USD 1,234.12345", "en", "USD 1,234.12345", "usd", 1234.12345],
    ["1.234,123456 EUR", "de-DE", "1.234,123456 EUR", "eur", 1234.123456],
  ]) {
    const matches = findAmounts(text, "jpy", pageDecimal(locale));
    assert.deepEqual(Array.from(matches, (match) => ({
      price: text.slice(match.start, match.end), currency: match.currency, amount: match.amount,
    })), [{ price, currency, amount }]);
  }
});

test("rejects malformed or out-of-range tokens instead of converting a partial price", () => {
  for (const text of ["$0.0000001/1K tokens", "0.0000001 USD", "$12..99", "$1,234e5", "$123abc", "10000,000,000,000円"]) {
    assert.deepEqual(amounts(text), [], text);
  }
});

test("recognizes Turkish, Indian, Hong Kong and Taiwan prices in common local formats", () => {
  for (const [text, locale, currency, amount] of [
    ["₺1.299,90", "tr-TR", "try", 1299.90],
    ["1.299 TL", "tr-TR", "try", 1299],
    ["1.299,90 ₺", "tr-TR", "try", 1299.90],
    ["TRY 1,299.90", "zh-CN", "try", 1299.90],
    ["80 土耳其里拉", "zh-CN", "try", 80],
    ["₹1,23,456.78", "en-IN", "inr", 123456.78],
    ["१२,३४५.६७ ₹", "hi-IN", "inr", 12345.67],
    ["inr 999", "en-IN", "inr", 999],
    ["100印度盧比", "zh-TW", "inr", 100],
    ["HK＄500", "zh-HK", "hkd", 500],
    ["500 港元", "zh-HK", "hkd", 500],
    ["hkd 500", "zh-HK", "hkd", 500],
    ["NT$1,200", "zh-TW", "twd", 1200],
    ["TWD 1,200", "zh-TW", "twd", 1200],
    ["NTD 1,200", "zh-TW", "twd", 1200],
    ["1,200 新臺幣", "zh-TW", "twd", 1200],
  ]) {
    const matches = findAmounts(text, "cny", pageDecimal(locale));
    assert.equal(matches.length, 1, text);
    const [match] = matches;
    assert.equal(match.currency, currency, text);
    assert.equal(match.amount, amount, text);
    assert.equal(text.slice(match.start, match.end), text);
  }
});

test("Bolivian, Indonesian, Iraqi and Egyptian prices preserve local formats and offsets", () => {
  const cases = [
    ["Bs. 1.250,50", "es-BO", "store.example", "bob", 1250.5],
    ["Bs1.250", "en", "store.bo", "bob", 1250],
    ["1,250.50 BOB", "en", "store.example", "bob", 1250.5],
    ["Rp. 150.000", "en", "store.example", "idr", 150000],
    ["Rp5.010,35", "id-ID", "store.example", "idr", 5010.35],
    ["IDR 149.000", "zh-CN", "store.example", "idr", 149000],
    ["١٢٣٬٤٥٧ د.ع.", "ar-IQ", "store.example", "iqd", 123457],
    ["IQD 12.345", "en", "store.example", "iqd", 12.345],
    ["٢٥٬٠٠٠ دينار عراقي", "ar-IQ", "store.example", "iqd", 25000],
    ["١٢٣٬٤٥٦٫٧٨ ج.م", "ar-EG", "store.example", "egp", 123456.78],
    ["EGP 123.45", "en", "store.example", "egp", 123.45],
    ["E£250", "en", "store.example", "egp", 250],
    ["LE 250", "en", "store.eg", "egp", 250],
    ["£250", "ar-EG", "store.example", "egp", 250],
  ];
  for (const [text, lang, host, currency, amount] of cases) {
    const shared = pageSharedCurrency(lang, host);
    const matches = findAmounts(text, "cny", pageDecimal(lang), "usd", shared);
    assert.equal(matches.length, 1, text);
    const [match] = matches;
    assert.equal(match.currency, currency, text);
    assert.equal(match.amount, amount, text);
    assert.equal(text.slice(match.start, match.end), text);
  }
});

test("shared Bs and pound symbols respect site context and explicit currency codes", () => {
  const bolivia = pageSharedCurrency("en", "store.example", ["BOB"]);
  assert.equal(bolivia, "bob");
  assert.equal(pageSharedCurrency("es-VE", "store.example"), "ves");
  assert.equal(pageSharedCurrency("es", "store.example"), null);
  assert.deepEqual(amounts("Bs 125"), []);
  assert.equal(findAmounts("125 Bs VES", "jpy", ".", "usd", bolivia)[0]?.currency, "ves");

  const egypt = pageSharedCurrency("en", "store.example", ["EGP"]);
  assert.equal(egypt, "egp");
  assert.equal(pageSharedCurrency("ar", "store.example"), null);
  assert.deepEqual(amounts("£125"), [{ currency: "gbp", amount: 125 }]);
  assert.deepEqual(amounts("Le 25 juin"), []);
  assert.equal(findAmounts("GBP 125 £", "jpy", ".", "usd", egypt)[0]?.currency, "gbp");
});

test("currency aliases leave unrelated copy and malformed amounts alone", () => {
  for (const text of ["Try 30 days free", "30 tries", "Rs. 100", "USD 1,23,456.78", "₹1,234,56.78", "pen 25", "800 kr", "200 ft", "CHF 1’23.50", "Bob 40", "ves 100 resultados"]) {
    assert.deepEqual(amounts(text), [], text);
  }
  const price = "€50 try it now";
  const [match] = findAmounts(price);
  assert.equal(match.currency, "eur");
  assert.equal(price.slice(match.start, match.end), "€50");
  assert.deepEqual(amounts("$10 / 20 items / ₺ 30"), [
    { currency: "usd", amount: 10 },
    { currency: "try", amount: 30 },
  ]);
});

test("all 30 added currencies work as explicit codes before and after the price", () => {
  const codes = (
    "VND IDR PHP MYR PKR BDT CHF SEK NOK DKK ISK PLN CZK HUF RON RUB ILS ZAR " +
    "AED SAR KWD QAR BHD OMR BRL ARS CLP COP PEN UYU"
  ).split(" ");
  for (const code of codes) {
    assert.deepEqual(amounts(`${code} 1,234.56 / 1,234.56 ${code}`), [
      { currency: code.toLowerCase(), amount: 1234.56 },
      { currency: code.toLowerCase(), amount: 1234.56 },
    ], code);
  }
});

test("recognizes the additional explicit pricing currencies with an adjacent currency label", () => {
  const codes = "TZS DZD UAH UZS AZN JOD XOF XAF NGN GEL CRC KZT GHS MAD RSD PYG KES".split(" ");
  for (const code of codes) {
    const text = `${code}\u00a012,500${code}`;
    assert.deepEqual(amounts(text), [{ currency: code.toLowerCase(), amount: 12500 }], text);
  }
});

test("browser-provided standard currencies can be recognized and use rates as they become available", () => {
  for (const code of ["GIP", "MDL", "ZMW"]) {
    assert.ok(Intl.supportedValuesOf("currency").includes(code));
    const [amount] = amounts(`${code} 20`);
    assert.deepEqual(amount, { currency: code.toLowerCase(), amount: 20 });
    assert.equal(toCny(amount.amount, amount.currency, {}), null);
    assert.equal(toCny(amount.amount, amount.currency, { [amount.currency]: 2 }), 10);
  }
  for (const text of ["ZZZ 20", "Top 10 plans", "all 10 plans", "€20USD"]) {
    assert.deepEqual(amounts(text), [], text);
  }
  assert.equal(readPriceWithCurrency("￦7,500", "krw", "."), 7500);
});

test("recognizes local prices and adjacent codes from comparison tables", () => {
  for (const [text, currency, amount] of [
    ["Rp 75ribuIDR", "idr", 75000],
    ["1,5 ribu IDR", "idr", 1500],
    ["4,99 USDUSD", "usd", 4.99],
    ["132.000đVND", "vnd", 132000],
    ["F\u202fCFA\u00a03,100XOF", "xof", 3100],
    ["FCFA\u00a03,100XAF", "xaf", 3100],
    ["4,99 €EUR", "eur", 4.99],
    ["26,99 leiRON", "ron", 26.99],
    ["₦ 7,700.00NGN", "ngn", 7700],
    ["23,99 złPLN", "pln", 23.99],
    ["R104.99ZAR", "zar", 104.99],
    ["149,99 KčCZK", "czk", 149.99],
  ]) {
    const [hit] = findAmounts(text, "cny");
    assert.deepEqual(amounts(text, "cny"), [{ currency, amount }], text);
    assert.equal(text.slice(hit.start, hit.end), text);
  }
  for (const text of ["FCFA 3,100", "R104.99", "USD 75ribu", "4,99 €USD"]) {
    assert.deepEqual(amounts(text), [], text);
  }
});

test("localized prices preserve the correct amount and original text offsets", () => {
  for (const [text, locale, currency, amount] of [
    ["R$\u00a01.234,50", "pt-BR", "brl", 1234.50],
    ["Rp 1.500.000", "id-ID", "idr", 1500000],
    ["₱1,234.50", "fil-PH", "php", 1234.50],
    ["1.250.000\u00a0₫", "vi-VN", "vnd", 1250000],
    ["RM 1,234.50", "ms-MY", "myr", 1234.50],
    ["১২,৩৪,৫৬৭.৮৯৳", "bn-BD", "bdt", 1234567.89],
    ["CHF 1’234.50", "de-CH", "chf", 1234.50],
    ["1'234.50 CHF", "de-CH", "chf", 1234.50],
    ["1 234,50 zł", "pl-PL", "pln", 1234.50],
    ["1 234,50 Kč", "cs-CZ", "czk", 1234.50],
    ["1 234,50 ₽", "ru-RU", "rub", 1234.50],
    ["1,234.50\u00a0\u200f₪", "he-IL", "ils", 1234.50],
    ["1,234.50 د.إ.", "ar-AE", "aed", 1234.50],
    ["١٬٢٣٤٫٥٠ ر.س.", "ar-SA", "sar", 1234.50],
    ["١٢٫٣٧٥ د.ك.", "ar-KW", "kwd", 12.375],
    ["-\u200f١٢٫٣٧٥ ر.ع.", "ar-OM", "omr", -12.375],
    ["AED ۱٬۲۳۴٫۵۰", "fa", "aed", 1234.50],
    ["S/ 1,234.50", "es-PE", "pen", 1234.50],
    ["2,500 €", "en", "eur", 2500],
  ]) {
    const matches = findAmounts(text, "cny", pageDecimal(locale));
    assert.equal(matches.length, 1, text);
    const [match] = matches;
    assert.equal(match.currency, currency, text);
    assert.equal(match.amount, amount, text);
    assert.equal(text.slice(match.start, match.end), text);
  }
});
