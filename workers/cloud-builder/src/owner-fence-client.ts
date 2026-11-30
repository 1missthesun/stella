import type {
  OwnerFenceAssertInput,
  OwnerFenceAssertResult,
  OwnerFenceLeaseInput,
  OwnerFenceRegisterResult,
  OwnerFenceUnregisterInput,
  OwnerFenceUnregisterResult,
} from "./owner-fence.js";
import type {
  TurnStateOwnerOp,
  TurnStateOwnerResult,
} from "./turn-state-owner-routes.js";
import { releasingStub } from "./rpc-release.js";

type OwnerGateFenceRpc = {
  fenceRegister(input: OwnerFenceLeaseInput): Promise<OwnerFenceRegisterResult>;
  fenceUnregister(
    input: OwnerFenceUnregisterInput,
  ): Promise<OwnerFenceUnregisterResult>;
  fenceAssert(input: OwnerFenceAssertInput): Promise<OwnerFenceAssertResult>;
  turnStateOperation(
    op: TurnStateOwnerOp,
    body: Record<string, unknown>,
  ): Promise<TurnStateOwnerResult>;
};

export type OwnerFenceClient = {
  register(
    input: Omit<OwnerFenceLeaseInput, "ownerId">,
  ): Promise<OwnerFenceRegisterResult>;
  unregister(
    input: Omit<OwnerFenceUnregisterInput, "ownerId">,
  ): Promise<OwnerFenceUnregisterResult>;
  assert(
    input: Omit<OwnerFenceAssertInput, "ownerId">,
  ): Promise<OwnerFenceAssertResult>;
  turnState(
    op: TurnStateOwnerOp,
    body: Record<string, unknown>,
  ): Promise<TurnStateOwnerResult>;
};

export const ownerFenceClient = (
  namespace: DurableObjectNamespace<Rpc.DurableObjectBranded | undefined>,
  ownerId: string,
): OwnerFenceClient => {
  const gate = (): OwnerGateFenceRpc =>
    releasingStub(namespace.getByName(ownerId)) as unknown as OwnerGateFenceRpc;
  return {
    register: (input) => gate().fenceRegister({ ...input, ownerId }),
    unregister: (input) => gate().fenceUnregister({ ...input, ownerId }),
    assert: (input) => gate().fenceAssert({ ...input, ownerId }),
    turnState: (op, body) => gate().turnStateOperation(op, body),
  };
};
