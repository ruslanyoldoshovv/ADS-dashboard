// Parol himoyasi: panel ochiq internetda turadi, shuning uchun login/parol so'raladi.
// Login: admin, parol: Vercel'dagi DASH_PASSWORD qiymati.
import { NextResponse } from "next/server";
import { ROP_USERS, ROP_HEADER, VIEW_USERS, VIEW_HEADER } from "./lib/rop";

export function middleware(req) {
  const pass = process.env.DASH_PASSWORD;
  if (!pass) {
    return new NextResponse("DASH_PASSWORD o'rnatilmagan. Vercel > Settings > Environment Variables'ga qo'shing.", { status: 503 });
  }
  // Parolsiz ochiladigan ikki manzil (ikkalasi ham ma'lumot ko'rsatmaydi):
  //  - amoCRM webhook: o'z kaliti bilan himoyalangan (kalit manzil ichida, lib/capi.js tekshiradi)
  //  - Vercel'ning kunlik avtomatik ishga tushirishi (cron): faqat "ok" qaytaradi, 10 daqiqada bir martadan ko'p ishlamaydi
  const path = req.nextUrl.pathname;
  if (path === "/api/amo-webhook") return NextResponse.next();
  // Telegram bot: o'z maxfiy kaliti bilan himoyalangan (lib/telegram.js tekshiradi)
  if (path === "/api/tg/webhook") return NextResponse.next();
  // Google Sheets eksporti: Google hisobi tokeni bilan himoyalangan (app/api/export/route.js tekshiradi)
  if (path === "/api/export") return NextResponse.next();
  if ((path === "/api/tg/cron" || path === "/api/tg/watch") && (req.headers.get("user-agent") || "").startsWith("vercel-cron")) return NextResponse.next();
  if (path === "/api/capi/sync" && (req.headers.get("user-agent") || "").startsWith("vercel-cron")) return NextResponse.next();
  // Sotuv bo'limi rahbarlari (ROP): faqat /rop bo'limiga kiradi, har biri o'z loyihasini ko'radi (lib/rop.js:
  // "rop" + ROP_PASSWORD -> Nexus School, "polaris" + ROP_PASSWORD_P4 -> Polaris Consulting).
  // Admin (login "admin") hamma joyga, shu jumladan /rop ga ham kira oladi.
  const isRop = path === "/rop" || path.startsWith("/rop/");
  // Loyiha egasi (faqat ko'rish): faqat /mijoz bo'limiga kiradi, lib/rop.js VIEW_USERS
  const isView = path === "/mijoz" || path.startsWith("/mijoz/");
  // Brauzerdan kelgan soxta loyiha sarlavhasi doim olib tashlanadi; uni faqat shu middleware qo'yadi
  const clean = new Headers(req.headers);
  clean.delete(ROP_HEADER);
  clean.delete(VIEW_HEADER);
  // Parollardagi tasodifiy bo'sh joy yoki qator oxiri (nusxalaganda qo'shilib qoladi) hisobga olinmaydi
  const adminPass = String(pass || "").trim();
  const auth = req.headers.get("authorization") || "";
  if (auth.startsWith("Basic ")) {
    try {
      // UTF-8 bo'yicha o'qiladi: parolda kirill yoki o'zbekcha harf (ʻ, ў) bo'lsa ham to'g'ri solishtiriladi
      const raw = atob(auth.slice(6));
      const txt = new TextDecoder().decode(Uint8Array.from(raw, (ch) => ch.charCodeAt(0)));
      const i = txt.indexOf(":");
      const user = txt.slice(0, i).trim().toLowerCase(), pw = txt.slice(i + 1).trim();
      if (user === "admin" && (pw === adminPass || raw.slice(raw.indexOf(":") + 1) === pass)) return NextResponse.next({ request: { headers: clean } });
      if (isRop) {
        const r = ROP_USERS.find((x) => x.user === user);
        const rp = r ? String(process.env[r.passEnv] || "").trim() : "";
        if (r && rp && pw === rp) { clean.set(ROP_HEADER, r.project); return NextResponse.next({ request: { headers: clean } }); }
      }
      if (isView) {
        const v = VIEW_USERS.find((x) => String(process.env[x.loginEnv] || "").trim().toLowerCase() === user && user);
        const vp = v ? String(process.env[v.passEnv] || "").trim() : "";
        // O'zgartirish so'rovlari (POST: reja, chegara saqlash) bu foydalanuvchiga yopiq: faqat ko'rish
        if (v && vp && pw === vp) {
          if (req.method !== "GET" && req.method !== "HEAD") return new NextResponse("Faqat ko'rish uchun ruxsat", { status: 403 });
          clean.set(VIEW_HEADER, v.project); return NextResponse.next({ request: { headers: clean } });
        }
      }
    } catch (e) { /* noto'g'ri sarlavha */ }
  }
  return new NextResponse("Kirish uchun login va parol kerak", {
    status: 401,
    headers: { "WWW-Authenticate": isRop ? 'Basic realm="Sotuv bo\'limi paneli"' : isView ? 'Basic realm="Loyiha paneli"' : 'Basic realm="Reklama paneli"' }
  });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
