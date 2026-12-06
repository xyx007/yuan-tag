export const WEBSITE_ACCESS = { origins: ["*://*/*"] };

export function sitePermission(host) {
  return { origins: [`*://${host}/*`] };
}

export function permissionHost(pattern) {
  const host = /^\*:\/\/([^/*]+)\/\*$/.exec(pattern)?.[1];
  if (!host) return null;
  try {
    return new URL(`http://${host}`).hostname === host ? host : null;
  } catch {
    return null;
  }
}
