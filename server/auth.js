const jwksCache = new Map();
const decode = text => {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
};
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export async function authenticate(request, env, fetcher = fetch, now = Date.now()) {
  const url = new URL(request.url);
  if (env.LOCAL_DEV_AUTH_BYPASS === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return { email: 'local-only' };
  const team = env.ACCESS_TEAM_DOMAIN;
  if (!team || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team) || !env.ACCESS_AUD || env.ACCESS_AUD.startsWith('REPLACE') || !env.ALLOWED_EMAIL) throw new HttpError(503, '尚未配置 Access 身份认证');
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token || token.length > 16000) throw new HttpError(401, '需要 Cloudflare Access 登录');
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error();
    const header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    const claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new Error();
    const issuer = `https://${team}`;
    let cache = jwksCache.get(team);
    if (!cache || cache.expires < now) {
      let result;
      try { result = await fetcher(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(8000) }); }
      catch { throw new HttpError(503, '无法连接 Access 验签服务'); }
      if (!result.ok) throw new HttpError(503, '无法获取 Access 验签公钥');
      cache = { keys: (await result.json()).keys, expires: now + 300000 };
      if (!Array.isArray(cache.keys)) throw new Error();
      jwksCache.set(team, cache);
    }
    const jwk = cache.keys.find(k => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) { jwksCache.delete(team); throw new Error(); }
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))) throw new Error();
    if (claims.iss !== issuer || !Array.isArray(claims.aud) || !claims.aud.includes(env.ACCESS_AUD) || typeof claims.exp !== 'number' || claims.exp <= now / 1000 || typeof claims.iat !== 'number' || claims.iat > now / 1000 + 30 || (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now / 1000 + 30)) || claims.type !== 'app') throw new Error();
    if (typeof claims.email !== 'string' || claims.email.toLowerCase() !== env.ALLOWED_EMAIL.toLowerCase()) throw new HttpError(403, '此邮箱没有访问权限');
    return claims;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(401, 'Access 登录凭证无效或已过期');
  }
}
