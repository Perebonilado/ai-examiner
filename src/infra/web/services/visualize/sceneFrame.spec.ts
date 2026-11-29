import * as fs from 'fs';
import * as path from 'path';

/** The server's copy of the scene runtime must be the app's, word for word. */
describe('scene frame', () => {
  const appFile = path.resolve(
    __dirname,
    '../../../../../../ai-examiner-frontend/@modules/questions/EasyRead/Visualize/sceneRuntime.ts',
  );
  const body = (text: string) =>
    text.slice(text.indexOf('/**\n * Visualize: the page that runs inside'));

  (fs.existsSync(appFile) ? it : it.skip)('matches the app runtime', () => {
    const app = body(fs.readFileSync(appFile, 'utf8'));
    const server = body(
      fs.readFileSync(path.join(__dirname, 'sceneFrame.ts'), 'utf8'),
    );
    expect(server).toBe(app);
  });
});
