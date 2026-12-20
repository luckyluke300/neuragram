/**
 * Zero-Dependency Sliding-Window Rate Limiter Middleware (Milestone 5C)
 *
 * Designed for production deployments behind Render's reverse proxy (`app.set('trust proxy', 1)`).
 * Returns standard HTTP 429 Too Many Requests JSON with `Retry-After` and `X-RateLimit-*` headers.
 */

export function createRateLimiter({
  windowMs,
  max,
  name = 'api',
  skip = null,
} = {}) {
  const buckets = new Map(); // key -> number[] (epoch ms timestamps)

  // Periodically prune idle IP buckets so memory stays bounded
  const pruneInterval = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, fresh);
      }
    }
  }, Math.max(30_000, Math.min(windowMs, 300_000)));
  if (typeof pruneInterval.unref === 'function') {
    pruneInterval.unref();
  }

  return function rateLimitMiddleware(req, res, next) {
    if (typeof skip === 'function' && skip(req)) {
      return next();
    }

    const now = Date.now();
    const cutoff = now - windowMs;
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const key = `${name}:${ip}`;

    const existing = buckets.get(key) || [];
    const recent = existing.filter((t) => t > cutoff);

    if (recent.length >= max) {
      const oldest = recent[0] || now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      buckets.set(key, recent);

      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('X-RateLimit-Reset', String(Math.ceil((oldest + windowMs) / 1000)));

      return res.status(429).json({
        error: 'RATE_LIMIT_EXCEEDED',
        message: `Too many requests for ${name}. Please retry in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      });
    }

    recent.push(now);
    buckets.set(key, recent);

    const remaining = Math.max(0, max - recent.length);
    const resetAt = Math.ceil((recent[0] + windowMs) / 1000);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetAt));

    return next();
  };
}

// Auth endpoints (/api/auth/challenge, /api/auth/register): max 20 requests / 15 min per IP
export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  name: 'auth',
});

// Mutating write endpoints (POST/PUT/PATCH/DELETE /api/* other than auth): max 60 requests / 1 min per IP
export const writeRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  name: 'api-write',
  skip: (req) => {
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
    const path = String(req.path || '');
    if (path === '/auth/challenge' || path === '/auth/register') return true;
    return false;
  },
});
