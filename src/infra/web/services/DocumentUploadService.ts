import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { CreateCourseDocumentHandler } from 'src/business/handlers/CourseDocument/CreateCourseDocumentHandler';
import { CreateDocumentSummaryHandler } from 'src/business/handlers/DocumentSummary/CreateDocumentSummaryHandler';
import { CreateDocumentTopicHandler } from 'src/business/handlers/DocumentTopic/CreateDocumentTopicHandler';
import { CreateStoredFileHandler } from 'src/business/handlers/StoredFile/CreateStoredFileHandler';
import { googlePresentationFileFormat, pdfMimeType } from 'src/constants';
import {
  generateGenericTopicsPrompt,
  generateTopicCategorizationPrompt,
} from 'src/constants/QuestionGenerationPromptV2';
import { generateDocumentSummaryPromptV2 } from 'src/constants/V2Prompts';
import { CourseDocumentModel } from 'src/infra/db/models/CourseDocumentModel';
import { GoogleDriveService } from 'src/integrations/google/services/GoogleDriveService';
import { ILovePdfService } from 'src/integrations/i-love-pdf/services/ILovePdfService';
import { PineconeChunkService } from 'src/integrations/pinecone/services/PineconeChunksService';
import { ExtractTextService } from 'src/integrations/text-extraction/services/ExtractTextService';
import { AI } from 'src/integrations/vercel-ai/services/AI';
import { CLAUDE_CONN } from 'src/integrations/vercel-ai/services/ClaudeConn';
import { StoredFileQueryService } from 'src/query/services/StoredFileQueryService';
import { TopicsSchema } from 'src/schemas/TopicsSchema';
import { TopicV2Model } from '../models/TopicV2Model';
import { DocumentPdfService } from './easy-read/DocumentPdfService';
import { EasyReadSimplificationService } from './easy-read/EasyReadSimplificationService';
import {
  PAGES_AT_ONCE,
  SECTIONS_AT_ONCE,
  Topic,
  dedupeTopics,
  mapWithLimit,
  mergeSectionTopicsPrompt,
  sectionSummariesText,
  splitIntoSections,
} from './upload/longDocument';

/** Pinecone indexing requests sent at the same time for a long document. */
const INDEX_REQUESTS_AT_ONCE = 4;

/** The parts of an uploaded file the pipeline reads (a Multer file has them all). */
export interface UploadInput {
  buffer: Buffer;
  mimetype: string;
  originalname: string;
  size: number;
}

/**
 * Turns an uploaded file into a document in someone's account: reads the text, stores the file
 * on Google Drive, writes the summary and topics, and indexes the pages for chat and tests.
 * Used by the student upload and by admins uploading for a student.
 */
@Injectable()
export class DocumentUploadService {
  constructor(
    @Inject(ExtractTextService) private extractTextService: ExtractTextService,
    @Inject(CreateCourseDocumentHandler)
    private createCourseDocumentHandler: CreateCourseDocumentHandler,
    @Inject(PineconeChunkService)
    private pineconeChunkService: PineconeChunkService,
    @Inject(CreateDocumentTopicHandler)
    private createDocumentTopicHandler: CreateDocumentTopicHandler,
    @Inject(CreateDocumentSummaryHandler)
    private createDocumentSummaryHandler: CreateDocumentSummaryHandler,
    @Inject(GoogleDriveService) private googleDriveService: GoogleDriveService,
    @Inject(CreateStoredFileHandler)
    private createStoredFileHandler: CreateStoredFileHandler,
    @Inject(ILovePdfService) private iLovePDFService: ILovePdfService,
    @Inject(CLAUDE_CONN) private readonly claudeConn: AI,
    @Inject(StoredFileQueryService)
    private storedFileQueryService: StoredFileQueryService,
    @Inject(DocumentPdfService) private documentPdfService: DocumentPdfService,
    @Inject(EasyReadSimplificationService)
    private easyReadSimplificationService: EasyReadSimplificationService,
  ) {}

  /**
   * Easy Read: store each page's text now, so the first open doesn't download and read the file
   * again (no AI calls; pages are simplified only when Easy Read is opened). Only for files stored
   * as PDF, whose pages match the Original view. Never fails the upload.
   */
  private async savePagesForEasyRead(documentId: string, pages: string[]) {
    try {
      await this.easyReadSimplificationService.savePageText(documentId, pages);
    } catch (error) {
      console.log('Easy Read: could not save page text', error?.message);
    }
  }

  /**
   * Easy Read, after the upload has answered: files stored as Google Slides are exported to PDF
   * (free, via Drive), stored as PDF, and their page text saved. The first Easy Read open then
   * skips the conversion and the text extraction. Other formats keep converting on first view.
   */
  private async preparePdfForEasyRead(documentId: string, title: string) {
    try {
      const storedFile =
        await this.storedFileQueryService.findByDocumentId(documentId);
      if (
        !storedFile ||
        storedFile.currentFileFormat !== googlePresentationFileFormat
      ) {
        return;
      }
      const pdf = await this.documentPdfService.getPdf(storedFile);
      await this.documentPdfService.persistAsPdf(storedFile, pdf, title);
      const pages = await this.extractTextService.getChunksBasedOnFileMimeType({
        buffer: pdf,
        mimetype: pdfMimeType,
        originalName: title,
      });
      await this.easyReadSimplificationService.savePageText(documentId, pages);
    } catch (error) {
      console.log('Easy Read: could not prepare PDF', error?.message);
    }
  }

  /**
   * Adds the file to `userId`'s documents and answers once it's ready to use. Easy Read's PDF
   * copy of a slide deck is made afterwards, in the background.
   */
  async upload(file: UploadInput, userId: string) {
    let fileFormatToSaveFile = 'application/vnd.google-apps.presentation';
    const googleFileExportLimitInMegaBytes = 10 * 1024 * 1024;

    if (file.mimetype === 'application/pdf') {
      fileFormatToSaveFile = 'application/pdf';
    } else if (file.size > googleFileExportLimitInMegaBytes) {
      fileFormatToSaveFile = file.mimetype;
    }

    let fileBufferToUse = file.buffer;
    const isPPTFormat = file.mimetype === 'application/vnd.ms-powerpoint';

    if (isPPTFormat) {
      fileBufferToUse = await this.iLovePDFService.processFileBasedOnTool(
        {
          buffer: file.buffer,
          mimetype: file.mimetype,
          originalname: file.originalname,
        },
        'officepdf',
      );

      fileFormatToSaveFile = 'application/pdf';
    }

    const chunks = await this.extractTextService.getChunksBasedOnFileMimeType({
      buffer: fileBufferToUse,
      mimetype: isPPTFormat ? 'application/pdf' : file.mimetype,
      originalName: file.originalname,
    });

    const uploadFileToGoogleAndSaveStoredFile = async () => {
      const uploadedGoogleDriveFile = await this.googleDriveService.uploadFile({
        file: fileBufferToUse,
        originalFileName: file.originalname,
        mimetype: file.mimetype,
        mimeTypeToSaveAs: fileFormatToSaveFile,
      });
      await this.createStoredFileHandler.handle({
        documentId: createdDocument.data.id,
        originalFileId: uploadedGoogleDriveFile.fileId,
        currentFileFormat: fileFormatToSaveFile,
      });
    };

    const createDocSummary = async () => {
      const summaryInfo = await this.summarizeDocumentV2(chunks);
      await this.createDocumentSummaryHandler.handle({
        documentId: createdDocument.data.id,
        summary: summaryInfo,
        userId,
      });

      return summaryInfo;
    };

    const createdDocument = await this.createCourseDocumentHandler.handle({
      payload: {
        title: file.originalname,
        userId,
        courseId: '',
        fileId: '',
      },
    });
    const summaryCreationPromise = createDocSummary();
    const uploadGoogleDrivePromise = uploadFileToGoogleAndSaveStoredFile();
    // Both run while the topics are made, and are awaited only at the end. Mark them handled now:
    // if one fails before then, or the topics fail first and they're never awaited, an unhandled
    // rejection would crash the whole server. Awaiting them below still throws their error.
    summaryCreationPromise.catch(() => undefined);
    uploadGoogleDrivePromise.catch(() => undefined);

    try {
      const topics = await this.generateDocumentTopicV3(
        chunks,
        createdDocument.data.id,
        userId,
      );

      if (chunks.length < this.extractTextService.MAX_CHUNKS) {
        await this.pineconeChunkService.upsertChunks(
          chunks.filter((c) => c.trim().length),
          createdDocument.data.id,
        );
      } else {
        const splitChunks: string[][] = [];
        const maxChunks = this.extractTextService.MAX_CHUNKS;

        for (let i = 0; i < chunks.length; i += maxChunks) {
          // without empty chunks
          splitChunks.push(
            chunks
              .slice(i, i + maxChunks)
              .filter((chunk) => chunk.trim().length),
          );
        }

        const startIndexes: number[] = [];
        splitChunks.reduce((start, group) => {
          startIndexes.push(start);
          return start + group.length;
        }, 0);

        await mapWithLimit(
          splitChunks,
          INDEX_REQUESTS_AT_ONCE,
          (group, index) =>
            this.pineconeChunkService.upsertChunks(
              group,
              createdDocument.data.id,
              startIndexes[index],
            ),
        );
      }

      const storedAsPdf = fileFormatToSaveFile === pdfMimeType;
      const [summaryInfo] = await Promise.all([
        summaryCreationPromise,
        uploadGoogleDrivePromise,
        storedAsPdf
          ? this.savePagesForEasyRead(createdDocument.data.id, chunks)
          : Promise.resolve(),
      ]);

      // The topics are saved once, here, after everything else has worked: a failed upload leaves
      // no topic rows behind.
      const savedTopics = await this.createDocumentTopicHandler.handle({
        payload: topics.map((t) => {
          return {
            documentId: createdDocument.data.id,
            title: t.title,
            endPage: t.endPage,
            startPage: t.startPage,
            shortDescription: t.shortDescription,
            userId,
          };
        }),
      });

      if (!storedAsPdf) {
        setImmediate(() =>
          this.preparePdfForEasyRead(
            createdDocument.data.id,
            file.originalname,
          ),
        );
      }

      return {
        documentId: createdDocument.data.id as string,
        fileId: 'not yet set',
        topics: Array.from(new Set(savedTopics.data.data.map((t) => t.title))),
        topicsWithPages: savedTopics.data.data,
        summary: summaryInfo,
      };
    } catch (error) {
      await this.discardUnfinished(createdDocument.data.id, userId);
      throw error;
    }
  }

  /**
   * A document whose upload failed comes back out of the account (the same soft delete as the
   * student deleting it), so they aren't left with an empty one. Never throws.
   */
  private async discardUnfinished(documentId: string, userId: string) {
    try {
      await CourseDocumentModel.update(
        { isDeleted: true },
        { where: { id: documentId, userId } },
      );
    } catch (error) {
      console.log(
        'Upload: could not remove the unfinished document',
        documentId,
        error?.message,
      );
    }
  }

  /** Summarises the whole document; a long one section by section, then from those summaries. */
  private async summarizeDocumentV2(pages: string[]) {
    const summarize = (sourceText: string) =>
      this.claudeConn.generateText({
        prompt: generateDocumentSummaryPromptV2(sourceText),
      });
    try {
      const sections = splitIntoSections(pages);
      if (sections.length === 1) return await summarize(sections[0].text);

      const summaries = await mapWithLimit(sections, SECTIONS_AT_ONCE, (s) =>
        summarize(s.text),
      );
      return await summarize(sectionSummariesText(sections, summaries));
    } catch (error) {
      throw new HttpException(
        error.message ?? 'Failed to summarize doc',
        error.status ?? HttpStatus.BAD_REQUEST,
        { cause: error },
      );
    }
  }

  /**
   * The document's chapter-level topics. A long document is read section by section and the
   * topics of all sections combined into one list.
   */
  private async genericTopicsFor(pages: string[]): Promise<Topic[]> {
    const topicsIn = async (prompt: string) => {
      const response = await this.claudeConn.generateObject({
        prompt,
        schemaName: 'Topics',
        schema: TopicsSchema,
        schemaDescription: 'Topics for study material',
      });
      return (response.object.topics ?? []) as Topic[];
    };

    const sections = splitIntoSections(pages);
    if (sections.length === 1) {
      return topicsIn(generateGenericTopicsPrompt(sections[0].text));
    }

    const lists = await mapWithLimit(sections, SECTIONS_AT_ONCE, (s) =>
      topicsIn(generateGenericTopicsPrompt(s.text)),
    );
    try {
      const merged = await topicsIn(mergeSectionTopicsPrompt(sections, lists));
      if (merged.length) return merged;
    } catch (error) {
      console.log(
        'Upload: could not combine the topics of each section; keeping them as they are',
        error?.message,
      );
    }
    return dedupeTopics(lists.flat());
  }

  private async generateDocumentTopicV3(
    documentByPages: string[],
    documentId: string,
    userId: string,
  ): Promise<TopicV2Model[]> {
    try {
      /**
       * generate generic topics
       * tag each page with one of them, a few pages at a time
       */

      const genericTopics = await this.genericTopicsFor(documentByPages);
      const topicNames = genericTopics.map((t) => t.topic.toLowerCase());
      const totalPages = documentByPages.length;
      const flattenedTopicsArr = await mapWithLimit(
        documentByPages,
        PAGES_AT_ONCE,
        async (pageItem, index) => {
          if (!pageItem.trim().length) return 'empty page';
          return this.claudeConn.generateText({
            prompt: generateTopicCategorizationPrompt({
              genericTopics: topicNames,
              previousPageText:
                index === 0
                  ? 'Unavailable as page is the first page'
                  : documentByPages[index - 1],
              nextPageText:
                index === totalPages - 1
                  ? 'Unavailable as page is the last page'
                  : documentByPages[index + 1],
              pageNumber: index + 1,
              pageText: pageItem,
              totalPages,
            }),
          });
        },
      );

      const topicsWithStartAndEndPage: TopicV2Model[] = [];
      flattenedTopicsArr.forEach((topic, index) => {
        const shortDescription =
          genericTopics.find(
            (gt) =>
              gt.topic.toLowerCase().trim() === topic.toLowerCase().trim(),
          )?.shortDescription || null;
        const topicModel: TopicV2Model = {
          startPage: index + 1,
          endPage: index + 1,
          title: topic.toLowerCase().trim(),
          shortDescription,
          documentId,
          userId,
        };

        if (!topicsWithStartAndEndPage.length) {
          topicsWithStartAndEndPage.push(topicModel);
        } else {
          const isPreviousPageSameTopic =
            flattenedTopicsArr[index - 1].toLowerCase() === topic.toLowerCase();

          if (isPreviousPageSameTopic) {
            topicsWithStartAndEndPage[topicsWithStartAndEndPage.length - 1]
              .endPage++;
          } else {
            topicsWithStartAndEndPage.push(topicModel);
          }
        }
      });

      return topicsWithStartAndEndPage;
    } catch (error) {
      throw new HttpException(
        error.message ?? 'Failed to generate topics',
        error.status ?? HttpStatus.BAD_REQUEST,
        { cause: error },
      );
    }
  }
}
