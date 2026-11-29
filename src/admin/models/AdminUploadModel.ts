import { Column, DataType, Model, Table } from 'sequelize-typescript';

/** `removed`: taken out of the student's account again (it was a mistake). */
export type AdminUploadStatus = 'processing' | 'ready' | 'failed' | 'removed';

/**
 * A document an admin added to a student's account. The document itself is an ordinary
 * course_document row owned by the student; this row says who added it and how it went.
 * No foreign keys, so `sequelize.sync()` can create it on deploy (as with user_activity).
 */
@Table({
  tableName: 'admin_upload',
  indexes: [
    { fields: ['created_on'] },
    { fields: ['user_id', 'created_on'] },
    { fields: ['document_id'] },
  ],
})
export class AdminUploadModel extends Model<AdminUploadModel> {
  @Column({ type: DataType.STRING(36), primaryKey: true })
  id: string;

  /** The student the document was added for. */
  @Column({ type: DataType.UUID, field: 'user_id', allowNull: false })
  userId: string;

  /** Set once the document is ready. */
  @Column({ type: DataType.STRING(64), field: 'document_id', allowNull: true })
  documentId: string | null;

  @Column({ type: DataType.STRING(255), field: 'file_name', allowNull: false })
  fileName: string;

  @Column({ type: DataType.INTEGER, field: 'file_size', allowNull: false })
  fileSize: number;

  @Column({ type: DataType.STRING(16), allowNull: false })
  status: AdminUploadStatus;

  /** Why it failed, in words an admin can act on. */
  @Column({ type: DataType.STRING(500), allowNull: true })
  error: string | null;

  /** Email the student when it's ready. */
  @Column({ type: DataType.BOOLEAN, allowNull: false, defaultValue: false })
  notify: boolean;

  @Column({ type: DataType.DATE, field: 'notified_on', allowNull: true })
  notifiedOn: Date | null;

  /** The admin's email. */
  @Column({
    type: DataType.STRING(191),
    field: 'uploaded_by',
    allowNull: false,
  })
  uploadedBy: string;

  @Column({ type: DataType.DATE, field: 'created_on', allowNull: false })
  createdOn: Date;

  @Column({ type: DataType.DATE, field: 'finished_on', allowNull: true })
  finishedOn: Date | null;

  @Column({ type: DataType.STRING(191), field: 'removed_by', allowNull: true })
  removedBy: string | null;

  @Column({ type: DataType.DATE, field: 'removed_on', allowNull: true })
  removedOn: Date | null;
}
