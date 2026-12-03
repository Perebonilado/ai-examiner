import { CourseDocumentModel } from 'src/infra/db/models/CourseDocumentModel';
import { DocumentUploadService } from './DocumentUploadService';
import { PAGES_AT_ONCE } from './upload/longDocument';

const pdf = {
  buffer: Buffer.from('pdf'),
  mimetype: 'application/pdf',
  originalname: 'Physiology.pdf',
  size: 3,
};

const isSummary = (prompt: string) => prompt.includes('# Summary Instructions');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The upload service with every outside service faked. */
function setUp(pages: string[]) {
  const claude = {
    generateObject: jest.fn<Promise<{ object: any }>, [{ prompt: string }]>(
      async () => ({
        object: {
          topics: [{ topic: 'Blood', shortDescription: 'Blood cells.' }],
        },
      }),
    ),
    generateText: jest.fn(async ({ prompt }: { prompt: string }) =>
      isSummary(prompt) ? 'A summary.' : 'blood',
    ),
  };
  const topicsHandler = {
    handle: jest.fn(async () => ({ data: { data: [{ title: 'blood' }] } })),
  };
  const deps = {
    extract: {
      MAX_CHUNKS: 90,
      getChunksBasedOnFileMimeType: jest.fn(async () => pages),
    },
    createDocument: {
      handle: jest.fn(async () => ({ data: { id: 'doc-1' } })),
    },
    pinecone: {
      upsertChunks: jest.fn<Promise<object>, [string[], string, number?]>(
        async () => ({}),
      ),
    },
    topicsHandler,
    summaryHandler: { handle: jest.fn(async () => ({})) },
    drive: { uploadFile: jest.fn(async () => ({ fileId: 'file-1' })) },
    storedFile: { handle: jest.fn(async () => ({})) },
    easyRead: { savePageText: jest.fn(async () => undefined) },
    claude,
  };
  const service = new DocumentUploadService(
    deps.extract as any,
    deps.createDocument as any,
    deps.pinecone as any,
    deps.topicsHandler as any,
    deps.summaryHandler as any,
    deps.drive as any,
    deps.storedFile as any,
    {} as any,
    claude as any,
    {} as any,
    {} as any,
    deps.easyRead as any,
  );
  return { service, ...deps };
}

describe('DocumentUploadService.upload', () => {
  let removeDocument: jest.SpyInstance;
  let unhandled: jest.Mock;

  beforeEach(() => {
    removeDocument = jest
      .spyOn(CourseDocumentModel, 'update')
      .mockResolvedValue([1] as any);
    unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    jest.restoreAllMocks();
  });

  /** Lets any rejection nobody handled be reported. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    await wait(5);
  };

  it('fails cleanly when the summary fails while the topics are still being made', async () => {
    const { service, claude } = setUp(['page one', 'page two']);
    claude.generateText.mockImplementation(async ({ prompt }) => {
      if (isSummary(prompt)) throw new Error('summary failed');
      await wait(20);
      return 'blood';
    });

    await expect(service.upload(pdf, 'user-1')).rejects.toThrow(
      'summary failed',
    );
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(removeDocument).toHaveBeenCalledWith(
      { isDeleted: true },
      { where: { id: 'doc-1', userId: 'user-1' } },
    );
  });

  it('fails cleanly when the topics fail and the summary fails after', async () => {
    const { service, claude } = setUp(['page one', 'page two']);
    claude.generateObject.mockRejectedValue(new Error('topics failed'));
    claude.generateText.mockImplementation(async () => {
      await wait(20);
      throw new Error('summary failed');
    });

    await expect(service.upload(pdf, 'user-1')).rejects.toThrow(
      'topics failed',
    );
    await wait(40);
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(removeDocument).toHaveBeenCalledTimes(1);
  });

  it('keeps a finished document', async () => {
    const { service } = setUp(['page one', 'page two']);
    const result = await service.upload(pdf, 'user-1');
    expect(result.documentId).toBe('doc-1');
    expect(result.summary).toBe('A summary.');
    expect(removeDocument).not.toHaveBeenCalled();
  });

  it('saves the topics once, for short and long documents', async () => {
    for (const pageCount of [3, 200]) {
      const pages = Array.from({ length: pageCount }, (_, i) => `page ${i}`);
      const { service, topicsHandler } = setUp(pages);
      await service.upload(pdf, 'user-1');

      expect(topicsHandler.handle).toHaveBeenCalledTimes(1);
      const [{ payload }] = topicsHandler.handle.mock.calls[0] as any;
      // Every page is tagged "blood", so the whole document is one topic range.
      expect(payload).toEqual([
        expect.objectContaining({
          title: 'blood',
          startPage: 1,
          endPage: pageCount,
          documentId: 'doc-1',
          userId: 'user-1',
        }),
      ]);
    }
  });

  it('saves no topics when the upload fails', async () => {
    const { service, claude, topicsHandler } = setUp(['page one', 'page two']);
    claude.generateText.mockImplementation(async ({ prompt }) => {
      if (isSummary(prompt)) throw new Error('summary failed');
      return 'blood';
    });

    await expect(service.upload(pdf, 'user-1')).rejects.toThrow(
      'summary failed',
    );
    expect(topicsHandler.handle).not.toHaveBeenCalled();
  });

  it('reads a short document in one request, as before', async () => {
    const pages = ['page one', 'page two', 'page three'];
    const { service, claude } = setUp(pages);
    await service.upload(pdf, 'user-1');

    expect(claude.generateObject).toHaveBeenCalledTimes(1);
    expect(claude.generateObject.mock.calls[0][0].prompt).toContain(
      pages.join('\n'),
    );
    const summaries = claude.generateText.mock.calls.filter(([a]) =>
      isSummary(a.prompt),
    );
    expect(summaries).toHaveLength(1);
  });

  it('reads a long document in sections and combines them', async () => {
    // 6 pages of 150,000 characters: three sections of two pages.
    const pages = Array.from(
      { length: 6 },
      (_, i) => `PAGE-${i + 1} ${'x'.repeat(150_000)}`,
    );
    const { service, claude } = setUp(pages);
    await service.upload(pdf, 'user-1');

    const objectPrompts = claude.generateObject.mock.calls.map(
      ([a]) => a.prompt as string,
    );
    // Three sections, then one request that combines their topics.
    expect(objectPrompts).toHaveLength(4);
    expect(objectPrompts[0]).toContain('PAGE-1');
    expect(objectPrompts[0]).not.toContain('PAGE-3');
    expect(objectPrompts[3]).toContain('**PART 3 (pages 5–6)**');
    expect(objectPrompts.every((p) => p.length < 400_000 + 5_000)).toBe(true);

    const summaryPrompts = claude.generateText.mock.calls
      .map(([a]) => a.prompt as string)
      .filter(isSummary);
    // Three section summaries, then the summary of the whole from those.
    expect(summaryPrompts).toHaveLength(4);
    expect(summaryPrompts[3]).toContain('## Part 2 (pages 3–4)\nA summary.');
  });

  it('keeps the combined topics when the combining request fails', async () => {
    const pages = Array.from({ length: 4 }, () => 'x'.repeat(150_000));
    const { service, claude } = setUp(pages);
    claude.generateObject
      .mockResolvedValueOnce({
        object: { topics: [{ topic: 'Blood', shortDescription: 'a' }] },
      })
      .mockResolvedValueOnce({
        object: {
          topics: [
            { topic: 'blood', shortDescription: 'b' },
            { topic: 'Heart', shortDescription: 'c' },
          ],
        },
      })
      .mockRejectedValueOnce(new Error('merge failed'));

    await service.upload(pdf, 'user-1');
    const tagPrompt = claude.generateText.mock.calls
      .map(([a]) => a.prompt as string)
      .find((p) => !isSummary(p))!;
    expect(tagPrompt).toContain('heart');
  });

  it('tags pages a few at a time, each with its real neighbours', async () => {
    const pages = Array.from({ length: 40 }, (_, i) => `PAGE-${i + 1}.`);
    const { service, claude } = setUp(pages);
    let running = 0;
    let most = 0;
    claude.generateText.mockImplementation(async ({ prompt }) => {
      if (isSummary(prompt)) return 'A summary.';
      running++;
      most = Math.max(most, running);
      await wait(3);
      running--;
      return 'blood';
    });

    await service.upload(pdf, 'user-1');

    const tagPrompts = claude.generateText.mock.calls
      .map(([a]) => a.prompt as string)
      .filter((p) => !isSummary(p));
    expect(tagPrompts).toHaveLength(40);
    expect(most).toBeLessThanOrEqual(PAGES_AT_ONCE);
    // Page 10 is shown with pages 9 and 11 around it.
    const page10 = tagPrompts.find(
      (p) =>
        p.includes('PAGE-10.') &&
        p.includes('PAGE-9.') &&
        p.includes('PAGE-11.'),
    );
    expect(page10).toBeDefined();
    // The first and last pages say they have no neighbour on that side.
    expect(
      tagPrompts.some((p) =>
        p.includes('Unavailable as page is the first page'),
      ),
    ).toBe(true);
    expect(
      tagPrompts.some((p) =>
        p.includes('Unavailable as page is the last page'),
      ),
    ).toBe(true);
  });

  it('indexes a long document and waits for it', async () => {
    const pages = Array.from({ length: 200 }, (_, i) => `page ${i + 1}`);
    const { service, pinecone } = setUp(pages);
    await service.upload(pdf, 'user-1');

    // Groups of 90 pages, numbered on from where the last group ended.
    expect(
      pinecone.upsertChunks.mock.calls.map((c) => [c[0].length, c[2]]),
    ).toEqual([
      [90, 0],
      [90, 90],
      [20, 180],
    ]);
  });
});
