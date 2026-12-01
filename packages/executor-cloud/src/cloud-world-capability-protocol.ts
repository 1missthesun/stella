// A long cloud task renews its world-sync capability through its turn broker instead of holding a long-lived one.
export const CLOUD_WORLD_CAPABILITY_PATH = "/api/cloud/world-capability";

export type CloudWorldCapabilityRequest = { turnId: string };

export type CloudWorldCapabilityResponse = { capability: string };
