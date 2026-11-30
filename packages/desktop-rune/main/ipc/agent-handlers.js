import {
  IPC_PI_CHAT_REQUEST,
  IPC_AGENT_SEND_INPUT,
} from "@stella/contracts/desktop/ipc-channels";
import { requireMatchingCloudConversationId } from "../cloud-conversation-mode.js";
import { waitForConnectedRunner } from "./runtime-availability.js";
import {
  handleIpc,
} from "./typed-ipc.js";
export const registerAgentHandlers = (options) => {
    // The window and its IPC come up before the runtime runner exists (startup creates the runner
    // after first paint), so a request that lands first waits for it rather than failing.
    const connectedRunner = async (timeoutMs) => await waitForConnectedRunner(options.getStellaHostRunner, {
        timeoutMs,
        unavailableMessage: "Stella runtime not available",
        onRunnerChanged: options.onStellaHostRunnerChanged,
    });
    handleIpc(IPC_AGENT_SEND_INPUT, async (event, payload) => {
        if (!options.assertPrivilegedSender(event, IPC_AGENT_SEND_INPUT)) {
            throw new Error("Blocked untrusted request.");
        }
        const conversationId = requireMatchingCloudConversationId(payload?.conversationId, options.uiState?.conversationId);
        const stellaHostRunner = await connectedRunner(5_000);
        return await stellaHostRunner.sendAgentInput({
            ...payload,
            conversationId,
        });
    });
    handleIpc(IPC_PI_CHAT_REQUEST, async (event, request) => {
        if (!options.assertPrivilegedSender(event, IPC_PI_CHAT_REQUEST)) {
            throw new Error("Blocked untrusted request.");
        }
        const op = request?.op;
        const conversationId = op === "submit" || op === "abort" || op === "move"
            ? requireMatchingCloudConversationId(request?.conversationId, options.uiState?.conversationId)
            : typeof request?.conversationId === "string"
                ? request.conversationId.trim()
                : "";
        if (!conversationId) {
            throw new Error("conversationId is required.");
        }
        const stellaHostRunner = await connectedRunner(op === "submit" ? 30_000 : 5_000);
        return await stellaHostRunner.piChat({ ...request, conversationId });
    });
};
