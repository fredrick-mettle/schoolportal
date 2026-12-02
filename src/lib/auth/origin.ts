export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site";

  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const authUrl = process.env.AUTH_URL ? new URL(process.env.AUTH_URL) : null;
    const allowedHosts = new Set([requestUrl.host, forwardedHost, authUrl?.host].filter(Boolean));
    const allowedProtocols = new Set([requestUrl.protocol, forwardedProto ? `${forwardedProto}:` : null, authUrl?.protocol].filter(Boolean));
    return allowedHosts.has(originUrl.host) && allowedProtocols.has(originUrl.protocol);
  } catch {
    return false;
  }
}
