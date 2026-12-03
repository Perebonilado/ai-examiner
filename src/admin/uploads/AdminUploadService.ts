import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Op } from 'sequelize';
import { EnvironmentVariables } from 'src/EnvironmentVariables';
import { CourseDocumentModel } from 'src/infra/db/models/CourseDocumentModel';
import { UserModel } from 'src/infra/db/models/UserModel';
import { UserRole } from 'src/infra/web/models/UserRole';
import {
  DocumentUploadService,
  UploadInput,
} from 'src/infra/web/services/DocumentUploadService';
import { UserPermissionService } from 'src/infra/web/services/UserPermissionService';
import { failureReason } from 'src/integrations/vercel-ai/services/ClaudeConn';
import { MailerService } from 'src/integrations/mailer/services/MailerService';
import { documentAddedEmail } from 'src/integrations/mailer/templates/emails';
import { AdminUploadModel } from '../models/AdminUploadModel';

/** Files held in memory while they wait their turn (one file is always accepted). */
const MAX_WAITING_BYTES = 600 * 1024 * 1024;
/** The app's own fallback when a plan doesn't set one (UploadFileBox). */
const DEFAULT_LIMIT_MB = 10;
const MB = 1024 * 1024;
/** An upload still "processing" after this long was cut off (the server restarted). */
const STALE_MS = 45 * 60 * 1000;

/** What the text reader handles, by extension. Browsers report some types inconsistently. */
const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
  txt: 'text/plain',
};

export const fileTypeOf = (name: string) => {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  return FILE_TYPES[ext] ?? null;
};

const withoutExtension = (name: string) =>
  name.replace(/\.[a-z0-9]{1,5}$/i, '');

const fullName = (u?: { firstName?: string; lastName?: string } | null) =>
  [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim();

const badRequest = (message: string, status = HttpStatus.BAD_REQUEST) =>
  new HttpException({ message }, status);

const planLabel = (planType?: string | null) =>
  planType ? planType[0].toUpperCase() + planType.slice(1) : 'current';

/** Why a file is too big for this student's plan, or null when it fits. */
export const tooLargeFor = (
  bytes: number,
  limit: { maxMb: number; plan: string },
  firstName?: string | null,
) => {
  if (bytes <= limit.maxMb * MB) return null;
  // Some names are stored with stray spaces.
  const name = firstName?.trim();
  return `This file is ${(bytes / MB).toFixed(1)} MB. ${
    name ? `${name}'s` : 'Their'
  } ${planLabel(limit.plan)} plan allows files up to ${limit.maxMb} MB.`;
};

/**
 * What the admin sees on a failed upload: the pipeline's message plus, when there is one, the
 * reason underneath it (Claude's own error), which the student-facing message leaves out.
 */
export const uploadFailureMessage = (error: any) => {
  const message = String(error?.message || 'Something went wrong.');
  const reason = failureReason(error);
  return reason && !message.includes(reason)
    ? `${message} (${reason})`
    : message;
};

/**
 * Admins adding documents to a student's account. Each file goes through the same pipeline as a
 * student's own upload, one at a time in the background, so the page answers at once and the
 * admin can leave it.
 */
@Injectable()
export class AdminUploadService {
  private queue: Promise<void> = Promise.resolve();
  private waitingBytes = 0;

  constructor(
    @Inject(DocumentUploadService) private documents: DocumentUploadService,
    @Inject(MailerService) private mailer: MailerService,
    @Inject(UserPermissionService)
    private permissions: UserPermissionService,
  ) {}

  /** The student's file size limit: the same one their own upload screen applies. */
  async limitFor(userId: string) {
    let permission: Awaited<ReturnType<UserPermissionService['forUser']>>;
    try {
      permission = await this.permissions.forUser(userId);
    } catch (error) {
      console.log('Admin upload: could not read the plan', error?.message);
      throw badRequest(
        "Couldn't check this student's plan. Try again in a moment.",
        HttpStatus.BAD_GATEWAY,
      );
    }
    const raw = Number(
      (permission?.permissions as { maxFileSizeAllowed?: unknown } | null)
        ?.maxFileSizeAllowed,
    );
    return {
      maxMb: Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_LIMIT_MB,
      plan: String(permission?.planType || 'free'),
    };
  }

  async start(opts: {
    file?: Express.Multer.File;
    userId?: string;
    notify?: boolean;
    by: string;
  }) {
    const { file, userId, by } = opts;
    if (!file?.buffer?.length) throw badRequest('Choose a file to upload.');
    const mimetype = fileTypeOf(file.originalname);
    if (!mimetype)
      throw badRequest(
        'AI Examiner reads PDF, Word (.docx), PowerPoint (.pptx or .ppt) and text files. Save .doc files as .docx or PDF first.',
      );
    if (!userId) throw badRequest('Choose the student to upload for.');

    const student = await UserModel.findByPk(userId);
    if (!student)
      throw badRequest('That student no longer exists.', HttpStatus.NOT_FOUND);
    if (student.role === UserRole.Guest)
      throw badRequest(
        "Guests don't have an account to add documents to. They need to sign up first.",
      );
    const tooLarge = tooLargeFor(
      file.size,
      await this.limitFor(student.id),
      student.firstName,
    );
    if (tooLarge) throw badRequest(tooLarge);
    if (
      this.waitingBytes > 0 &&
      this.waitingBytes + file.size > MAX_WAITING_BYTES
    )
      throw badRequest(
        'Too many files are waiting. Upload this one again when the others finish.',
        HttpStatus.TOO_MANY_REQUESTS,
      );

    const row = await AdminUploadModel.create({
      id: randomUUID(),
      userId,
      documentId: null,
      fileName: file.originalname.slice(0, 255),
      fileSize: file.size,
      status: 'processing',
      error: null,
      notify: !!opts.notify && !!student.email,
      notifiedOn: null,
      uploadedBy: by,
      createdOn: new Date(),
      finishedOn: null,
      removedBy: null,
      removedOn: null,
    } as AdminUploadModel);

    const input: UploadInput = {
      buffer: file.buffer,
      mimetype,
      originalname: file.originalname,
      size: file.size,
    };
    this.waitingBytes += file.size;
    this.queue = this.queue.then(async () => {
      try {
        await this.process(row.id, input, userId);
      } finally {
        this.waitingBytes -= file.size;
      }
    });

    return (await this.list({ id: row.id }))[0];
  }

  private async process(id: string, input: UploadInput, userId: string) {
    try {
      const result = await this.documents.upload(input, userId);
      await AdminUploadModel.update(
        {
          status: 'ready',
          documentId: result.documentId,
          finishedOn: new Date(),
        },
        { where: { id } },
      );
    } catch (error) {
      const message = uploadFailureMessage(error);
      console.log('Admin upload failed', id, message);
      await AdminUploadModel.update(
        {
          status: 'failed',
          error: message.slice(0, 500),
          finishedOn: new Date(),
        },
        { where: { id } },
      ).catch(() => undefined);
      return;
    }
    await this.notify(id);
  }

  /** Emails the student that their document is ready, if the admin asked. Never fails the upload. */
  private async notify(id: string) {
    try {
      const row = await AdminUploadModel.findByPk(id);
      if (!row?.notify || !row.documentId) return;
      const student = await UserModel.findByPk(row.userId);
      if (!student?.email) return;
      const base = (
        EnvironmentVariables.config.frontendBaseUrl || 'https://aiexaminer.app'
      ).replace(/\/+$/, '');
      const email = documentAddedEmail({
        firstName: student.firstName?.trim(),
        title: withoutExtension(row.fileName),
        documentUrl: `${base}/documents/${encodeURIComponent(row.documentId)}`,
      });
      await this.mailer.sendEmail({
        subject: email.subject,
        receiverEmail: student.email,
        text: email.text,
        html: email.html,
      });
      await AdminUploadModel.update(
        { notifiedOn: new Date() },
        { where: { id } },
      );
    } catch (error) {
      console.log('Admin upload: could not email the student', error?.message);
    }
  }

  /** Takes a finished upload out of the student's account again, as if they deleted it. */
  async remove(id: string, by: string) {
    const row = await AdminUploadModel.findByPk(id);
    if (!row)
      throw badRequest('That upload no longer exists.', HttpStatus.NOT_FOUND);
    if (row.status !== 'ready' || !row.documentId)
      throw badRequest('Only finished uploads can be removed.');
    await CourseDocumentModel.update(
      { isDeleted: true },
      { where: { id: row.documentId, userId: row.userId } },
    );
    await row.update({
      status: 'removed',
      removedBy: by,
      removedOn: new Date(),
    });
    return (await this.list({ id }))[0];
  }

  /** The newest uploads, with the student's and admins' names. */
  async list(filter: { userId?: string; id?: string } = {}) {
    const where = filter.id
      ? { id: filter.id }
      : filter.userId
        ? { userId: filter.userId }
        : {};
    const rows = await AdminUploadModel.findAll({
      where,
      order: [['createdOn', 'DESC']],
      limit: 100,
    });
    if (!rows.length) return [];

    const userIds = [...new Set(rows.map((r) => r.userId))];
    const adminEmails = [
      ...new Set(
        rows.flatMap((r) => [r.uploadedBy, r.removedBy]).filter(Boolean),
      ),
    ] as string[];
    const documentIds = rows
      .map((r) => r.documentId)
      .filter(Boolean) as string[];

    const [students, admins, documents] = await Promise.all([
      UserModel.findAll({
        where: { id: { [Op.in]: userIds } },
        attributes: ['id', 'firstName', 'lastName', 'email'],
      }),
      adminEmails.length
        ? UserModel.findAll({
            where: { email: { [Op.in]: adminEmails } },
            attributes: ['firstName', 'lastName', 'email'],
          })
        : Promise.resolve([] as UserModel[]),
      documentIds.length
        ? CourseDocumentModel.findAll({
            where: { id: { [Op.in]: documentIds } },
            attributes: ['id', 'isDeleted'],
          })
        : Promise.resolve([] as CourseDocumentModel[]),
    ]);
    const studentById = new Map(students.map((s) => [s.id, s]));
    const adminName = (email: string | null) => {
      if (!email) return null;
      const match = admins.find(
        (a) => a.email?.toLowerCase() === email.toLowerCase(),
      );
      return fullName(match) || email;
    };
    const deleted = new Set(
      documents.filter((d) => d.isDeleted).map((d) => d.id),
    );
    const now = Date.now();

    return rows.map((r) => {
      const stale =
        r.status === 'processing' &&
        now - new Date(r.createdOn).getTime() > STALE_MS;
      const student = studentById.get(r.userId);
      return {
        id: r.id,
        status: stale ? 'failed' : r.status,
        error: stale
          ? 'This upload stopped before it finished, probably because the server restarted. Upload the file again.'
          : r.error,
        fileName: r.fileName,
        fileSize: r.fileSize,
        createdOn: r.createdOn,
        finishedOn: r.finishedOn,
        student: {
          userId: r.userId,
          name: fullName(student) || student?.email || 'Deleted account',
          email: student?.email ?? null,
        },
        documentId: r.documentId,
        /** The student deleted it themselves since. */
        documentDeleted:
          r.status === 'ready' && !!r.documentId && deleted.has(r.documentId),
        notify: r.notify,
        notifiedOn: r.notifiedOn,
        uploadedBy: adminName(r.uploadedBy),
        removedBy: adminName(r.removedBy),
        removedOn: r.removedOn,
      };
    });
  }
}
