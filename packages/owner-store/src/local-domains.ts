// The domains a computer's own store runs (no account): the cloud's own code for each, without the
// hooks only the cloud has (share links). Everything else needs a Stella account.
import type { CoreDomain } from "./core.js";
import { createViewIndex } from "./domains/view-index.js";
import { viewStorageDomain } from "./domains/view-storage.js";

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

export const localOwnerDomains = (): CoreDomain[] => [
  localChatsDomain,
  createViewIndex().domain,
  viewStorageDomain,
];
