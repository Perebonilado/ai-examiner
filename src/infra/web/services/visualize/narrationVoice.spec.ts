import {
  creditsFor,
  creditsPerCharacter,
  forgetVoiceBalance,
  readBalance,
  voiceBalance,
  voiceShortfall,
} from './narrationVoice';

/** The voice service's subscription answer. */
const subscription = (used: number, limit: number, extra: object = {}) => ({
  ok: true,
  json: async () => ({
    character_count: used,
    character_limit: limit,
    next_character_count_reset_unix: 1798573684,
    can_extend_character_limit: false,
    allowed_to_extend_character_limit: false,
    ...extra,
  }),
});

describe('voice credits', () => {
  const realFetch = global.fetch;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    delete process.env.VISUALIZE_VOICE_MODEL;
    forgetVoiceBalance();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = realFetch;
  });

  it('charges half a credit a character on the fast models', () => {
    expect(creditsPerCharacter('eleven_turbo_v2_5')).toBe(0.5);
    expect(creditsPerCharacter('eleven_flash_v2_5')).toBe(0.5);
    expect(creditsPerCharacter('eleven_multilingual_v2')).toBe(1);
  });

  it('prices the longest narration of a page, and a chapter by its pages', () => {
    // 170 words, about 7 characters each, half a credit each: 595.
    expect(creditsFor(1)).toBe(595);
    expect(creditsFor(12)).toBe(7140);
    expect(creditsFor(1, 170, 'eleven_multilingual_v2')).toBe(1190);
  });

  it('reads the balance from the subscription', () => {
    expect(
      readBalance({
        character_count: 9632,
        character_limit: 10000,
        next_character_count_reset_unix: 1798573684,
      }),
    ).toEqual({
      remaining: 368,
      resetsOn: '2026-12-29T19:48:04.000Z',
      billsOverage: false,
    });
    expect(
      readBalance({ character_count: 10400, character_limit: 10000 })
        ?.remaining,
    ).toBe(0);
    expect(readBalance({})).toBeNull();
    expect(readBalance(null)).toBeNull();
  });

  it('turns a video away when the account cannot pay for it', async () => {
    fetchMock.mockResolvedValue(subscription(9632, 10000));
    expect(await voiceShortfall(creditsFor(1))).toEqual(
      expect.objectContaining({ remaining: 368, needed: 595 }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.elevenlabs.io/v1/user/subscription',
      expect.objectContaining({ headers: { 'xi-api-key': 'test-key' } }),
    );
  });

  it('lets a video through when there is enough', async () => {
    fetchMock.mockResolvedValue(subscription(2000, 100000));
    expect(await voiceShortfall(creditsFor(1))).toBeNull();
  });

  it('lets a video through when the plan bills usage past its credits', async () => {
    fetchMock.mockResolvedValue(
      subscription(100000, 100000, {
        can_extend_character_limit: true,
        allowed_to_extend_character_limit: true,
      }),
    );
    expect(await voiceShortfall(creditsFor(1))).toBeNull();
  });

  it('lets a video through when the balance cannot be read', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({}),
    });
    expect(await voiceShortfall(creditsFor(1))).toBeNull();
    forgetVoiceBalance();
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    expect(await voiceShortfall(creditsFor(1))).toBeNull();
  });

  it('turns every video away when no voice key is set, without asking the service', async () => {
    delete process.env.ELEVENLABS_API_KEY;
    expect(await voiceShortfall(1)).toEqual(
      expect.objectContaining({ remaining: 0 }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks the service at most once a minute', async () => {
    fetchMock.mockResolvedValue(subscription(0, 10000));
    await voiceBalance();
    await voiceBalance();
    await voiceShortfall(10);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    forgetVoiceBalance();
    await voiceBalance();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
