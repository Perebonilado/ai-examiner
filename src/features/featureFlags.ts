import { looksLikeEmail, normalEmail } from 'src/admin/adminAccess';
import { FeatureFlagModel } from './FeatureFlagModel';

/**
 * Feature flags: switch a feature off, on for chosen people, or on for everyone, without a deploy.
 *
 * To put a new feature behind a flag: add it to FEATURES, guard its routes with
 * `RequireFeature('key')`, and have the app ask `GET /features` before showing it.
 * A feature is off until an admin turns it on, and it is off whenever its state cannot be read.
 */

export const FEATURES = {
  visualize: {
    name: 'Visualize',
    description:
      'Watch a page of a document as a short narrated video, from the Watch button in Easy Read.',
  },
  deepDive: {
    name: 'Deep Dive',
    description:
      'Open any idea on an Easy Read page into a short page of its own, and keep diving into the simpler ideas underneath it.',
  },
} as const;

export type FeatureKey = keyof typeof FEATURES;
export type FeatureMode = 'off' | 'users' | 'all';

export interface FeatureState {
  key: FeatureKey;
  name: string;
  description: string;
  mode: FeatureMode;
  /** Who it is on for when mode is 'users'. Kept when the mode changes, so the list is not lost. */
  emails: string[];
  updatedBy: string | null;
  updatedOn: string | null;
}

/** The most people one feature can be switched on for by name. Beyond this, use 'all'. */
export const MAX_FEATURE_EMAILS = 2000;

export const isFeatureKey = (key: unknown): key is FeatureKey =>
  typeof key === 'string' &&
  Object.prototype.hasOwnProperty.call(FEATURES, key);

const isMode = (mode: unknown): mode is FeatureMode =>
  mode === 'off' || mode === 'users' || mode === 'all';

/**
 * Tidies a list of emails as typed by an admin: one per line or separated by commas or spaces,
 * any case, repeats allowed. Returns the clean list and whatever did not look like an address.
 */
export const cleanEmails = (
  input: unknown,
): { emails: string[]; rejected: string[] } => {
  const pieces = (Array.isArray(input) ? input : [input])
    .flatMap((entry) => String(entry ?? '').split(/[\s,;]+/))
    .map((entry) => normalEmail(entry))
    .filter(Boolean);
  const emails: string[] = [];
  const rejected: string[] = [];
  for (const piece of new Set(pieces))
    (looksLikeEmail(piece) ? emails : rejected).push(piece);
  return { emails: emails.sort(), rejected };
};

/** Is a feature in this state on for this person? */
export const isOnFor = (
  state: Pick<FeatureState, 'mode' | 'emails'> | undefined,
  email?: string | null,
) => {
  if (!state || state.mode === 'off') return false;
  if (state.mode === 'all') return true;
  const who = normalEmail(email);
  return !!who && state.emails.includes(who);
};

const parseEmails = (stored: string | null) => {
  try {
    const list = JSON.parse(stored || '[]');
    return Array.isArray(list) ? list.filter((e) => typeof e === 'string') : [];
  } catch {
    return [];
  }
};

const CACHE_MS = 30 * 1000;
let cache: { at: number; states: Promise<FeatureState[]> } | null = null;

/** Every known feature and where it stands (cached for half a minute). */
export const listFeatures = (): Promise<FeatureState[]> => {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.states;
  const states = FeatureFlagModel.findAll().then((rows) =>
    (Object.keys(FEATURES) as FeatureKey[]).map((key) => {
      const row = rows.find((entry) => entry.key === key);
      return {
        key,
        name: FEATURES[key].name,
        description: FEATURES[key].description,
        mode: isMode(row?.mode) ? row.mode : 'off',
        emails: parseEmails(row?.emails ?? null),
        updatedBy: row?.updatedBy ?? null,
        updatedOn: row?.updatedOn
          ? new Date(row.updatedOn).toISOString()
          : null,
      };
    }),
  );
  // A failed read should not stick: try again on the next request.
  states.catch(() => (cache = null));
  cache = { at: Date.now(), states };
  return states;
};

export const clearFeatureCache = () => {
  cache = null;
};

/** Is this feature on for this person? Off when the answer cannot be read. */
export const isFeatureOn = async (key: FeatureKey, email?: string | null) => {
  try {
    return isOnFor(
      (await listFeatures()).find((state) => state.key === key),
      email,
    );
  } catch {
    return false;
  }
};

/** The features that are on for this person. */
export const featuresFor = async (
  email?: string | null,
): Promise<FeatureKey[]> => {
  try {
    return (await listFeatures())
      .filter((state) => isOnFor(state, email))
      .map((state) => state.key);
  } catch {
    return [];
  }
};

/**
 * Sets who a feature is on for. `emails` is only read when given; leaving it out keeps the list.
 * Throws a plain message when the request cannot be carried out.
 */
export const setFeature = async (
  key: string,
  change: { mode?: unknown; emails?: unknown },
  by: string,
): Promise<FeatureState[]> => {
  if (!isFeatureKey(key))
    throw new Error('There is no feature with that name.');
  const current = (await listFeatures()).find((state) => state.key === key);
  const mode = change.mode === undefined ? current.mode : change.mode;
  if (!isMode(mode))
    throw new Error(
      'A feature is off, on for chosen people, or on for everyone.',
    );
  let emails = current.emails;
  if (change.emails !== undefined) {
    const cleaned = cleanEmails(change.emails);
    if (cleaned.rejected.length)
      throw new Error(
        `These do not look like email addresses: ${cleaned.rejected.slice(0, 5).join(', ')}.`,
      );
    if (cleaned.emails.length > MAX_FEATURE_EMAILS)
      throw new Error(
        `That is more than ${MAX_FEATURE_EMAILS} people. Turn it on for everyone instead.`,
      );
    emails = cleaned.emails;
  }
  await FeatureFlagModel.upsert({
    key,
    mode,
    emails: JSON.stringify(emails),
    updatedBy: normalEmail(by) || null,
    updatedOn: new Date(),
  } as FeatureFlagModel);
  clearFeatureCache();
  return listFeatures();
};
