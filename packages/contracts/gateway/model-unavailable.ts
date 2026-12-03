/**
 * The managed relay's answer when every provider that serves a Stella model kept refusing
 * (429 or a passing 5xx) or couldn't be reached through the gateway's retries and fallbacks:
 * HTTP 503 with this code and a plain message naming the model. Nothing is charged for it.
 */
export const MODEL_UNAVAILABLE_CODE = "model_unavailable" as const;

export const MODEL_UNAVAILABLE_STATUS = 503;

const GENERIC_MODEL_UNAVAILABLE_MESSAGE =
  "This model is unavailable right now. Try again in a few minutes, or pick another model.";

/** What the user reads, `modelName` being the model's display name ("DeepSeek V4.1 Flash"). */
export const modelUnavailableMessage = (modelName: string | null | undefined): string =>
  modelName?.trim()
    ? `${modelName.trim()} is unavailable right now. Try again in a few minutes, or pick another model.`
    : GENERIC_MODEL_UNAVAILABLE_MESSAGE;

const CODE_PATTERN = /"code"\s*:\s*"model_unavailable"/u;
const MESSAGE_PATTERN = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/u;

/**
 * The plain message of the gateway's `model_unavailable` refusal inside a model error as an
 * SDK reports it (`503: {"code":"model_unavailable","message":"…"}`, or the whole body), else
 * null, so a chat shows that sentence instead of the raw status and JSON.
 */
export const modelUnavailableText = (text: string | null | undefined): string | null => {
  if (!text || !CODE_PATTERN.test(text)) return null;
  const quoted = MESSAGE_PATTERN.exec(text)?.[1];
  if (quoted) {
    try {
      const message = (JSON.parse(`"${quoted}"`) as string).trim();
      if (message && message.length <= 400 && !/[{}]/u.test(message)) return message;
    } catch {
      // Fall through to the generic sentence.
    }
  }
  return GENERIC_MODEL_UNAVAILABLE_MESSAGE;
};

/** A failed reply's notice when the model was unavailable ("Stella couldn't answer: …"), else null. */
export const modelUnavailableNotice = (text: string | null | undefined): string | null => {
  const plain = modelUnavailableText(text);
  return plain ? `Stella couldn't answer: ${plain}` : null;
};
