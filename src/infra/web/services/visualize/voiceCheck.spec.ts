import { HttpException } from '@nestjs/common';
import { DocumentTopicModel } from 'src/infra/db/models/DocumentTopicModel';
import { VisualChapterModel } from 'src/infra/db/models/VisualChapterModel';
import { VisualSceneModel } from 'src/infra/db/models/VisualSceneModel';
import { forgetVoiceBalance } from './narrationVoice';
import { VisualChapterService } from './VisualChapterService';
import {
  VISUALIZE_VOICE_UNAVAILABLE,
  VisualizeService,
} from './VisualizeService';

/** The voice account answers with `remaining` credits left. */
const voiceAccount = (remaining: number) =>
  jest.fn(async () => ({
    ok: true,
    json: async () => ({
      character_count: 10000 - remaining,
      character_limit: 10000,
    }),
  })) as unknown as typeof fetch;

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof HttpException
      ? (error.getResponse() as any).code
      : String(error);
  }
};

describe('Visualize checks the voice account before drawing', () => {
  const realFetch = global.fetch;
  const document = { id: 'doc-1', title: 'Photosynthesis' } as any;
  let pages: { findPageTexts: jest.Mock };
  let service: VisualizeService;

  beforeEach(() => {
    process.env.ELEVENLABS_API_KEY = 'test-key';
    forgetVoiceBalance();
    pages = {
      findPageTexts: jest.fn(async () => [
        { pageNumber: 1, sourceText: 'Light reactions.' },
      ]),
    };
    service = new VisualizeService(
      {} as any,
      pages as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    jest.spyOn(service, 'allowance').mockResolvedValue({
      paid: true,
      unlimited: false,
      limit: 30,
      used: 0,
      remaining: 30,
      resetsOn: '',
    } as any);
    jest
      .spyOn(service.constructor.prototype as any, 'make')
      .mockResolvedValue(undefined);
    jest
      .spyOn(VisualSceneModel, 'create')
      .mockResolvedValue({ id: 'row-1' } as any);
    jest.spyOn(VisualSceneModel, 'update').mockResolvedValue([1] as any);
  });

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  it('turns a new page away, before reading the page or saving anything, when the voice cannot pay', async () => {
    global.fetch = voiceAccount(368);
    jest.spyOn(VisualSceneModel, 'findOne').mockResolvedValue(null);
    expect(await codeOf(service.start(document, 'user-1', 1))).toBe(
      VISUALIZE_VOICE_UNAVAILABLE,
    );
    expect(pages.findPageTexts).not.toHaveBeenCalled();
    expect(VisualSceneModel.create).not.toHaveBeenCalled();
  });

  it('turns away making a failed page again', async () => {
    global.fetch = voiceAccount(368);
    jest.spyOn(VisualSceneModel, 'findOne').mockResolvedValue({
      id: 'row-1',
      pageNumber: 1,
      status: 'failed',
    } as any);
    expect(await codeOf(service.start(document, 'user-1', 1, true))).toBe(
      VISUALIZE_VOICE_UNAVAILABLE,
    );
    expect(VisualSceneModel.update).not.toHaveBeenCalled();
  });

  it('still plays a video that is already made, without asking the voice service', async () => {
    const fetchMock = voiceAccount(0);
    global.fetch = fetchMock;
    jest.spyOn(VisualSceneModel, 'findOne').mockResolvedValue({
      id: 'row-1',
      pageNumber: 1,
      status: 'ready',
      title: 'Light',
    } as any);
    expect(await service.start(document, 'user-1', 1)).toEqual(
      expect.objectContaining({ status: 'ready' }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('starts making the page when the voice can pay', async () => {
    global.fetch = voiceAccount(5000);
    jest.spyOn(VisualSceneModel, 'findOne').mockResolvedValue(null);
    expect(await service.start(document, 'user-1', 1)).toEqual(
      expect.objectContaining({ status: 'making' }),
    );
    expect(VisualSceneModel.create).toHaveBeenCalled();
  });

  it('prices a chapter at a narration per page', async () => {
    const chapters = new VisualChapterService(pages as any, service, {} as any);
    jest.spyOn(DocumentTopicModel, 'findOne').mockResolvedValue({
      id: 7,
      title: 'Light reactions',
      startPage: 1,
      endPage: 12,
    } as any);
    jest.spyOn(VisualChapterModel, 'findOne').mockResolvedValue(null);
    // Enough for one page's narration (595) but not twelve (7,140).
    global.fetch = voiceAccount(3000);
    expect(await codeOf(chapters.start(document, 'user-1', '7'))).toBe(
      VISUALIZE_VOICE_UNAVAILABLE,
    );
    expect(pages.findPageTexts).not.toHaveBeenCalled();
  });
});
