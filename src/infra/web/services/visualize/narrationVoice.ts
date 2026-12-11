import { EnvironmentVariables } from 'src/EnvironmentVariables';
import { MAX_NARRATION_WORDS } from './sceneContract';

/** "Alice", a clear educator voice available on every ElevenLabs plan. */
const DEFAULT_VOICE = 'Xb7hH8MSUJpSbSDYk0k2';
const DEFAULT_MODEL = 'eleven_turbo_v2_5';
const voiceModel = () => process.env.VISUALIZE_VOICE_MODEL || DEFAULT_MODEL;

// ---- What the voice account has left ----
//
// A video is drawn first and voiced last, so a voice account that has run out only shows up after
// the drawing has been paid for. The balance is checked before anything is drawn instead.

/** What the voice service charges for one character, in credits: half on its fast models. */
export const creditsPerCharacter = (model: string = voiceModel()) =>
  /turbo|flash/i.test(model) ? 0.5 : 1;

/** Characters per spoken word, generously (words average about six with the space after). */
const CHARS_PER_WORD = 7;

/** Credits to voice `narrations` narrations of up to `words` words each. */
export const creditsFor = (
  narrations: number,
  words = MAX_NARRATION_WORDS,
  model?: string,
) =>
  Math.ceil(narrations * words * CHARS_PER_WORD * creditsPerCharacter(model));

export interface VoiceBalance {
  remaining: number;
  /** When the credits refill, as an ISO date, if the service says. */
  resetsOn: string | null;
  /** The plan bills usage past its credits, so running out does not stop the voice. */
  billsOverage: boolean;
}

/** The service's subscription answer as a balance; null when it does not have the numbers. */
export const readBalance = (data: any): VoiceBalance | null => {
  const used = Number(data?.character_count);
  const limit = Number(data?.character_limit);
  if (!Number.isFinite(used) || !Number.isFinite(limit)) return null;
  const reset = Number(data?.next_character_count_reset_unix);
  return {
    remaining: Math.max(0, limit - used),
    resetsOn: reset > 0 ? new Date(reset * 1000).toISOString() : null,
    billsOverage: !!(
      data?.can_extend_character_limit &&
      data?.allowed_to_extend_character_limit
    ),
  };
};

const BALANCE_TTL_MS = 60_000;
let balanceCache: { at: number; balance: VoiceBalance | null } | null = null;

/**
 * The voice account's credits left this period, read at most once a minute. Null when it cannot
 * be read (the service is down, or the key may not read its own subscription): then nobody is
 * turned away, and a video that cannot be voiced fails at the end as before.
 */
export const voiceBalance = async (): Promise<VoiceBalance | null> => {
  if (balanceCache && Date.now() - balanceCache.at < BALANCE_TTL_MS)
    return balanceCache.balance;
  const key = EnvironmentVariables.config.elevenLabsApiKey;
  let balance: VoiceBalance | null = null;
  if (!key) {
    balance = { remaining: 0, resetsOn: null, billsOverage: false };
  } else {
    try {
      const response = await fetch(
        'https://api.elevenlabs.io/v1/user/subscription',
        { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(5_000) },
      );
      if (response.ok) balance = readBalance(await response.json());
    } catch {
      // Unreadable: allowed through, see above.
    }
  }
  balanceCache = { at: Date.now(), balance };
  return balance;
};

/** Forgets the balance read last, so the next check asks the service again. */
export const forgetVoiceBalance = () => {
  balanceCache = null;
};

/** How short the voice account is of `credits`, or null when it can pay for them. */
export const voiceShortfall = async (
  credits: number,
): Promise<(VoiceBalance & { needed: number }) | null> => {
  const balance = await voiceBalance();
  if (!balance || balance.billsOverage || balance.remaining >= credits)
    return null;
  return { ...balance, needed: credits };
};

export interface SpokenNarration {
  audio: Buffer;
  /** Start and end of every character of the text that was sent, in seconds. */
  starts: number[];
  ends: number[];
}

/**
 * Lines up the service's character timings with the exact text we sent. The service usually
 * returns one timing per character; if it drops or rewrites a few, every character still gets a
 * time (its neighbour's), so beats and words never lose their place.
 */
export const alignToText = (
  text: string,
  characters: string[],
  starts: number[],
  ends: number[],
): { starts: number[]; ends: number[] } => {
  const outStarts: number[] = new Array(text.length);
  const outEnds: number[] = new Array(text.length);
  let j = 0;
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    let k = j;
    // Look a little ahead for this character.
    while (k < characters.length && k < j + 6 && characters[k] !== text[i]) k++;
    if (k < characters.length && characters[k] === text[i]) {
      outStarts[i] = starts[k];
      outEnds[i] = ends[k];
      last = ends[k];
      j = k + 1;
    } else {
      outStarts[i] = last;
      outEnds[i] = last;
    }
  }
  return { starts: outStarts, ends: outEnds };
};

/**
 * Several videos can be made at once, but the voice service only takes a few requests at a time
 * (two on its free plan), so narrations wait their turn here instead of being turned away.
 */
const VOICE_AT_ONCE = Math.max(
  1,
  Number(process.env.VISUALIZE_VOICE_AT_ONCE) || 2,
);
/** Waits before asking again when the voice service says it is busy. */
const BUSY_WAITS_MS = [4_000, 10_000];
let speaking = 0;
const waiting: (() => void)[] = [];
const takeTurn = async () => {
  if (speaking < VOICE_AT_ONCE) {
    speaking++;
    return;
  }
  // The turn is handed over by whoever finishes, so the count stays as it is.
  await new Promise<void>((resolve) => waiting.push(resolve));
};
const endTurn = () => {
  const next = waiting.shift();
  if (next) next();
  else speaking--;
};

/** Speaks the narration in one take and returns the audio with a timing for every character. */
export const speakNarration = async (
  text: string,
): Promise<SpokenNarration> => {
  await takeTurn();
  try {
    return await speak(text);
  } finally {
    endTurn();
  }
};

const speak = async (text: string): Promise<SpokenNarration> => {
  const key = EnvironmentVariables.config.elevenLabsApiKey;
  if (!key) throw new Error('No voice key is configured (ELEVENLABS_API_KEY).');
  const voice = process.env.VISUALIZE_VOICE_ID || DEFAULT_VOICE;
  const ask = () =>
    fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voice}/with-timestamps?output_format=mp3_44100_64`,
      {
        method: 'POST',
        headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          model_id: voiceModel(),
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
        signal: AbortSignal.timeout(90_000),
      },
    );
  let response = await ask();
  for (const wait of BUSY_WAITS_MS) {
    if (response.status !== 429) break;
    await response.text().catch(() => '');
    await new Promise((resolve) => setTimeout(resolve, wait));
    response = await ask();
  }
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    // Out of credits, perhaps: the next video checks the balance afresh.
    forgetVoiceBalance();
    throw new Error(
      `The voice service answered ${response.status}: ${body.slice(0, 200)}`,
    );
  }
  const data = (await response.json()) as {
    audio_base64?: string;
    alignment?: {
      characters: string[];
      character_start_times_seconds: number[];
      character_end_times_seconds: number[];
    };
  };
  if (!data.audio_base64 || !data.alignment) {
    throw new Error('The voice service returned no audio or no timings.');
  }
  const aligned = alignToText(
    text,
    data.alignment.characters,
    data.alignment.character_start_times_seconds,
    data.alignment.character_end_times_seconds,
  );
  return { audio: Buffer.from(data.audio_base64, 'base64'), ...aligned };
};
