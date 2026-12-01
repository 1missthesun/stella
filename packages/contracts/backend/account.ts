export type AccountCalls = {
  "account.reset": { args: Record<string, never>; result: null };
};

/** Whether the account's data is still being deleted after `account.reset`. Until it is done, the cloud refuses new work for the account. */
export type AccountResetStatus = { resetting: boolean };

export type AccountViews = {
  "account.resetStatus": { args: Record<string, never>; result: AccountResetStatus };
};
