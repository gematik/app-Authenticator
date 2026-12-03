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

import { ipcRenderer, shell, webUtils } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import util from 'util';
import {
  APP_NAME,
  CA_CONNECTOR_DIR_PATH,
  CA_IDP_DIR_PATH,
  CONFIG_FILE_NAME,
  IPC_CLOSE_THE_AUTHENTICATOR,
  IPC_ERROR_LOG_EVENT_TYPES,
  IPC_AUTH_FLOW_FINISHED,
  IPC_FOCUS_TO_AUTHENTICATOR,
  IPC_GET_APP_PATH,
  IPC_GET_PATH,
  IPC_READ_CREDENTIALS,
  IPC_READ_MAIN_PROCESS_ENVS,
  IPC_SAVE_CREDENTIALS,
  IPC_SELECT_FOLDER,
  IPC_SET_USER_AGENT,
  IPC_START_AUTH_FLOW_EVENT,
  IPC_UPDATE_ENV,
  IPC_UPDATE_LOCAL_HTTP_ALLOWED_ORIGINS,
  IPC_WARN_USER,
  IS_DEV,
  MACOS_PATHS,
  P12_VALIDITY_TYPE,
  PRODUCT_NAME,
  TEST_CASES_JSON_FILE_NAME,
} from '@/constants';
import { HTTP_METHODS, httpClient, HTTPClientConfig, TClientRes } from '@/main/services/http-client';
import { createLogZip, logger } from '@/main/services/logging';
import { PreloadFileAccess, PreloadFileRoots } from '@/main/services/preload-file-access';

const forge = require('node-forge');

type RendererEventCallback = (...args: any[]) => void;

const allowedSendChannels = new Set([
  IPC_CLOSE_THE_AUTHENTICATOR,
  IPC_ERROR_LOG_EVENT_TYPES.ERROR,
  IPC_ERROR_LOG_EVENT_TYPES.DEBUG,
  IPC_ERROR_LOG_EVENT_TYPES.WARN,
  IPC_ERROR_LOG_EVENT_TYPES.INFO,
  // #!if MOCK_MODE === 'ENABLED'
  IPC_UPDATE_LOCAL_HTTP_ALLOWED_ORIGINS,
  // #!endif
]);
const allowedSyncChannels = new Set([
  IPC_GET_APP_PATH,
  IPC_GET_PATH,
  IPC_READ_CREDENTIALS,
  IPC_READ_MAIN_PROCESS_ENVS,
  IPC_SAVE_CREDENTIALS,
  IPC_SET_USER_AGENT,
]);
const allowedReceiveChannels = new Set([IPC_WARN_USER, IPC_UPDATE_ENV, IPC_START_AUTH_FLOW_EVENT]);

function configuredCertificateFiles(configDirs: string[]): string[] {
  const certificatePaths: string[] = [];
  for (const dir of configDirs) {
    try {
      const config = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE_NAME), 'utf8'));
      const candidates = [
        config.connector?.entryOption?.keyFile,
        config.connector?.entryOption?.certFile,
        config.connector?.entryOption?.pfxFile,
        config.proxy?.proxySettingsCertificatePath,
      ];
      certificatePaths.push(...candidates.filter((candidate): candidate is string =>
        typeof candidate === 'string' && path.isAbsolute(candidate),
      ));
    } catch {
      // Missing or malformed configuration files contribute no trusted paths.
    }
  }
  return certificatePaths;
}

function fileRoots(): PreloadFileRoots {
  const appPath = ipcRenderer.sendSync(IPC_GET_APP_PATH) as string;
  const userData = ipcRenderer.sendSync(IPC_GET_PATH, 'userData') as string;
  const temp = ipcRenderer.sendSync(IPC_GET_PATH, 'temp') as string;
  const env = JSON.parse(ipcRenderer.sendSync(IPC_READ_MAIN_PROCESS_ENVS) as string) as Record<string, string>;
  const configDirs = [userData.replace('Roaming', 'Local').replace(path.sep + APP_NAME, path.sep + PRODUCT_NAME)];
  const tempIndex = temp.toLowerCase().indexOf('temp');
  configDirs.push(path.join(tempIndex === -1 ? temp : temp.toLowerCase().substring(0, tempIndex), PRODUCT_NAME));

  if (env.AUTHCONFIGPATH) {
    const clientName =
      env.VIEWCLIENT_MACHINE_NAME ||
      env.ViewClient_Machine_Name ||
      env.CLIENTNAME ||
      env.ClientName ||
      env.COMPUTERNAME;
    if (clientName) configDirs.push(path.join(env.AUTHCONFIGPATH, clientName));
    // Existing central installations may use config.json one level above the client directory.
    configDirs.push(env.AUTHCONFIGPATH);
  }

  const resourcesDir = process.platform === 'darwin' ? MACOS_PATHS.RESOURCES_DIR : path.dirname(appPath);
  const certificateDirs = [path.join(resourcesDir, CA_CONNECTOR_DIR_PATH), path.join(resourcesDir, CA_IDP_DIR_PATH)];
  const testCaseFiles = [path.join(resourcesDir, TEST_CASES_JSON_FILE_NAME)];

  // #!if MOCK_MODE === 'ENABLED'
  if (IS_DEV) {
    certificateDirs.push(path.join(process.cwd(), 'src/assets/certs-konnektor/ru'));
    certificateDirs.push(path.join(process.cwd(), 'src/assets/certs-idp'));
    testCaseFiles.push(path.join(process.cwd(), 'src/assets', TEST_CASES_JSON_FILE_NAME));
  }
  // #!endif

  return {
    configDirs,
    certificateDirs,
    testCaseFiles,
    configuredFiles: configuredCertificateFiles(configDirs),
    // #!if MOCK_MODE === 'ENABLED'
    devAssetsDir: IS_DEV ? path.join(process.cwd(), 'src/assets') : undefined,
    // #!endif
  };
}

const fileAccess = new PreloadFileAccess(fileRoots);

export function assertPreloadReadable(filePath: string): void {
  fileAccess.assertReadable(filePath);
}

/**
 * Config data for preload environment.
 * This will be kept up-to-date with frontend config data
 */
export let APP_CONFIG_DATA: Record<string, unknown> = {};

export let APP_CA_CHAIN_IDP: string[] = [];
export const preloadApi = {
  send: (channel: string, data: unknown) => {
    if (!allowedSendChannels.has(channel)) throw new Error(`Unsupported IPC send channel: ${channel}`);
    ipcRenderer.send(channel, data);
  },
  sendSync: (channel: string, data: unknown) => {
    if (!allowedSyncChannels.has(channel)) throw new Error(`Unsupported IPC sync channel: ${channel}`);
    if (channel === IPC_GET_PATH && data !== 'temp' && data !== 'userData') {
      throw new Error('Unsupported app path request');
    }
    return ipcRenderer.sendSync(channel, data);
  },
  on: (channel: string, func: RendererEventCallback) => {
    if (!allowedReceiveChannels.has(channel)) throw new Error(`Unsupported IPC receive channel: ${channel}`);
    ipcRenderer.on(channel, (_event, ...args: any[]) => func(...args));
  },
  openExternal: async (url: string) => {
    await shell.openExternal(url, { activate: true });
  },
  getProcessCwd: () => {
    // #!if MOCK_MODE === 'ENABLED'
    if (IS_DEV) {
      return process.cwd();
    }
    // #!endif
    const appPath = ipcRenderer.sendSync(IPC_GET_APP_PATH);

    const pattern = /app.asar/i;
    return appPath?.replace(pattern, '') || '';
  },
  isFile: (filePath: string): boolean => {
    fileAccess.assertCertificateEntry(filePath);
    return fs.statSync(filePath).isFile();
  },
  readFileSync: ((filePath: string, ...args: any[]) => {
    fileAccess.assertReadable(filePath);
    return (fs.readFileSync as any)(filePath, ...args);
  }) as typeof fs.readFileSync,
  copyFileSync: ((source: string, destination: string, mode?: number) => {
    fileAccess.assertCopy(source, destination);
    fs.copyFileSync(source, destination, mode);
  }) as typeof fs.copyFileSync,
  readdirSync: ((dirPath: string, ...args: any[]) => {
    fileAccess.assertCertificateDir(dirPath);
    return (fs.readdirSync as any)(dirPath, ...args);
  }) as typeof fs.readdirSync,
  existsSync: (filePath: string): boolean => {
    fileAccess.assertExistsPath(filePath);
    return fs.existsSync(filePath);
  },
  unlinkSync: (filePath: string): void => {
    fileAccess.assertConfigFile(filePath);
    fs.unlinkSync(filePath);
  },
  mkdirSync: ((dirPath: string, options?: fs.MakeDirectoryOptions) => {
    fileAccess.assertConfigDir(dirPath);
    return fs.mkdirSync(dirPath, options);
  }) as typeof fs.mkdirSync,
  writeFileSync: ((filePath: string, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => {
    fileAccess.assertConfigWrite(filePath, String(data));
    return fs.writeFileSync(filePath, data, options);
  }) as typeof fs.writeFileSync,
  utilFormat: util.format,
  pathJoin: path.join,
  homedir: os.homedir,
  pathSep: (): string => {
    return path.sep;
  },
  pathDirname: (filePath: string): string => {
    return path.dirname(filePath);
  },
  focusToApp: (): void => {
    ipcRenderer.send(IPC_FOCUS_TO_AUTHENTICATOR);
  },
  getTmpDir: os.tmpdir,
  httpGet: async (url: string, config: HTTPClientConfig = {}): Promise<TClientRes | undefined> => {
    return await httpClient(HTTP_METHODS.GET, url, config);
  },
  httpPost: async (url: string, envelope: any, config: HTTPClientConfig = {}) => {
    return await httpClient(HTTP_METHODS.POST, url, config, envelope);
  },
  setAppConfigInPreload(data: Record<string, unknown>) {
    APP_CONFIG_DATA = data;
  },
  setCaChainIdpInPreload(data: string[]) {
    APP_CA_CHAIN_IDP = data;
  },
  createLogZipFile: async (): Promise<boolean> => {
    // send event to main process to select folder
    const path = await ipcRenderer.sendSync(IPC_SELECT_FOLDER);
    if (path === undefined) {
      return false;
    }
    await createLogZip(path[0]);
    // open the folder and go inside for easy access to the zip file
    await shell.openPath(path[0]);
    return true;
  },
  /**
   * Check if the p12 file password is correct
   * @param p12Path file path to p12
   * @param password p12 file password
   */
  isP12Valid(p12Path: string, password: string): P12_VALIDITY_TYPE {
    try {
      fileAccess.assertReadable(p12Path);
      const p12File = fs.readFileSync(p12Path, 'binary');
      const p12Asn1 = forge.asn1.fromDer(p12File);
      const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password);

      // Check certificate expiration
      const certBags = p12.getBags({ bagType: forge.pki.oids.certBag });
      const certs = certBags[forge.pki.oids.certBag];
      if (certs && certs.length > 0) {
        const now = new Date();
        for (const certBag of certs) {
          if (certBag.cert && certBag.cert.validity) {
            if (now > certBag.cert.validity.notAfter) {
              logger.info('Certificate is expired');
              return P12_VALIDITY_TYPE.EXPIRED;
            }
          }
        }
      }

      return P12_VALIDITY_TYPE.VALID;
    } catch (error: any) {
      if (error.message?.includes('PKCS#12 MAC could not be verified')) {
        logger.info('Password is incorrect: ', error);
        return P12_VALIDITY_TYPE.WRONG_PASSWORD;
      }
      // For any other error, assume password is wrong
      logger.info('P12 validation error: ', error);
      return P12_VALIDITY_TYPE.WRONG_PASSWORD;
    }
  },
  isMacOS: (): boolean => {
    return os.platform() === 'darwin';
  },
  readLicenceFile: (): string => {
    // #!if MOCK_MODE === 'ENABLED'
    if (process.env.NODE_ENV === 'development') {
      return fs.readFileSync('License.txt', 'latin1');
    }
    // #!endif

    return fs.readFileSync(path.join(__dirname, '..', '..', 'License.txt'), 'latin1');
  },
  showFilePath(file: File): string {
    const filePath = webUtils.getPathForFile(file);
    fileAccess.registerSelectedFile(filePath);
    return filePath;
  },
  readThirdPartyLicenses: () => ipcRenderer.invoke('readThirdPartyLicenses'),

  /**
   * Signals completion of a server-mode auth flow to the main process, which
   * then answers the pending `GET /` HTTP request held by the local
   * HTTP server. Fire-and-forget — the main-side listener is registered when
   * the local HTTP server starts.
   *
   * On success: `{ redirectUrl }` – the RP's callback URL with OAuth code.
   * On failure: `{ error }` – the main process returns 500 to the RP with
   * this description.
   */
  sendAuthFlowFinished: (
    payload: { flowId: string; redirectUrl: string } | { flowId: string; error: string },
  ): void => {
    ipcRenderer.send(IPC_AUTH_FLOW_FINISHED, payload);
  },
};
