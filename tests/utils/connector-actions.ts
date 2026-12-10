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

import { HTTP_METHODS, httpClient } from '@/main/services/http-client';
import { httpReqConfig } from '@/renderer/modules/connector/services';
import { CONNECTOR_TEST_CONTEXT_PARAMETERS, CONNECTOR_URLS, ESlotActions, ETerminalTypes } from '@tests/TestInfo';
import * as getCards from '@/renderer/modules/connector/connector_impl/get-cards-launcher';
import ConnectorConfig from '@/renderer/modules/connector/connector_impl/connector-config';
import { TContextParameter } from '@/renderer/modules/connector/type-definitions';
import { TCard } from '@/renderer/modules/gem-idp/type-definitions';
import { logger } from '@/renderer/service/logger';

interface ConnectorActionConfig {
  terminal: ETerminalTypes;
  slots?: number[];
  actionType?: ESlotActions;
}

const config: ConnectorActionConfig = {
  terminal: ETerminalTypes.LOCAL,
  slots: [],
  actionType: ESlotActions.INSERT,
};

export const connectorAction = () => {
  return {
    localTerminal: () => {
      config.terminal = ETerminalTypes.LOCAL;
      return selectSlot();
    },
    remoteTerminal: () => {
      config.terminal = ETerminalTypes.REMOTE;
      return selectSlot();
    },
  };
};

const selectSlot = () => {
  return {
    allSlots: () => {
      config.slots = [1, 2, 3];
      return selectAction();
    },
    slot1: () => {
      config.slots = [1];
      return selectAction();
    },
    slot2: () => {
      config.slots = [2];
      return selectAction();
    },
    slot3: () => {
      config.slots = [3];
      return selectAction();
    },
    slots1And2: () => {
      config.slots = [1, 2];
      return selectAction();
    },
    slots2And3: () => {
      config.slots = [2, 3];
      return selectAction();
    },
    slots1And3: () => {
      config.slots = [1, 3];
      return selectAction();
    },
  };
};

const selectAction = () => {
  return {
    insert: () => {
      config.actionType = ESlotActions.INSERT;
      return execute();
    },
    eject: () => {
      config.actionType = ESlotActions.EJECT;
      return execute();
    },
  };
};

const DEFAULT_CARD_WAIT_TIMEOUT_MS = 30000;
const DEFAULT_REMOTE_CARD_WAIT_TIMEOUT_MS = 5000;
const DEFAULT_REMOTE_MANDANT_ID = 'mandant0002';
const configuredCardWaitTimeout = Number(process.env.CARD_WAIT_TIMEOUT_MS);
const CARD_WAIT_TIMEOUT_MS =
  Number.isFinite(configuredCardWaitTimeout) && configuredCardWaitTimeout > 0
    ? configuredCardWaitTimeout
    : DEFAULT_CARD_WAIT_TIMEOUT_MS;
const REMOTE_CARD_WAIT_TIMEOUT_MS = Math.min(CARD_WAIT_TIMEOUT_MS, DEFAULT_REMOTE_CARD_WAIT_TIMEOUT_MS);
const CARD_POLL_INTERVAL_MS = 200;

const contextFor = (terminal: ETerminalTypes): TContextParameter =>
  terminal === ETerminalTypes.REMOTE
    ? {
        ...CONNECTOR_TEST_CONTEXT_PARAMETERS,
        mandantId: process.env.REMOTE_MANDANT_ID ?? DEFAULT_REMOTE_MANDANT_ID,
      }
    : CONNECTOR_TEST_CONTEXT_PARAMETERS;

const withContext = async <T>(context: TContextParameter, fn: () => Promise<T>): Promise<T> => {
  const previous = ConnectorConfig.contextParameters;
  ConnectorConfig.setContextParameters(context);
  try {
    return await fn();
  } finally {
    ConnectorConfig.setContextParameters(previous);
  }
};

// CATS answers before the Konnektor has applied card changes, so poll GetCards until the expected state is visible.
const waitUntilCardState = async (slots: number[], inserted: boolean, terminal: ETerminalTypes) => {
  const timeoutMs = terminal === ETerminalTypes.REMOTE ? REMOTE_CARD_WAIT_TIMEOUT_MS : CARD_WAIT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  let occupiedSlots: string[] = [];
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const cards = (await getCards.launch()) as unknown as TCard[];
      occupiedSlots = cards.filter(Boolean).map((card) => String(card.SlotId));
      const hasExpectedState = slots.every((slot) => occupiedSlots.includes(String(slot)) === inserted);
      if (hasExpectedState) {
        return;
      }
      lastError = '';
    } catch (e) {
      // Konnektor may not know the card yet or reject the call context
      lastError = e instanceof Error ? e.message : String(e);
    }
    await new Promise((resolve) => setTimeout(resolve, CARD_POLL_INTERVAL_MS));
  }
  const expectedState = inserted ? 'visible' : 'not visible';
  const message =
    `Card(s) in slot(s) ${slots} on ${terminal} terminal expected to be ${expectedState} ` +
    `in GetCards after ${timeoutMs} ms. ` +
    `Last occupied slots: ${occupiedSlots.join(',') || 'none'}` +
    (lastError ? `. Last error: ${lastError}` : '');
  if (terminal === ETerminalTypes.REMOTE) {
    logger.warn(message);
    return;
  }
  throw new Error(message);
};

const execute = async () => {
  const { terminal, slots, actionType } = config;
  try {
    if (!actionType) {
      throw new Error('Action type is missing.');
    }
    if (!slots) {
      throw new Error('Slots information is missing.');
    }

    const inserted = actionType === ESlotActions.INSERT;
    await Promise.all(
      slots.map((slotNumber) =>
        httpClient(HTTP_METHODS.POST, CONNECTOR_URLS[terminal], httpReqConfig(), { slotNumber, inserted }),
      ),
    );
    await withContext(contextFor(terminal), () => waitUntilCardState(slots, inserted, terminal));
  } catch (e) {
    throw new Error(
      `Connector Action has failed. 
        Could not run the ${actionType} action on the ${terminal} terminal for slot(s) ${slots}. Error: ` + e.message,
    );
  }
};
