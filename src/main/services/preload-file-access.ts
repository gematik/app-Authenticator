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
import path from 'path';

export type PreloadFileRoots = {
  configDirs: string[];
  certificateDirs: string[];
  testCaseFiles: string[];
  configuredFiles?: string[];
  devAssetsDir?: string;
};

const CERTIFICATE_EXTENSIONS = new Set(['.pem', '.crt', '.cer', '.key', '.p12', '.pfx']);

// Resolve existing ancestors as well, so a symlink inside an allowed directory
// cannot make an otherwise allowed path point outside that directory.
function canonical(filePath: string): string {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new Error('An absolute file path is required');
  }

  let existing = path.resolve(filePath);
  const missing: string[] = [];
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  return path.join(fs.realpathSync(existing), ...missing);
}

function isWithin(filePath: string, dirPath: string): boolean {
  const relative = path.relative(canonical(dirPath), canonical(filePath));
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function isDirectChild(filePath: string, dirPath: string): boolean {
  return path.dirname(canonical(filePath)) === canonical(dirPath);
}

export class PreloadFileAccess {
  private readonly selectedFiles = new Set<string>();

  constructor(private readonly getRoots: () => PreloadFileRoots) {}

  registerSelectedFile(filePath: string): void {
    if (filePath && fs.statSync(filePath).isFile()) {
      this.selectedFiles.add(canonical(filePath));
    }
  }

  assertConfigFile(filePath: string): void {
    const { configDirs } = this.getRoots();
    if (path.basename(filePath) !== 'config.json' || !configDirs.some((dir) => isDirectChild(filePath, dir))) {
      throw new Error('File access is limited to the Authenticator configuration');
    }
  }

  assertConfigWrite(filePath: string, data: string): void {
    this.assertConfigFile(filePath);
    const config = JSON.parse(data);
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('The Authenticator configuration must be a JSON object');
    }

    const certificatePaths = [
      config.connector?.entryOption?.keyFile,
      config.connector?.entryOption?.certFile,
      config.connector?.entryOption?.pfxFile,
      config.proxy?.proxySettingsCertificatePath,
    ];
    const { configDirs, configuredFiles = [] } = this.getRoots();
    for (const certificatePath of certificatePaths) {
      if (!certificatePath) continue;
      if (typeof certificatePath !== 'string' || !path.isAbsolute(certificatePath)) {
        throw new Error('Configured certificate paths must be absolute file paths');
      }
      const resolved = canonical(certificatePath);
      if (
        this.selectedFiles.has(resolved) ||
        configuredFiles.some((file) => canonical(file) === resolved) ||
        configDirs.some((dir) => isDirectChild(certificatePath, dir))
      ) {
        continue;
      }
      throw new Error('A certificate path must come from an existing setting or a user-selected file');
    }
  }

  assertConfigDir(dirPath: string): void {
    if (!this.getRoots().configDirs.some((dir) => canonical(dir) === canonical(dirPath))) {
      throw new Error('Directory creation is limited to the Authenticator configuration');
    }
  }

  assertCertificateDir(dirPath: string): void {
    if (!this.getRoots().certificateDirs.some((dir) => canonical(dir) === canonical(dirPath))) {
      throw new Error('Directory listing is limited to certificate stores');
    }
  }

  assertCertificateEntry(filePath: string): void {
    if (!this.getRoots().certificateDirs.some((dir) => isDirectChild(filePath, dir))) {
      throw new Error('File inspection is limited to certificate stores');
    }
  }

  assertReadable(filePath: string): void {
    const { configDirs, certificateDirs, testCaseFiles, configuredFiles = [], devAssetsDir } = this.getRoots();
    const resolved = canonical(filePath);
    if (
      this.selectedFiles.has(resolved) ||
      configuredFiles.some((file) => canonical(file) === resolved) ||
      testCaseFiles.some((file) => canonical(file) === resolved)
    ) return;
    if (devAssetsDir && isWithin(filePath, devAssetsDir)) return;
    if (path.basename(filePath) === 'config.json' && configDirs.some((dir) => isDirectChild(filePath, dir))) return;
    if (
      CERTIFICATE_EXTENSIONS.has(path.extname(filePath).toLowerCase()) &&
      (configDirs.some((dir) => isDirectChild(filePath, dir)) || certificateDirs.some((dir) => isWithin(filePath, dir)))
    ) {
      return;
    }
    throw new Error('File access is limited to Authenticator files and selected certificates');
  }

  assertExistsPath(filePath: string): void {
    if (this.getRoots().configDirs.some((dir) => canonical(dir) === canonical(filePath))) return;
    this.assertReadable(filePath);
  }

  assertCopy(source: string, destination: string): void {
    if (!this.selectedFiles.has(canonical(source))) {
      throw new Error('Only a file selected by the user may be copied');
    }
    const { configDirs } = this.getRoots();
    if (
      !CERTIFICATE_EXTENSIONS.has(path.extname(destination).toLowerCase()) ||
      !configDirs.some((dir) => isDirectChild(destination, dir))
    ) {
      throw new Error('Certificates may only be copied to the Authenticator configuration directory');
    }
  }
}
