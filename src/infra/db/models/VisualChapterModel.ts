import {
  Table,
  Column,
  Model,
  DataType,
  BeforeCreate,
} from 'sequelize-typescript';
import { generateUUID } from 'src/utils';

export type VisualChapterStatus = 'making' | 'ready' | 'failed';
/** What the maker is doing, shown to the student while they wait. */
export type VisualChapterStep = 'planning' | 'drawing' | 'finishing';

/**
 * Visualize: one row per chapter (a topic of the document) that has been made into one continuous
 * video. Holds the plan: the scenes in order, and the checklist of points each scene must explain.
 * The scenes themselves are in visual_chapter_scene.
 */
@Table({
  tableName: 'visual_chapter',
  indexes: [{ unique: true, fields: ['document_id', 'topic_id', 'version'] }],
})
export class VisualChapterModel extends Model<VisualChapterModel> {
  @Column({ type: DataType.STRING, primaryKey: true })
  id: string;

  @Column({ type: DataType.STRING, field: 'document_id', allowNull: false })
  documentId: string;

  @Column({ type: DataType.STRING, field: 'user_id', allowNull: false })
  userId: string;

  /** The document_topic this chapter is. */
  @Column({ type: DataType.STRING, field: 'topic_id', allowNull: false })
  topicId: string;

  /** Goes up when the scene format changes, so old chapters are left alone and new ones are made. */
  @Column({
    type: DataType.INTEGER,
    field: 'version',
    allowNull: false,
    defaultValue: 1,
  })
  version: number;

  @Column({
    type: DataType.STRING(16),
    field: 'status',
    allowNull: false,
    defaultValue: 'making',
  })
  status: VisualChapterStatus;

  @Column({ type: DataType.STRING(16), field: 'step', allowNull: true })
  step: VisualChapterStep;

  @Column({ type: DataType.STRING, field: 'title', allowNull: true })
  title: string;

  @Column({ type: DataType.INTEGER, field: 'start_page', allowNull: false })
  startPage: number;

  @Column({ type: DataType.INTEGER, field: 'end_page', allowNull: false })
  endPage: number;

  /** Shown when it failed, in plain words. */
  @Column({ type: DataType.STRING(400), field: 'reason', allowNull: true })
  reason: string;

  /** The settled plan (ChapterPlan), as JSON. */
  @Column({ type: DataType.TEXT('long'), field: 'plan', allowNull: true })
  plan: string;

  @Column({
    type: DataType.INTEGER,
    field: 'scenes_total',
    allowNull: false,
    defaultValue: 0,
  })
  scenesTotal: number;

  @Column({
    type: DataType.INTEGER,
    field: 'scenes_done',
    allowNull: false,
    defaultValue: 0,
  })
  scenesDone: number;

  @Column({ type: DataType.INTEGER, field: 'duration_ms', allowNull: true })
  durationMs: number;

  @Column({ type: DataType.INTEGER, field: 'input_tokens', allowNull: true })
  inputTokens: number;

  @Column({ type: DataType.INTEGER, field: 'output_tokens', allowNull: true })
  outputTokens: number;

  @Column({ type: DataType.DATE, field: 'updated_on', allowNull: true })
  updatedOn: Date;

  @Column({ type: DataType.DATE, field: 'created_on', allowNull: true })
  createdOn: Date;

  @BeforeCreate
  static addUUID(instance: VisualChapterModel) {
    instance.id = instance.id || generateUUID();
    instance.createdOn = instance.createdOn || new Date();
    instance.updatedOn = new Date();
  }
}
