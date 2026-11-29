import {
  Table,
  Column,
  Model,
  DataType,
  BeforeCreate,
} from 'sequelize-typescript';
import { generateUUID } from 'src/utils';

export type VisualChapterSceneStatus = 'making' | 'ready' | 'failed';

/**
 * Visualize: one scene of a chapter video, in order. The same kind of scene a single page gets
 * (narration with timings and the drawing script, as JSON, plus its narration audio), written as
 * the next part of the chapter. `coverage` records which points of its checklist it explains.
 */
@Table({
  tableName: 'visual_chapter_scene',
  indexes: [
    { unique: true, fields: ['chapter_id', 'seq'] },
    {
      name: 'visual_chapter_scene_user_created',
      fields: ['user_id', 'created_on'],
    },
  ],
})
export class VisualChapterSceneModel extends Model<VisualChapterSceneModel> {
  @Column({ type: DataType.STRING, primaryKey: true })
  id: string;

  @Column({ type: DataType.STRING, field: 'chapter_id', allowNull: false })
  chapterId: string;

  /** For counting against the month's allowance. */
  @Column({ type: DataType.STRING, field: 'user_id', allowNull: false })
  userId: string;

  /** Position in the chapter, from 1. */
  @Column({ type: DataType.INTEGER, field: 'seq', allowNull: false })
  seq: number;

  /** The page numbers this scene covers, comma-separated ("7" or "7,8"). */
  @Column({ type: DataType.STRING(120), field: 'pages', allowNull: false })
  pages: string;

  @Column({
    type: DataType.STRING(16),
    field: 'status',
    allowNull: false,
    defaultValue: 'making',
  })
  status: VisualChapterSceneStatus;

  @Column({ type: DataType.STRING, field: 'title', allowNull: true })
  title: string;

  /** SceneDocument as JSON. */
  @Column({ type: DataType.TEXT('long'), field: 'scene', allowNull: true })
  scene: string;

  /** The narration, MP3. */
  @Column({ type: DataType.BLOB('medium'), field: 'audio', allowNull: true })
  audio: Buffer;

  @Column({ type: DataType.INTEGER, field: 'duration_ms', allowNull: true })
  durationMs: number;

  /** CoveredPoint[] as JSON: each point of the checklist, and when it is explained. */
  @Column({ type: DataType.TEXT('long'), field: 'coverage', allowNull: true })
  coverage: string;

  @Column({ type: DataType.DATE, field: 'updated_on', allowNull: true })
  updatedOn: Date;

  @Column({ type: DataType.DATE, field: 'created_on', allowNull: true })
  createdOn: Date;

  @BeforeCreate
  static addUUID(instance: VisualChapterSceneModel) {
    instance.id = instance.id || generateUUID();
    instance.createdOn = instance.createdOn || new Date();
    instance.updatedOn = new Date();
  }
}
