import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

async function bootstrap() {
  // JSON lines for CloudWatch in production; readable text on a laptop
  const json =
    (process.env.LOG_FORMAT ||
      (process.env.NODE_ENV === 'production' ? 'json' : 'pretty')) === 'json';
  const app = await NestFactory.create(AppModule, {
    logger: new ConsoleLogger({ json, colors: !json }),
  });
  configureApp(app);
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3000);
}
void bootstrap();
