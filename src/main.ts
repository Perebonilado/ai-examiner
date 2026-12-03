import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { EnvironmentVariables } from './EnvironmentVariables';
import * as cookieParser from 'cookie-parser';

// A promise that fails with nothing waiting on it would otherwise stop the whole server, and every
// student's requests with it. Log it instead.
process.on('unhandledRejection', (reason: any) => {
  console.error(
    'Unhandled promise rejection:',
    reason?.stack ?? reason?.message ?? reason,
  );
});

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.enableCors();
  await app.listen(EnvironmentVariables.config.port || 3000, '0.0.0.0', () => {
    console.log(`Server running on port: ${EnvironmentVariables.config.port}`);
  });
}
bootstrap();
