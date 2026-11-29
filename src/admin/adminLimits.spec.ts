/* Admin accounts are exempt from usage limits; everyone else is unaffected. */
jest.mock('src/admin/sql', () => ({ select: jest.fn(), run: jest.fn() }));
jest.mock('src/EnvironmentVariables', () => ({
  EnvironmentVariables: { config: { adminEmails: ['owner@example.com'] } },
}));

import { select } from 'src/admin/sql';
import { clearAdminCache, isAdminUserId } from 'src/admin/adminAccess';
import { adminMaxFileSizeMb } from 'src/constants';
import { UserPermissionService } from 'src/infra/web/services/UserPermissionService';

const selectMock = select as jest.Mock;

/** The `user` table and the `admin_member` table, as far as these checks read them. */
const database = (users: Record<string, string>, members: string[] = []) =>
  selectMock.mockImplementation(
    async (sql: string, params: { userId?: string } = {}) => {
      if (sql.includes('FROM admin_member'))
        return members.map((email) => ({ email }));
      if (sql.includes('FROM user'))
        return users[params.userId] ? [{ email: users[params.userId] }] : [];
      return [];
    },
  );

const service = (overrides: Record<string, unknown> = {}) => {
  const deps = {
    paystack: { fetchSubscriptionBySubscriptionCode: jest.fn() },
    subscriptions: { findByUserId: jest.fn().mockResolvedValue(null) },
    planPermissions: { findPlanPermissionByPlanId: jest.fn() },
    permissions: {
      findPermissionById: jest.fn(),
      findPermissionByPlanType: jest.fn(async (planType: string) => ({
        planType,
        permissions:
          planType === 'premium'
            ? {
                maxQA: 30,
                maxFileSizeAllowed: 50,
                canDiscuss: true,
                canGenerateFlashcards: true,
              }
            : {
                maxQA: 5,
                maxFileSizeAllowed: 10,
                canDiscuss: false,
                canGenerateFlashcards: false,
              },
      })),
    },
    questions: {
      getUserQuestionsCountForCurrentMonth: jest.fn().mockResolvedValue(4),
    },
    oneTime: { findByUserId: jest.fn().mockResolvedValue(null) },
    ...overrides,
  };
  const built = new UserPermissionService(
    deps.paystack as any,
    deps.subscriptions as any,
    deps.planPermissions as any,
    deps.permissions as any,
    deps.questions as any,
    deps.oneTime as any,
  );
  return { built, deps };
};

describe('admin accounts and usage limits', () => {
  beforeEach(() => {
    selectMock.mockReset();
    clearAdminCache();
  });

  it('recognises an owner and an added admin by user id, and nobody else', async () => {
    database(
      {
        u1: 'Owner@Example.com',
        u2: 'helper@example.com',
        u3: 'student@example.com',
      },
      ['helper@example.com'],
    );
    expect(await isAdminUserId('u1')).toBe(true);
    expect(await isAdminUserId('u2')).toBe(true);
    expect(await isAdminUserId('u3')).toBe(false);
    expect(await isAdminUserId('nobody')).toBe(false);
    expect(await isAdminUserId('')).toBe(false);
  });

  it('treats an account as a normal one when the lookup fails', async () => {
    selectMock.mockRejectedValue(new Error('database is down'));
    expect(await isAdminUserId('u1')).toBe(false);
  });

  it('gives an admin on the free plan everything, with nothing counted', async () => {
    database({ u1: 'owner@example.com' });
    const { built, deps } = service();
    const permission = await built.forUser('u1');
    expect(permission.permissions).toMatchObject({
      maxQA: 30,
      maxGenerationReached: false,
      canUseAdvancedPreferences: true,
      canGenerateMultipleChoice: true,
      canGenerateFlashcards: true,
      canDiscuss: true,
      maxFileSizeAllowed: adminMaxFileSizeMb,
    });
    // No plan lookup and no count of this month's tests.
    expect(deps.subscriptions.findByUserId).not.toHaveBeenCalled();
    expect(
      deps.questions.getUserQuestionsCountForCurrentMonth,
    ).not.toHaveBeenCalled();
  });

  it('still limits a free student', async () => {
    database({ u3: 'student@example.com' });
    const { built } = service();
    const permission = await built.forUser('u3');
    expect(permission.permissions).toMatchObject({
      maxQA: 5,
      maxGenerationReached: true,
      canDiscuss: false,
      maxFileSizeAllowed: 10,
    });
  });
});
