import { EmailConfirmationService } from '../auth/services/EmailConfirmationService';
import { Module } from '@nestjs/common';
import { IntegrationsModule } from 'src/integrations/IntegrationsModule';
import { QuestionsController } from './controllers/QuestionsController';
import { AuthController } from './controllers/AuthController';
import { BusinessModule } from 'src/business/BusinessModule';
import { JwtModule } from '@nestjs/jwt';
import { AuthService } from '../auth/services/AuthService';
import { QueryModule } from 'src/query/QueryModule';
import { CourseController } from './controllers/CourseController';
import { CourseDocumentController } from './controllers/CourseDocumentController';
import { GoogleStrategy } from '../auth/strategies/google.strategy';
import { DocumentTopicController } from './controllers/DocumentTopicController';
import { FileUploadController } from './controllers/FileUploadController';
import { LookUpController } from './controllers/LookUpController';
import { SubscriptionController } from './controllers/SubscriptionController';
import { PlanController } from './controllers/PlanController';
import { UserController } from './controllers/UserController';
import { PermissionController } from './controllers/PermissionController';
import { DocumentMessageController } from './controllers/DocumentMessageController';
import { QuestionProgressController } from './controllers/QuestionProgressController';
import { SpeechController } from './controllers/SpeechController';
import { PerformanceTrackingController } from './controllers/PerformanceTrackingController';
import { GoogleAuthService } from '../auth/services/GoogleAuthService';
import { CallCreditsController } from './controllers/CallCreditsController';
import { FlagContentController } from './controllers/FlagContentController';
import { PreferredLanguageController } from './controllers/PreferredLanguageController';
import { ReadingProgressController } from './controllers/ReadingProgressController';
import { EasyReadController } from './controllers/EasyReadController';
import { EasyReadAllowanceService } from './services/EasyReadAllowanceService';
import { DocumentPdfService } from './services/easy-read/DocumentPdfService';
import { EasyReadSimplificationService } from './services/easy-read/EasyReadSimplificationService';
import { InfraRepositoryModule } from '../db/InfraRepositoryModule';
import { DocumentChatService } from './services/document-chat/DocumentChatService';
import { DocumentUploadService } from './services/DocumentUploadService';
import { UserPermissionService } from './services/UserPermissionService';
import { VisualizeController } from './controllers/VisualizeController';
import { DeepDiveController } from './controllers/DeepDiveController';
import { FeatureFlagController } from 'src/features/FeatureFlagController';
import { VisualizeService } from './services/visualize/VisualizeService';
import { DeepDiveService } from './services/deep-dive/DeepDiveService';
import { VisualChapterService } from './services/visualize/VisualChapterService';

@Module({
  imports: [
    JwtModule.register({
      global: true,
    }),
    IntegrationsModule,
    BusinessModule,
    QueryModule,
    // The Easy Read simplification service writes page rows directly.
    InfraRepositoryModule,
  ],
  providers: [
    AuthService,
    EmailConfirmationService,
    GoogleStrategy,
    GoogleAuthService,
    EasyReadAllowanceService,
    DocumentPdfService,
    EasyReadSimplificationService,
    DocumentChatService,
    DocumentUploadService,
    UserPermissionService,
    VisualizeService,
    DeepDiveService,
    VisualChapterService,
  ],
  // Admins upload documents for students with the same pipeline and the student's plan limits.
  exports: [DocumentUploadService, UserPermissionService],
  controllers: [
    QuestionsController,
    AuthController,
    CourseController,
    CourseDocumentController,
    DocumentTopicController,
    FileUploadController,
    LookUpController,
    SubscriptionController,
    PlanController,
    UserController,
    PermissionController,
    DocumentMessageController,
    QuestionProgressController,
    SpeechController,
    PerformanceTrackingController,
    CallCreditsController,
    FlagContentController,
    PreferredLanguageController,
    ReadingProgressController,
    EasyReadController,
    VisualizeController,
    DeepDiveController,
    FeatureFlagController,
  ],
})
export class InfraWebModule {}
