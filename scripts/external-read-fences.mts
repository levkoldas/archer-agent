import { externalReadMutationDiagnostics, listUnresolvedExternalReadMutations, settleReadbackMutation } from "../packages/db/src/repositories/external-read-state.js";
import { db, closeDatabase } from "../packages/db/src/client.js";
try {
  const [command, reference, evidence, ...extra] = process.argv.slice(2);
  if (command === "settle") {
    if (!reference || !evidence || extra.length) throw new Error("Usage: pnpm cache:fences settle broker-wrapper:<reference> '<readback evidence>'");
    await settleReadbackMutation(reference, evidence);
    console.log("Readback recorded; display revision advanced.");
  } else if ((!command || command === "list") && reference === undefined) {
    const snapshot = await db.transaction(async (tx) => ({
      diagnostics: await externalReadMutationDiagnostics(tx),
      markers: await listUnresolvedExternalReadMutations(tx),
    }), { isolationLevel: "repeatable read", accessMode: "read only" });
    console.log(JSON.stringify(snapshot, null, 2));
  } else throw new Error("Usage: pnpm cache:fences list");
} finally { await closeDatabase(); }
