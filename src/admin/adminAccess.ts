import { EnvironmentVariables } from 'src/EnvironmentVariables';
import { select } from './sql';

/**
 * Who can open the admin: owners (the ADMIN_EMAILS setting, fixed on the server) and the admins
 * an owner adds from the dashboard (the admin_member table, cached for half a minute).
 */

const CACHE_MS = 30 * 1000;
let cache: { at: number; emails: Promise<Set<string>> } | null = null;

export const normalEmail = (email?: string | null) =>
  (email ?? '').trim().toLowerCase();

/** A plain check that it looks like an address: something@something.something. */
export const looksLikeEmail = (email: string) =>
  email.length <= 191 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export const isOwnerEmail = (email?: string | null) =>
  !!email &&
  EnvironmentVariables.config.adminEmails.includes(normalEmail(email));

export const memberEmails = (): Promise<Set<string>> => {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.emails;
  const emails = select<{ email: string }>(
    `SELECT email FROM admin_member`,
  ).then((rows) => new Set(rows.map((r) => normalEmail(r.email))));
  // A failed read shouldn't stick: try again on the next request.
  emails.catch(() => (cache = null));
  cache = { at: Date.now(), emails };
  return emails;
};

/** Forget the cached list (after an owner adds or removes someone). */
export const clearAdminCache = () => {
  cache = null;
  idCache.clear();
};

// Admin-by-user-id answers, kept for the same half minute as the member list.
const idCache = new Map<string, { at: number; admin: Promise<boolean> }>();

/**
 * Is this account an admin? Admin accounts are exempt from every usage limit in the app (Easy Read
 * time, tests per month, question counts, file size, Visualize pages, oral exam minutes), so the
 * places that enforce a limit ask this first. The email is read from the database by user id: it
 * is never taken from anything the browser sends.
 */
export const isAdminUserId = (userId?: string | null): Promise<boolean> => {
  if (!userId) return Promise.resolve(false);
  const cached = idCache.get(userId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.admin;
  const admin = select<{ email: string }>(
    'SELECT email FROM user WHERE id = :userId LIMIT 1',
    { userId },
  )
    .then((rows) => isAdmin(rows[0]?.email))
    // If the lookup fails, the account is treated as a normal one for now.
    .catch(() => {
      idCache.delete(userId);
      return false;
    });
  if (idCache.size > 5000) idCache.clear();
  idCache.set(userId, { at: Date.now(), admin });
  return admin;
};

export const isAdmin = async (email?: string | null) => {
  if (!email) return false;
  if (isOwnerEmail(email)) return true;
  try {
    return (await memberEmails()).has(normalEmail(email));
  } catch {
    return false;
  }
};
