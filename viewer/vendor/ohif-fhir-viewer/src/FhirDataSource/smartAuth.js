import { request, secureUrl, validId } from './fhirClient';

const SESSION_KEY = 'fhir_smart_auth_state';
const TOKEN_KEY = 'fhir_smart_token';

function randomValue() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function issuer(input, configured) {
  const url = secureUrl(input);
  if (url.search) throw new Error('Invalid SMART issuer.');
  const base = url.href.replace(/\/+$/, '');
  if (configured && base !== issuer(configured)) throw new Error('Unexpected SMART issuer.');
  return base;
}

function take(key) {
  const raw = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  return raw ? JSON.parse(raw) : null;
}

async function authorize(iss, launch, clientId, config, signal) {
  if (!clientId) throw new Error('A SMART client ID is required.');
  const base = issuer(iss, config.fhirBaseUrl);
  const discovery = await request(base + '/.well-known/smart-configuration', {
    signal, headers: { Accept: 'application/json' },
  });
  const endpoints = await discovery.json();
  const url = secureUrl(endpoints.authorization_endpoint);
  const tokenEndpoint = secureUrl(endpoints.token_endpoint).href;
  const verifier = randomValue();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const state = randomValue();
  const redirectUri = window.location.origin + window.location.pathname;
  const params = {
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state,
    scope: config.smartScope || 'launch openid fhirUser patient/*.read',
    code_challenge: base64Url(new Uint8Array(digest)), code_challenge_method: 'S256',
    aud: iss, launch,
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  signal.throwIfAborted();
  sessionStorage.setItem(SESSION_KEY, JSON.stringify({ state, verifier, clientId, base, tokenEndpoint, redirectUri }));
  window.location.href = url.href;
}

async function exchange(code, state, config, signal) {
  const pending = take(SESSION_KEY);
  const redirectUri = window.location.origin + window.location.pathname;
  window.history.replaceState({}, '', redirectUri);
  if (!code || !state || pending?.state !== state || pending.redirectUri !== redirectUri) {
    throw new Error('Missing or mismatched SMART authorization.');
  }
  const base = issuer(pending.base, config.fhirBaseUrl);
  const response = await request(secureUrl(pending.tokenEndpoint), {
    signal, method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: pending.clientId, code,
      redirect_uri: redirectUri, code_verifier: pending.verifier,
    }),
  });
  const result = await response.json();
  if (result.token_type?.toLowerCase() !== 'bearer') throw new Error('Unsupported SMART token.');
  return {
    base, patient: result.patient, token: result.access_token,
    expiresAt: result.expires_in === undefined ? undefined : Date.now() + Number(result.expires_in) * 1000,
  };
}

export async function smartContext(query, config, signal) {
  const get = name => query?.get(name);
  let context;
  if (get('code') != null || get('state') != null || get('error') != null) {
    sessionStorage.removeItem(TOKEN_KEY);
    context = await exchange(get('error') != null ? null : get('code'), get('state'), config, signal);
  } else if (get('iss') != null || get('launch') != null) {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(SESSION_KEY);
    if (get('iss') && get('launch')) {
      await authorize(get('iss'), get('launch'), get('client_id') || config.smartClientId, config, signal);
    }
    return null;
  } else {
    context = take(TOKEN_KEY);
    if (!context?.expiresAt) return null;
  }

  signal.throwIfAborted();
  if (!validId(context.patient) || typeof context.token !== 'string' || !context.token.trim()) return null;
  context.base = issuer(context.base, config.fhirBaseUrl);
  // A token without an advertised lifetime belongs only to the current in-memory launch.
  if (context.expiresAt !== undefined) {
    if (!Number.isFinite(context.expiresAt) || context.expiresAt <= Date.now()) return null;
    sessionStorage.setItem(TOKEN_KEY, JSON.stringify(context));
  }
  return { ...context, signal };
}
