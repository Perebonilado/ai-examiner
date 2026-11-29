import { cleanEmails, isFeatureKey, isOnFor } from './featureFlags';

describe('feature flags', () => {
  it('is off for everyone, on for everyone, or on only for the people listed', () => {
    const listed = ['ada@example.com'];
    expect(isOnFor(undefined, 'ada@example.com')).toBe(false);
    expect(isOnFor({ mode: 'off', emails: listed }, 'ada@example.com')).toBe(
      false,
    );
    expect(isOnFor({ mode: 'all', emails: [] }, 'anyone@example.com')).toBe(
      true,
    );
    expect(isOnFor({ mode: 'all', emails: [] }, null)).toBe(true);
    expect(isOnFor({ mode: 'users', emails: listed }, 'ada@example.com')).toBe(
      true,
    );
    // However the address was typed at sign-in.
    expect(
      isOnFor({ mode: 'users', emails: listed }, '  Ada@Example.com '),
    ).toBe(true);
    expect(isOnFor({ mode: 'users', emails: listed }, 'bob@example.com')).toBe(
      false,
    );
    expect(isOnFor({ mode: 'users', emails: listed }, undefined)).toBe(false);
    expect(isOnFor({ mode: 'users', emails: [] }, '')).toBe(false);
  });

  it('tidies a typed list of emails and says which entries are not addresses', () => {
    expect(
      cleanEmails(
        'Ada@Example.com, bob@example.com\nada@example.com;  not-an-email',
      ),
    ).toEqual({
      emails: ['ada@example.com', 'bob@example.com'],
      rejected: ['not-an-email'],
    });
    expect(cleanEmails(['c@example.com', ' A@example.com '])).toEqual({
      emails: ['a@example.com', 'c@example.com'],
      rejected: [],
    });
    expect(cleanEmails('')).toEqual({ emails: [], rejected: [] });
    expect(cleanEmails(undefined)).toEqual({ emails: [], rejected: [] });
  });

  it('knows which features exist', () => {
    expect(isFeatureKey('visualize')).toBe(true);
    expect(isFeatureKey('toString')).toBe(false);
    expect(isFeatureKey('something-else')).toBe(false);
    expect(isFeatureKey(undefined)).toBe(false);
  });
});
