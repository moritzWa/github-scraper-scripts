// Writes the xai_connection field (ex-xAI / current xAI / follows-xai-alum / none) on every xAI-stream user.
//   npx tsx src/xai/tag.ts
import dotenv from "dotenv";
import { MongoClient } from "mongodb";
import { selfDeclaredXai, xaiConnection } from "./classify.js";

dotenv.config();

async function main() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27018");
  await client.connect();
  const users = client.db(process.env.MONGODB_DB).collection<any>("users");
  const counts: Record<string, number> = {};
  const ops: any[] = [];
  for await (const u of users.find({ $or: [{ xaiStream: true }, { xai: { $exists: true } }, { xaiParents: { $exists: true } }] }, { projection: { xai: 1, xaiParents: 1, bio: 1, company: 1 } })) {
    const self = selfDeclaredXai(u.bio, u.company);
    const conn = xaiConnection({ xai: u.xai ?? (self ? { status: self } : null), xaiParents: u.xaiParents });
    counts[conn] = (counts[conn] ?? 0) + 1;
    ops.push({ updateOne: { filter: { _id: u._id }, update: { $set: { xai_connection: conn } } } });
    if (ops.length >= 1000) await users.bulkWrite(ops.splice(0), { ordered: false });
  }
  if (ops.length) await users.bulkWrite(ops, { ordered: false });
  console.log("xai_connection:", counts);
  await client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
