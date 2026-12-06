import { actionIcon } from "./icons.js";
import { loadRates } from "./rates.js";
import { permissionHost, sitePermission, WEBSITE_ACCESS } from "./site-access.js";

const OFF_TITLE = "元价签 · YuanTag";
const ON_TITLE = "这个网站正在显示人民币";
const MAIN_FRAME = { frameId: 0 };
const SCRIPT_PREFIX = "cny-site-";
const CONTENT_FILES = ["convert.js", "watch.js"];
let siteChanges = Promise.resolve();
let websiteAccessRequest;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "rates") {
    loadRates(message.force === true && !sender.tab).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.type === "cny-toggle" && !sender.tab) {
    const { tabId, host, on } = message;
    if (!Number.isInteger(tabId) || permissionHost(sitePermission(host).origins[0]) !== host || typeof on !== "boolean") return undefined;
    // Start the request during the click gesture. The worker can finish even if the popup closes.
    const access = on ? requestWebsiteAccess() : Promise.resolve(true);
    const change = access.then((granted) => {
      if (!granted) return { permissionDenied: true };
      return queueChange(() => toggleSite({ tabId, host, on }));
    });
    change.then(sendResponse, () => sendResponse(null));
    return true;
  }
  const tabId = sender.tab?.id;
  if (message?.type === "cny-state" && tabId != null) {
    showState(tabId, message.on, message.count).catch(() => {});
  }
  return undefined;
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === "loading") showState(tabId, false).catch(() => {});
});

chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (origins?.length) queueChange(reconcileSites).catch(() => {});
});
chrome.runtime.onInstalled.addListener(reconcileAtStartup);
chrome.runtime.onStartup.addListener(reconcileAtStartup);

function reconcileAtStartup() {
  return queueChange(async () => {
    const { origins = [] } = await chrome.permissions.getAll();
    await reconcileSites(origins.map(permissionHost).filter(Boolean));
  }).catch(() => {});
}

function queueChange(update) {
  const change = siteChanges.then(update);
  siteChanges = change.catch(() => {});
  return change;
}

function requestWebsiteAccess() {
  // Chrome resolves without a dialog once the permission is granted.
  websiteAccessRequest ??= chrome.permissions.request(WEBSITE_ACCESS).finally(() => {
    websiteAccessRequest = undefined;
  });
  return websiteAccessRequest;
}

async function toggleSite({ tabId, host, on }) {
  if (on) return enableSite(host, tabId);
  const wasEnabled = (await enabledSites())[host] === true;
  try {
    await releaseSite(host, tabId);
  } catch (error) {
    if (wasEnabled && await chrome.permissions.contains(sitePermission(host))) {
      await registerSite(host);
      await saveSite(host, true);
    }
    throw error;
  }
  return { on: false };
}

async function enableSite(host, tabId) {
  if (!await chrome.permissions.contains(sitePermission(host))) throw new Error("没有此网站的访问权限");
  const alreadyEnabled = (await enabledSites())[host] === true && Boolean(await registeredSite(host));
  try {
    await ensureContentScript(tabId, host);
    await registerSite(host);
    await saveSite(host, true);
    if (!(await syncTab(tabId, host))?.on) throw new Error("当前页面无法启用换算");
    return { on: true };
  } catch (error) {
    if (!alreadyEnabled) await releaseSite(host, tabId);
    throw error;
  }
}

async function releaseSite(host, tabId) {
  await saveSite(host, false);
  const permission = sitePermission(host);
  const tabs = await chrome.tabs.query({ url: permission.origins[0] }).catch(() => []);
  const tabIds = new Set(tabs.map((tab) => tab.id).filter(Number.isInteger));
  if (tabId != null) tabIds.add(tabId);
  await Promise.all([...tabIds].map(async (id) => {
    if ((await syncTab(id, host))?.on === false) return;
    if (await tabMatches(id, host)) await showState(id, false).catch(() => {});
  }));
  const script = await registeredSite(host);
  if (script) await chrome.scripting.unregisterContentScripts({ ids: [script.id] });
  // Older versions granted individual sites. Remove only an exact legacy grant.
  const { origins = [] } = await chrome.permissions.getAll();
  if (origins.includes(permission.origins[0]) && !await chrome.permissions.remove(permission)) {
    throw new Error("无法撤销旧版网站访问权限");
  }
}

async function enabledSites() {
  const stored = await chrome.storage.local.get({ enabledHosts: {} });
  return stored.enabledHosts ?? {};
}

async function saveSite(host, on) {
  const hosts = await enabledSites();
  if ((hosts[host] === true) === on) return;
  const enabledHosts = { ...hosts, [host]: true };
  if (!on) delete enabledHosts[host];
  await chrome.storage.local.set({ enabledHosts });
}

async function registeredSite(host) {
  const [script] = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_PREFIX + host] });
  return script;
}

async function registerSite(host) {
  if (await registeredSite(host)) return;
  await chrome.scripting.registerContentScripts([{
    id: SCRIPT_PREFIX + host,
    matches: sitePermission(host).origins,
    js: CONTENT_FILES,
    runAt: "document_idle",
    persistAcrossSessions: true,
  }]);
}

async function reconcileSites(granted = []) {
  const hosts = await enabledSites();
  const scripts = await chrome.scripting.getRegisteredContentScripts();
  const registered = scripts.filter(({ id }) => id.startsWith(SCRIPT_PREFIX)).map(({ id }) => id.slice(SCRIPT_PREFIX.length));
  for (const host of new Set([...Object.keys(hosts), ...registered, ...granted])) {
    if (permissionHost(sitePermission(host).origins[0]) !== host) continue;
    if (hosts[host] === true && await chrome.permissions.contains(sitePermission(host))) await registerSite(host);
    else await releaseSite(host);
  }
}

async function tabMatches(tabId, host) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return false;
  const url = new URL(tab.url);
  return (url.protocol === "https:" || url.protocol === "http:") && url.hostname === host;
}

function syncTab(tabId, host) {
  return chrome.tabs.sendMessage(tabId, { type: "cny-sync", host }, MAIN_FRAME).catch(() => null);
}

async function ensureContentScript(tabId, host) {
  if (!await tabMatches(tabId, host)) throw new Error("标签页已离开该网站");
  const ready = () => chrome.tabs.sendMessage(tabId, { type: "cny-ready", host }, MAIN_FRAME);
  if (await ready().catch(() => false)) return;
  await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
  if (!await ready()) throw new Error("当前页面无法启用换算");
}

function showState(tabId, on, count = 0) {
  const total = on ? count : 0;
  const updates = [
    chrome.action.setIcon({ tabId, path: actionIcon(on) }),
    chrome.action.setTitle({ tabId, title: total ? `已标出 ${total} 处人民币` : on ? ON_TITLE : OFF_TITLE }),
    chrome.action.setBadgeText({ tabId, text: total > 99 ? "99+" : total ? String(total) : "" }),
  ];
  if (total) {
    updates.push(chrome.action.setBadgeBackgroundColor({ tabId, color: "#0F7A36" }));
    updates.push(chrome.action.setBadgeTextColor({ tabId, color: "#FFFFFF" }));
  }
  return Promise.all(updates);
}
