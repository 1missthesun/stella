import {
  googleApiEndpoint as endpoint,
  googleApiMethod as method,
  type GoogleOAuthClient,
  type Nullable,
} from "./google-rest.js";

const PEOPLE = "https://people.googleapis.com/v1";

export type Relation = {
  person?: Nullable<string>;
  type?: Nullable<string>;
  formattedType?: Nullable<string>;
  [field: string]: unknown;
};

export type Person = {
  resourceName?: Nullable<string>;
  etag?: Nullable<string>;
  names?: Record<string, unknown>[];
  emailAddresses?: Record<string, unknown>[];
  relations?: Relation[];
  [field: string]: unknown;
};

export type SearchDirectoryPeopleResponse = {
  people?: Person[];
  nextPageToken?: Nullable<string>;
  totalSize?: Nullable<number>;
};

export type SearchDirectoryPeopleParams = {
  query?: string;
  readMask?: string;
  sources?: string[];
};

export const createPeopleApi = (client: GoogleOAuthClient) => ({
  people: {
    get: endpoint<{ resourceName: string; personFields?: string }, Person>(
      client,
      method("GET", `${PEOPLE}/{+resourceName}`, ["resourceName"]),
    ),
    searchDirectoryPeople: endpoint<
      SearchDirectoryPeopleParams,
      SearchDirectoryPeopleResponse
    >(client, method("GET", `${PEOPLE}/people:searchDirectoryPeople`)),
  },
});

export type PeopleApi = ReturnType<typeof createPeopleApi>;
