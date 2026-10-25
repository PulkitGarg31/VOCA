import User from "@/models/User";
import AiUsage from "@/models/AiUsage";

// Lifetime free-AI budgets (owner's key only). Raising these constants and
// redeploying is the only reset lever, by design.
export const LIMITS = {
  chat: 50,   // AI chat messages per account
  helper: 50, // word-helper calls per account
  ip: 200,    // all AI calls per client IP
};

// Atomically consume one unit of a per-account budget. `field` is
// "aiChatsUsed" or "aiHelperUsed". Returns { ok, remaining }; ok:false means
// the budget was already exhausted (and nothing was consumed).
// Callers must `await connectDB()` first (bufferCommands is off in this repo).
// ok:false is also returned when the user doc doesn't exist (planned callers
// load the user first, so they never hit that ambiguity).
export async function lifetimeQuota(userId, field, limit) {
  const updated = await User.findOneAndUpdate(
    {
      _id: userId,
      $or: [{ [field]: { $lt: limit } }, { [field]: { $exists: false } }],
    },
    { $inc: { [field]: 1 } },
    { new: true }
  ).select(field);
  if (!updated) return { ok: false, remaining: 0 };
  return { ok: true, remaining: Math.max(0, limit - updated[field]) };
}

// Atomically consume one unit of the per-IP budget. ok:false when over.
// Note: `count` keeps incrementing past the limit, so never derive a
// "remaining" value from it.
export async function ipQuota(ip, limit) {
  const doc = await AiUsage.findOneAndUpdate(
    { key: `ai:ip:${ip}` },
    { $inc: { count: 1 } },
    { upsert: true, new: true }
  );
  return { ok: doc.count <= limit };
}

// Give back the units a request consumed (account `field` + IP) when the AI
// call then failed without producing a reply, so provider outages and retired
// models don't burn lifetime credits. Never drops a counter below zero.
export async function refundQuota(userId, field, ip) {
  await Promise.all([
    User.updateOne({ _id: userId, [field]: { $gt: 0 } }, { $inc: { [field]: -1 } }),
    AiUsage.updateOne({ key: `ai:ip:${ip}`, count: { $gt: 0 } }, { $inc: { count: -1 } }),
  ]);
}
