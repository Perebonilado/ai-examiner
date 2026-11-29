import { Column, DataType, Model, Table } from 'sequelize-typescript';

/**
 * Who a feature is switched on for. One row per feature; a feature with no row is off.
 * Changed from the admin dashboard (Features).
 */
@Table({ tableName: 'feature_flag' })
export class FeatureFlagModel extends Model<FeatureFlagModel> {
  @Column({ type: DataType.STRING(64), primaryKey: true })
  key: string;

  /** 'off' (nobody), 'users' (only the people listed) or 'all' (everyone). */
  @Column({ type: DataType.STRING(8), allowNull: false, defaultValue: 'off' })
  mode: string;

  /** The people it is on for when mode is 'users': a JSON list of lower-case emails. */
  @Column({ type: DataType.TEXT('medium'), allowNull: true })
  emails: string | null;

  @Column({ type: DataType.STRING(191), field: 'updated_by', allowNull: true })
  updatedBy: string | null;

  @Column({ type: DataType.DATE, field: 'updated_on', allowNull: false })
  updatedOn: Date;
}
