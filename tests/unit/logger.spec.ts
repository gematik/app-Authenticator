/*
 * Copyright 2026, gematik GmbH
 *
 * Licensed under the EUPL, Version 1.2 or - as soon they will be approved by the
 * European Commission – subsequent versions of the EUPL (the "Licence").
 * You may not use this work except in compliance with the Licence.
 *
 * You find a copy of the Licence in the "Licence" file or at
 * https://joinup.ec.europa.eu/collection/eupl/eupl-text-eupl-12
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the Licence is distributed on an "AS IS" basis,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either expressed or implied.
 * In case of changes by gematik find details in the "Readme" file.
 *
 * See the Licence for the specific language governing permissions and limitations under the Licence.
 *
 * ******
 *
 * For additional notes and disclaimer from gematik and in case of changes by gematik find details in the "Readme" file.
 */

/**
 * @jest-environment jsdom
 */
import { logger } from '@/main/services/logging';
import fs from 'fs';
import path from 'path';
import { MainPathProvider } from '@/main/services/main-path-provider';

describe('test winston logger', () => {
  const loggedText = 'Tests log has been successfully written!';

  beforeAll(async () => {
    // delete log file if exists
    if (fs.existsSync(getLogFilePath())) {
      fs.unlinkSync(getLogFilePath());
    }

    // write the log
    logger.info(loggedText);

    await waitForLog(loggedText);
  });

  it('creates log file properly', function () {
    const logFileExists = fs.existsSync(getLogFilePath());
    expect(logFileExists).toBeTruthy();
  });

  it('writes log properly', function () {
    const logFileContent = fs.readFileSync(getLogFilePath(), 'utf8');
    expect(logFileContent.includes(loggedText)).toBeTruthy();
  });

  it('logs error trace properly', async function () {
    try {
      throw new Error('some error text');
    } catch (e) {
      logger.error('Error: ', e, { more: 'even more data' });
      await waitForLog('Stack: Error: some error text');
      const logFileContent = fs.readFileSync(getLogFilePath(), 'utf8');

      expect(logFileContent.includes('Stack: Error: some error text')).toBeTruthy();
    }
  });

  it('logs data properly', async function () {
    const expected = 'Data: {\n' + '  "code": "nice code"\n' + '}';
    logger.error('Some important data: ', { code: 'nice code' });

    await waitForLog(expected);
    const logFileContent = fs.readFileSync(getLogFilePath(), 'utf8');

    expect(logFileContent.includes(expected)).toBeTruthy();
  });

  it('logs array properly', async function () {
    const expected = '  Data: [\n' + '  "test",\n' + '  "test2",\n' + '  "test3"\n' + ']';
    logger.error('Some important data: ', ['test', 'test2', 'test3']);

    await waitForLog(expected);
    const logFileContent = fs.readFileSync(getLogFilePath(), 'utf8');

    expect(logFileContent.includes(expected)).toBeTruthy();
  });

  it('logs second string properly', async function () {
    const string = 'string';
    logger.error('Some important data: ', string);

    await waitForLog('Data: ' + string);
    const logFileContent = fs.readFileSync(getLogFilePath(), 'utf8');

    expect(logFileContent.includes('Data: ' + string)).toBeTruthy();
  });
});

function getLogFilePath(): string {
  const date = new Date();
  const day = zeroFill(date.getDate());
  const month = zeroFill(date.getMonth() + 1);
  const fullYear = date.getFullYear();

  const logFileName = `authenticator-${fullYear}-${month}-${day}.log`;
  return path.join(MainPathProvider.logDirectoryPath, logFileName);
}

function zeroFill(i: number): string {
  return (i < 10 ? '0' : '') + i;
}

// winston writes asynchronously, so poll until the text is in the file (max 3s)
async function waitForLog(text: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    if (fs.existsSync(getLogFilePath()) && fs.readFileSync(getLogFilePath(), 'utf8').includes(text)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
