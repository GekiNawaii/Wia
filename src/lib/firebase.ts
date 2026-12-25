import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, type Auth } from 'firebase/auth';
import { getDatabase, type Database } from 'firebase/database';

/**
 * Configure Firebase via build-time VITE_FIREBASE_* environment variables
 * (recommended: GitHub → Settings → Secrets and variables → Actions),
 * OR fill in DEFAULT_FIREBASE_CONFIG for quick local testing in .env.local.
 *
 * Important: Firebase Web API keys are public project identifiers — NOT secret
 * server keys. Protect your project by:
 *   1. Restricting the API key by HTTP referrer in Google Cloud Console
 *      (e.g. https://gekinawaii.github.io/* and http://localhost:5173/*).
 *   2. Publishing database.rules.json (requires Anonymous Auth + strict per-uid rules).
 *   3. Staying on the free Spark plan with no credit card attached.
 *   4. Optionally enabling Firebase App Check (reCAPTCHA v3).
 */
const DEFAULT_FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',
  projectId: '',
  appId: '',
};

const env = (import.meta as { env?: Record<string, string | undefined> }).env;

export const FIREBASE_CONFIG = {
  apiKey: env?.VITE_FIREBASE_API_KEY || DEFAULT_FIREBASE_CONFIG.apiKey,
  authDomain: env?.VITE_FIREBASE_AUTH_DOMAIN || DEFAULT_FIREBASE_CONFIG.authDomain,
  databaseURL: env?.VITE_FIREBASE_DATABASE_URL || DEFAULT_FIREBASE_CONFIG.databaseURL,
  projectId: env?.VITE_FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_CONFIG.projectId,
  appId: env?.VITE_FIREBASE_APP_ID || DEFAULT_FIREBASE_CONFIG.appId,
};

export function isFirebaseConfigured(): boolean {
  return Boolean(
    FIREBASE_CONFIG.apiKey &&
      FIREBASE_CONFIG.authDomain &&
      FIREBASE_CONFIG.databaseURL &&
      FIREBASE_CONFIG.projectId &&
      FIREBASE_CONFIG.appId,
  );
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Database | null = null;
let signInPromise: Promise<string> | null = null;

function ensureApp(): FirebaseApp {
  if (!isFirebaseConfigured()) {
    throw new Error(
      'Firebase is not configured yet. Add the VITE_FIREBASE_* secrets in GitHub Actions (or .env.local) and rebuild.',
    );
  }
  if (!cachedApp) {
    cachedApp = getApps()[0] ?? initializeApp(FIREBASE_CONFIG);
  }
  return cachedApp;
}

export function getRealtimeDb(): Database {
  if (!cachedDb) {
    cachedDb = getDatabase(ensureApp());
  }
  return cachedDb;
}

export async function ensureAnonymousUser(): Promise<string> {
  if (!cachedAuth) {
    cachedAuth = getAuth(ensureApp());
  }
  if (cachedAuth.currentUser) {
    return cachedAuth.currentUser.uid;
  }
  if (!signInPromise) {
    signInPromise = signInAnonymously(cachedAuth)
      .then(credential => credential.user.uid)
      .finally(() => {
        signInPromise = null;
      });
  }
  return signInPromise;
}
