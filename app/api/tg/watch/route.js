// Reklama to'xtashini kuzatish (lib/watch.js): Vercel har soatda 08:00–22:00 (Toshkent) ishga tushiradi (vercel.json > crons).
// Yangi muammo yoki hal bo'lgan muammo bo'lsa, adminga Telegram'da sababi bilan xabar ketadi.
import { tgSend, tgReady } from "../../../../lib/telegram";
import { tgRead, lockTry, storeReady } from "../../../../lib/store";
import { runWatch } from "../../../../lib/watch";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  if (!tgReady() || !storeReady()) return Response.json({ ok: false });
  let free = false;
  try { free = await lockTry("tg-watch", 600); } catch (e) { free = false; }
  if (!free) return Response.json({ ok: true, band: true });
  const S = await tgRead();
  const r = await runWatch();
  if (S.admin && r.messages.length) {
    try { await tgSend(S.admin, "⚠️ <b>Reklama kuzatuvi</b>\n\n" + r.messages.join("\n\n")); } catch (e) { /* o'tkazib yuboriladi */ }
  }
  // Sheriklar (tg hash: "partner:<telegram id>" = loyiha): faqat o'z loyihasi bo'yicha xabar oladi
  for (const [k, slug] of Object.entries(S)) {
    if (!k.startsWith("partner:")) continue;
    const mine = r.items.filter((x) => x.slug === slug).map((x) => x.text);
    if (mine.length) { try { await tgSend(k.slice(8), "⚠️ <b>Reklama kuzatuvi</b>\n\n" + mine.join("\n\n")); } catch (e) { /* o'tkazib yuboriladi */ } }
  }
  return Response.json({ ok: true, akkauntlar: r.checked, xabarlar: r.messages.length });
}
