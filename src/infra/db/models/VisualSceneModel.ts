import {
  Table,
  Column,
  Model,
  DataType,
  BeforeCreate,
} from 'sequelize-typescript';
import { generateUUID } from 'src/utils';

export type VisualSceneStatus = 'making' | 'ready' | 'failed' | 'not_suitable';
/** What the maker is doing, shown to the student while they wait. */
export type VisualSceneStep = 'writing' | 'checking' | 'voicing' | 'finishing';

/**
 * Visualize: one row per page of a document that has been turned into an animated illustration.
 * Holds the scene (narration with timings and the drawing script, as JSON) and its narration
 * audio. Made once per page and replayed from here. The audio lives in this table until the
 * project has a file store for it.
 */
@Table({
  tableName: 'visual_scene',
  indexes: [
    { unique: true, fields: ['document_id', 'page_number', 'version'] },
    { name: 'visual_scene_user_created', fields: ['user_id', 'created_on'] },
  ],
})
export class VisualSceneModel extends Model<VisualSceneModel> {
  @Column({ type: DataType.STRING, primaryKey: true })
  id: string;

  @Column({ type: DataType.STRING, field: 'document_id', allowNull: false })
  documentId: string;

  @Column({ type: DataType.STRING, field: 'user_id', allowNull: false })
  userId: string;

  /** 1-based. */
  @Column({ type: DataType.INTEGER, field: 'page_number', allowNull: false })
  pageNumber: number;

  /** Goes up when the scene format changes, so old scenes are left alone and new ones are made. */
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
  status: VisualSceneStatus;

  @Column({ type: DataType.STRING(16), field: 'step', allowNull: true })
  step: VisualSceneStep;

  @Column({ type: DataType.STRING, field: 'title', allowNull: true })
  title: string;

  /** Why a page was not suitable, or what went wrong (shown to the student). */
  @Column({ type: DataType.STRING(400), field: 'reason', allowNull: true })
  reason: string;

  /** JSON SceneDocument once ready. */
  @Column({ type: DataType.TEXT('long'), field: 'scene', allowNull: true })
  scene: string;

  /** The narration, MP3. */
  @Column({ type: DataType.BLOB('medium'), field: 'audio', allowNull: true })
  audio: Buffer;

  @Column({ type: DataType.INTEGER, field: 'duration_ms', allowNull: true })
  durationMs: number;

  @Column({
    type: DataType.INTEGER,
    field: 'attempts',
    allowNull: false,
    defaultValue: 0,
  })
  attempts: number;

  @Column({ type: DataType.STRING(64), field: 'model', allowNull: true })
  model: string;

  @Column({ type: DataType.INTEGER, field: 'input_tokens', allowNull: true })
  inputTokens: number;

  @Column({ type: DataType.INTEGER, field: 'output_tokens', allowNull: true })
  outputTokens: number;

  @Column({ type: DataType.DATE, field: 'updated_on', allowNull: true })
  updatedOn: Date;

  @Column({ type: DataType.DATE, field: 'created_on', allowNull: true })
  createdOn: Date;

  @BeforeCreate
  static addUUID(instance: VisualSceneModel) {
    instance.id = instance.id || generateUUID();
    instance.createdOn = instance.createdOn || new Date();
    instance.updatedOn = new Date();
  }
}
