import { HttpException, HttpStatus } from '@nestjs/common';
import { uploadFailureMessage } from 'src/admin/uploads/AdminUploadService';
import { failureReason } from 'src/integrations/vercel-ai/services/ClaudeConn';
import {
  dedupeTopics,
  mapWithLimit,
  mergeSectionTopicsPrompt,
  sectionSummariesText,
  splitIntoSections,
} from './longDocument';

describe('splitIntoSections', () => {
  it('keeps a document that fits as one section, joined exactly as before', () => {
    const pages = ['first page', 'second page', '', 'fourth'];
    expect(splitIntoSections(pages, 1000)).toEqual([
      { firstPage: 1, lastPage: 4, text: pages.join('\n') },
    ]);
  });

  it('groups whole pages, in order, into sections under the limit', () => {
    const pages = Array.from({ length: 10 }, (_, i) =>
      `${i + 1}`.padEnd(30, '.'),
    );
    const sections = splitIntoSections(pages, 100);
    expect(sections.every((s) => s.text.length <= 100)).toBe(true);
    // Every page lands in exactly one section, in order.
    expect(sections.map((s) => s.text).join('\n')).toBe(pages.join('\n'));
    expect(sections[0].firstPage).toBe(1);
    expect(sections[sections.length - 1].lastPage).toBe(10);
    sections.slice(1).forEach((s, i) => {
      expect(s.firstPage).toBe(sections[i].lastPage + 1);
    });
  });

  it('cuts a single page that is longer than a section', () => {
    const sections = splitIntoSections(['short', 'y'.repeat(250)], 100);
    expect(sections.every((s) => s.text.length <= 100)).toBe(true);
    expect(sections.map((s) => s.text).join('')).toBe(
      `short${'y'.repeat(250)}`,
    );
    expect(sections.slice(1).every((s) => s.firstPage === 2)).toBe(true);
  });

  it('splits a 1,100-page textbook into a handful of sections', () => {
    const pages = Array.from({ length: 1100 }, () => 'x'.repeat(2600));
    const sections = splitIntoSections(pages);
    expect(sections.length).toBeGreaterThan(5);
    expect(sections.length).toBeLessThan(12);
    expect(sections.every((s) => s.text.length <= 400_000)).toBe(true);
  });
});

describe('mapWithLimit', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('keeps the order and never runs more than the limit at once', async () => {
    let running = 0;
    let most = 0;
    const results = await mapWithLimit(
      [5, 1, 4, 2, 3, 1, 2],
      3,
      async (n, i) => {
        running++;
        most = Math.max(most, running);
        await wait(n);
        running--;
        return `${i}:${n}`;
      },
    );
    expect(results).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3', '5:1', '6:2']);
    expect(most).toBe(3);
  });

  it('starts nothing new after a failure, and throws it', async () => {
    const started: number[] = [];
    await expect(
      mapWithLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
        started.push(n);
        await wait(2);
        if (n === 2) throw new Error('boom');
        return n;
      }),
    ).rejects.toThrow('boom');
    expect(started.length).toBeLessThanOrEqual(3);
  });

  it('handles an empty list', async () => {
    expect(await mapWithLimit([], 4, async () => 1)).toEqual([]);
  });
});

describe('combining sections', () => {
  const sections = [
    { firstPage: 1, lastPage: 150, text: '' },
    { firstPage: 151, lastPage: 151, text: '' },
  ];

  it('labels each part with its pages for the topic merge', () => {
    const prompt = mergeSectionTopicsPrompt(sections, [
      [{ topic: 'Blood', shortDescription: 'Cells and plasma.' }],
      [{ topic: 'Heart', shortDescription: 'The pump.' }],
    ]);
    expect(prompt).toContain(
      '**PART 1 (pages 1–150)**\n- Blood: Cells and plasma.',
    );
    expect(prompt).toContain('**PART 2 (page 151)**\n- Heart: The pump.');
  });

  it('labels each part summary', () => {
    expect(sectionSummariesText(sections, ['one', 'two'])).toContain(
      '## Part 1 (pages 1–150)\none\n\n## Part 2 (page 151)\ntwo',
    );
  });

  it('drops repeated topic names when the merge is unavailable', () => {
    expect(
      dedupeTopics([
        { topic: 'Blood', shortDescription: 'a' },
        { topic: ' blood ', shortDescription: 'b' },
        { topic: 'Heart', shortDescription: 'c' },
      ]).map((t) => t.shortDescription),
    ).toEqual(['a', 'c']);
  });
});

describe('failureReason', () => {
  // The shape of an Anthropic API error.
  const apiError = Object.assign(new Error('400 {"type":"error",...}'), {
    status: 400,
    error: {
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'prompt is too long: 1050000 tokens > 1000000 maximum',
      },
    },
  });

  it("finds Claude's own message through the wrappers", () => {
    const wrapped = new HttpException('Failed to generate topics', 400, {
      cause: new HttpException('Claude: Failed to generate object', 400, {
        cause: apiError,
      }),
    });
    expect(failureReason(wrapped)).toBe(
      '400 prompt is too long: 1050000 tokens > 1000000 maximum',
    );
  });

  it('falls back to a plain error underneath', () => {
    const wrapped = new HttpException('Claude: Failed to generate text', 400, {
      cause: new Error('Claude response was truncated (max_tokens reached)'),
    });
    expect(failureReason(wrapped)).toBe(
      'Claude response was truncated (max_tokens reached)',
    );
  });

  it('has nothing to add when there is no cause', () => {
    expect(failureReason(new HttpException('Nope', 400))).toBeUndefined();
  });

  it('shows admins the reason under the general message', () => {
    const error = new HttpException(
      'Claude: Failed to generate object',
      HttpStatus.BAD_REQUEST,
      { cause: apiError },
    );
    expect(uploadFailureMessage(error)).toBe(
      'Claude: Failed to generate object (400 prompt is too long: 1050000 tokens > 1000000 maximum)',
    );
    expect(uploadFailureMessage(new Error('Drive is down'))).toBe(
      'Drive is down',
    );
  });
});
