// Times Drive upload (prepare → PUT → finalize) and open (fileUrl → GET) the way web and phone do, as a dev test owner.
//   bun .agents/skills/verify-stella/scripts/latency-drive.ts [--n 5] [--kb 512]
import { randomUUID } from "node:crypto";
import { BackendClient } from "../../../../packages/contracts/backend/client";
import { adminApiSecret } from "../cli/dev-vars.mjs";

const args = process.argv.slice(2);
const flag = (name: string, d: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1]! : d; };
const N = Number(flag("--n", "5"));
const KB = Number(flag("--kb", "512"));
const baseUrl = process.env.STELLA_BACKEND_URL ?? "https://stella-v2-cloud-builder-dev.fromyou.workers.dev";
const session = await (await fetch(`${baseUrl}/api/admin/test-accounts/session`, { method: "POST", headers: { authorization: `Bearer ${adminApiSecret()}`, "content-type": "application/json" }, body: JSON.stringify({ email: `agent-latency-drive-${randomUUID().slice(0, 6)}@test.stella.local`, plan: "pro", usageMode: "unlimited" }) })).json();
const client = new BackendClient({ baseUrl, getToken: async () => session.token });
const bytes = new Uint8Array(KB * 1024).map((_, i) => i % 251);
for (let i = 0; i < N; i++) {
  const t0 = performance.now(); const m: Record<string, number> = {};
  const at = (k: string) => (m[k] = Math.round(performance.now() - t0));
  const path = `latency/file-${i}.bin`;
  const prepared = await client.call("drive.prepareUpload", { path, sizeBytes: bytes.byteLength, contentType: "application/octet-stream" }); at("prepared");
  const put = await fetch(prepared.uploadUrl, { method: "PUT", headers: { "Content-Type": prepared.contentType }, body: bytes }); at("put");
  if (!put.ok) throw new Error(`PUT ${put.status}`);
  await client.call("drive.finalizeUpload", { path: prepared.path, uploadId: prepared.uploadId, contentType: prepared.contentType, source: "upload" }); at("finalized");
  const t1 = performance.now();
  const url = await client.call("drive.fileUrl", { path: prepared.path }); m.openUrl = Math.round(performance.now() - t1);
  const got = await fetch((url as { url: string }).url); await got.arrayBuffer(); m.openBytes = Math.round(performance.now() - t1);
  console.log(JSON.stringify({ i, kb: KB, ...m }));
}
client.dispose();
process.exit(0);
