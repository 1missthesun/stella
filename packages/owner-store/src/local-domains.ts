// The domains a computer's own store runs (no account): the cloud's own code for each, without the
// hooks only the cloud has (share links). Everything else needs a Stella account.
import type { CoreDomain } from "./core.js";
import { createActivityDomain } from "./domains/activity.js";
import { createViewIndex } from "./domains/view-index.js";
import { viewStorageDomain } from "./domains/view-storage.js";
import { createLocalDrive, type LocalDriveBlobs } from "./domains/local-drive.js";
import { createLocalMemory, type LocalMemorySource } from "./domains/local-memory.js";
import { createLocalEngines, type LocalEngineSource } from "./domains/local-engines.js";
import { localImportsDomain } from "./domains/local-imports.js";

/**
 * The computer's chats as the domains join them (a view's chat title, a deleted chat's views leave
 * the list), as the cloud's `conversations` table holds them for the account.
 */
const localChatsDomain: CoreDomain = {
  name: "localChats",
  migrations: [
    {
      id: "local.1-conversations",
      statements: [
        `CREATE TABLE conversations (
           conversation_id TEXT PRIMARY KEY,
           title TEXT,
           deleted_at INTEGER
         )`,
      ],
    },
  ],
};

/**
 * `drive`: where the host keeps the local Drive's bytes; `memory`: the computer's memory;
 * `engines`: its model. Without one, that part needs the account.
 */
export const localOwnerDomains = (options: { drive?: LocalDriveBlobs; memory?: LocalMemorySource; engines?: LocalEngineSource } = {}): CoreDomain[] => [
  localChatsDomain,
  createViewIndex().domain,
  viewStorageDomain,
  createActivityDomain(),
  localImportsDomain,
  ...(options.drive ? [createLocalDrive(options.drive)] : []),
  ...(options.memory ? [createLocalMemory(options.memory)] : []),
  ...(options.engines ? [createLocalEngines(options.engines)] : []),
];
