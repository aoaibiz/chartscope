// The single Worker entrypoint.
//
// One entrypoint, one codebase, two deployments: `wrangler deploy --env owner`
// and `wrangler deploy --env member` differ only in configuration (hostname,
// Discord application, D1 database, cookie realm, access gate). There is no
// second copy of this file to drift out of sync — the failure mode that
// `member-app-build` §7 exists to prevent.

import { handleApiRequest } from "./api";
import {
  authGateResponse,
  handleAuthRequest,
  type ChartScopeAuthEnv,
} from "./auth";

export interface ChartScopeEnv extends ChartScopeAuthEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const APPLICATION_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
].join("; ");

function unavailable(): Response {
  return new Response("Authentication unavailable", {
    headers: {
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
      "content-type": "text/plain; charset=utf-8",
      "referrer-policy": "no-referrer",
      "x-chartscope-auth-gate": "v1",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    },
    status: 503,
  });
}

function secureApplicationResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", APPLICATION_CSP);
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-chartscope-auth-gate", "v1");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

export default {
  async fetch(request: Request, env: ChartScopeEnv): Promise<Response> {
    try {
      const authResponse = await handleAuthRequest(request, env);
      if (authResponse) {
        return authResponse;
      }
      const gateResponse = await authGateResponse(request, env);
      if (gateResponse) {
        return gateResponse;
      }
      const apiResponse = await handleApiRequest(request, env);
      if (apiResponse) {
        return apiResponse;
      }
      return secureApplicationResponse(await env.ASSETS.fetch(request));
    } catch {
      return unavailable();
    }
  },
};
