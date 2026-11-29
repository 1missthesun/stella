import {
  callGoogleApi,
  googleApiEndpoint as endpoint,
  googleApiMethod as method,
  type GoogleOAuthClient,
  type Nullable,
} from "./google-rest.js";

const CALENDAR = "https://www.googleapis.com/calendar/v3";

export type EventDateTime = {
  date?: Nullable<string>;
  dateTime?: Nullable<string>;
  timeZone?: Nullable<string>;
};

export type EventAttendee = {
  email?: Nullable<string>;
  displayName?: Nullable<string>;
  self?: Nullable<boolean>;
  organizer?: Nullable<boolean>;
  optional?: Nullable<boolean>;
  responseStatus?: Nullable<string>;
  comment?: Nullable<string>;
  [field: string]: unknown;
};

export type EventAttachment = {
  fileUrl?: Nullable<string>;
  title?: Nullable<string>;
  mimeType?: Nullable<string>;
  fileId?: Nullable<string>;
  iconLink?: Nullable<string>;
};

export type ConferenceData = {
  createRequest?: {
    requestId?: Nullable<string>;
    conferenceSolutionKey?: { type?: Nullable<string> };
  };
  [field: string]: unknown;
};

export type Event = {
  id?: Nullable<string>;
  status?: Nullable<string>;
  summary?: Nullable<string>;
  description?: Nullable<string>;
  htmlLink?: Nullable<string>;
  start?: EventDateTime;
  end?: EventDateTime;
  attendees?: EventAttendee[];
  attachments?: EventAttachment[];
  conferenceData?: ConferenceData;
  [field: string]: unknown;
};

export type CalendarListEntry = {
  id?: Nullable<string>;
  summary?: Nullable<string>;
  primary?: Nullable<boolean>;
  [field: string]: unknown;
};

export type CalendarList = {
  items?: CalendarListEntry[];
  nextPageToken?: Nullable<string>;
};

export type Events = { items?: Event[]; nextPageToken?: Nullable<string> };

export type TimePeriod = { start?: Nullable<string>; end?: Nullable<string> };

export type FreeBusyResponse = {
  calendars?: Record<string, { busy?: TimePeriod[] }>;
};

type EventTarget = { calendarId: string; eventId: string };

export type EventsInsertParams = {
  calendarId: string;
  requestBody: Event;
  sendUpdates?: "all" | "externalOnly" | "none";
  conferenceDataVersion?: number;
  supportsAttachments?: boolean;
};

export type EventsUpdateParams = EventTarget & {
  requestBody: Event;
  conferenceDataVersion?: number;
  supportsAttachments?: boolean;
};

export type EventsPatchParams = EventTarget & {
  requestBody: Event;
  sendNotifications?: boolean;
};

export type EventsListParams = {
  calendarId: string;
  timeMin?: string;
  timeMax?: string;
  singleEvents?: boolean;
  fields?: string;
};

export type FreeBusyQueryParams = {
  requestBody: { items: { id: string }[]; timeMin: string; timeMax: string };
};

const eventPath = `${CALENDAR}/calendars/{calendarId}/events/{eventId}`;
const eventKeys = ["calendarId", "eventId"];

export const createCalendarApi = (client: GoogleOAuthClient) => ({
  calendarList: {
    list: () =>
      callGoogleApi<CalendarList>(
        client,
        method("GET", `${CALENDAR}/users/me/calendarList`),
        {},
      ),
  },
  events: {
    list: endpoint<EventsListParams, Events>(
      client,
      method("GET", `${CALENDAR}/calendars/{calendarId}/events`, ["calendarId"]),
    ),
    get: endpoint<EventTarget, Event>(client, method("GET", eventPath, eventKeys)),
    insert: endpoint<EventsInsertParams, Event>(
      client,
      method("POST", `${CALENDAR}/calendars/{calendarId}/events`, ["calendarId"]),
    ),
    update: endpoint<EventsUpdateParams, Event>(
      client,
      method("PUT", eventPath, eventKeys),
    ),
    patch: endpoint<EventsPatchParams, Event>(
      client,
      method("PATCH", eventPath, eventKeys),
    ),
    delete: endpoint<EventTarget, unknown>(
      client,
      method("DELETE", eventPath, eventKeys),
    ),
  },
  freebusy: {
    query: endpoint<FreeBusyQueryParams, FreeBusyResponse>(
      client,
      method("POST", `${CALENDAR}/freeBusy`),
    ),
  },
});

export type CalendarApi = ReturnType<typeof createCalendarApi>;
