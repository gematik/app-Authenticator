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
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { PreloadFileAccess } from '@/main/services/preload-file-access';

describe('preload file access', () => {
  let root: string;
  let configDir: string;
  let certificateDir: string;
  let selectedFile: string;
  let outsideFile: string;
  let configuredFiles: string[];
  let access: PreloadFileAccess;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'authenticator-preload-'));
    configDir = path.join(root, 'gematik Authenticator');
    certificateDir = path.join(root, 'certs-idp');
    fs.mkdirSync(configDir);
    fs.mkdirSync(certificateDir);
    selectedFile = path.join(root, 'selected.pem');
    outsideFile = path.join(root, 'private.txt');
    fs.writeFileSync(selectedFile, 'selected');
    fs.writeFileSync(outsideFile, 'private');
    configuredFiles = [];
    access = new PreloadFileAccess(() => ({
      configDirs: [configDir],
      certificateDirs: [certificateDir],
      testCaseFiles: [path.join(root, 'test-cases-config.json')],
      configuredFiles,
    }));
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('rejects arbitrary reads and writes while allowing the settings file', () => {
    expect(() => access.assertReadable(outsideFile)).toThrow();
    expect(() => access.assertConfigFile(outsideFile)).toThrow();
    expect(() => access.assertReadable(path.join(configDir, 'config.json'))).not.toThrow();
    expect(() => access.assertConfigFile(path.join(configDir, 'config.json'))).not.toThrow();
    expect(() => access.assertConfigFile(path.join(configDir, '..', 'config.json'))).toThrow();
  });

  it('allows only selected files as certificate copy sources', () => {
    const destination = path.join(configDir, 'connector.pem');
    expect(() => access.assertCopy(selectedFile, destination)).toThrow();
    access.registerSelectedFile(selectedFile);
    expect(() => access.assertCopy(selectedFile, destination)).not.toThrow();
    expect(() => access.assertCopy(outsideFile, destination)).toThrow();
    expect(() => access.assertCopy(selectedFile, outsideFile)).toThrow();
  });

  it('preserves previously configured external certificates without allowing new arbitrary paths', () => {
    const configFile = path.join(configDir, 'config.json');
    const configWith = (keyFile: string) => JSON.stringify({ connector: { entryOption: { keyFile } } });
    expect(() => access.assertConfigWrite(configFile, configWith(outsideFile))).toThrow();
    configuredFiles = [outsideFile];
    expect(() => access.assertReadable(outsideFile)).not.toThrow();
    expect(() => access.assertConfigWrite(configFile, configWith(outsideFile))).not.toThrow();
    configuredFiles = [];
    access.registerSelectedFile(selectedFile);
    expect(() => access.assertConfigWrite(configFile, configWith(selectedFile))).not.toThrow();
  });

  it('does not follow a certificate-store symlink outside the store', () => {
    if (process.platform === 'win32') return;
    const link = path.join(certificateDir, 'linked.pem');
    fs.symlinkSync(outsideFile, link);
    expect(() => access.assertReadable(link)).toThrow();
  });

  it('can inspect non-certificate entries before filtering the store', () => {
    const metadata = path.join(certificateDir, '.DS_Store');
    fs.writeFileSync(metadata, '');
    expect(() => access.assertCertificateEntry(metadata)).not.toThrow();
    expect(() => access.assertReadable(metadata)).toThrow();
  });
});
