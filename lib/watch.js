// Reklama to'xtashini kuzatish: har soatda (vercel.json > crons) barcha loyihalarning reklama akkauntlari tekshiriladi.
// Reklama to'xtasa yoki to'xtash xavfi bo'lsa, adminga Telegram'da ANIQ SABABI bilan xabar boradi:
//   • akkaunt holati (to'lov o'tmadi / qarz, bloklangan, tekshiruvda, yopilgan)
//   • xarajat limiti (spend cap) tugagan
//   • reklama rad etilgan yoki "muammo bor" (sababi Meta'dan olinadi)
//   • sarf to'xtagan: kecha sarf bo'lgan, bugun soat 11:00 dan keyin ham $0 (yoniq reklama bor-yo'qligi bilan)
//   • token / ruxsat muammosi
// Bir xil muammo qayta-qayta yuborilmaydi: holat Upstash'da saqlanadi, faqat YANGI muammo va HAL BO'LGAN muammo xabar qilinadi.
import cfg from "../projects.config";
import { projectEnv } from "./env";
import { reportProjects } from "./report";
import { cacheGet, cacheSet } from "./store";
import { tashkentNow } from "./calc";
import { esc } from "./telegram";

const API = "https://graph.facebook.com/v21.0";

// Akkaunt boshqa token bilan o'qiladigan bo'lsa ("ID@P3", lib/meta.js bilan bir xil qoida)
const ACC_TOKEN = {};
Object.keys(process.env).filter((k) => /^META_ACCOUNT_/.test(k)).forEach((k) => {
  String(process.env[k] || "").split(/[,;\s]+/).forEach((s) => {
    const m = /^(?:act[_=]?)?(\d+)@(P\d+)$/i.exec(s.trim());
    const t = m ? String(process.env["META_TOKEN_" + m[2].toUpperCase()] || "").trim() : "";
    if (t) ACC_TOKEN["act_" + m[1]] = t;
  });
});

async function get(path, token) {
  const res = await fetch(API + path, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error ? j.error.message : "HTTP " + res.status);
  return j;
}

// Meta akkaunt holati kodlari -> tushunarli sabab
const ACC_STATUS = {
  2: "Akkaunt bloklandi",
  3: "To'lov o'tmadi — kartani to'ldiring",
  7: "Akkaunt Meta tekshiruvida, reklama to'xtagan",
  8: "Qarz to'lanmagan — reklama yurmaydi",
  9: "To'lov kechikdi — tez to'lanmasa reklama to'xtaydi",
  100: "Akkaunt yopilmoqda",
  101: "Akkaunt yopilgan"
};
const ACC_ICON = { 2: "🔒", 3: "💳", 7: "🔍", 8: "💳", 9: "💳", 100: "🔒", 101: "🔒" };
const DISABLE_REASON = {
  1: "reklama siyosati buzilgan", 2: "intellektual mulk tekshiruvi", 3: "to'lov xavfi (karta/to'lov shubhali)",
  4: "akkaunt shubhali deb yopilgan", 5: "qo'shimcha tekshiruv", 6: "biznes tekshiruvi", 7: "butunlay yopilgan",
  8: "ishlatilmagan reseller akkaunti", 9: "uzoq ishlatilmagan akkaunt", 11: "Business Manager siyosati buzilgan",
  12: "akkaunt ma'lumotlari noto'g'ri", 15: "akkaunt buzib kirilgan (compromised)"
};

// Xato matni -> sabab (token / ruxsat)
function tokenReason(m) {
  const s = String(m || "");
  if (/API access blocked/i.test(s)) return "Meta API kirish bloklangan: yangi system user tokeni kerak";
  if (/expired|Session has|invalid.*token|OAuth/i.test(s)) return "Meta tokeni eskirgan yoki noto'g'ri: yangi token kerak";
  if (/permission|not grant|not authorized|does not exist|Unsupported get request/i.test(s)) return "Token bu akkauntga ruxsatga ega emas (system userga biriktirilmagan)";
  return "Meta'dan ma'lumot o'qilmadi: " + s.slice(0, 120);
}
const isAccessErr = (m) => /permission|not grant|not authorized|does not exist|Unsupported get request/i.test(String(m || ""));

// Rad etilgan / muammoli reklamaning sababi (Meta matni)
function adWhy(a) {
  const out = [];
  (a.issues_info || []).forEach((i) => { const t = i.error_message || i.error_summary; if (t) out.push(t); });
  const fb = a.ad_review_feedback && a.ad_review_feedback.global;
  if (fb) Object.entries(fb).forEach(([k, v]) => out.push(typeof v === "string" && v ? v : k));
  return Array.from(new Set(out)).join("; ").slice(0, 300);
}

// Meta'ning uzun (ruscha/inglizcha) sababi -> qisqa o'zbekcha
function shortWhy(t) {
  const x = String(t || "").toLowerCase();
  if (!x) return "";
  if (/платеж|оплат|payment|billing/.test(x)) return "to'lov muammosi";
  if (/до и после|before.and.after|тел[ао]|body|weight|вес/.test(x)) return "tana/vazn bo'yicha taqiqlangan tasvir";
  if (/здоров|health|медицин|medical|лекарств|drug|supplement|добавк/.test(x)) return "sog'liq bo'yicha taqiqlangan da'vo";
  if (/личн|personal attribute/.test(x)) return "shaxsga ishora (\"sizda ... bormi?\")";
  if (/целев|landing|страниц|destination|ссылк/.test(x)) return "sayt/havola muammosi";
  if (/запрещ|prohibit|наруш|violat|норм|policy|standards|правил/.test(x)) return "Meta qoidalari buzilgan";
  return String(t).slice(0, 60);
}

const money = (x) => "$" + (Math.round(x * 100) / 100).toFixed(2);

// Bitta akkauntni tekshirish -> { name, issues: { kalit: matn } }
async function checkAccount(acc, token, hour, prevIssues) {
  token = ACC_TOKEN[acc] || token;
  const issues = {};
  let info;
  try {
    info = await get(`/${acc}?fields=name,account_status,disable_reason,amount_spent,spend_cap,currency`, token);
  } catch (e) {
    const msg = String(e.message || e);
    issues[isAccessErr(msg) ? "noaccess" : "token"] = { i: "🔑", s: tokenReason(msg) };
    return { name: acc.replace("act_", ""), issues, access: !isAccessErr(msg) };
  }
  const name = info.name || acc;
  const st = Number(info.account_status);
  if (st !== 1 && ACC_STATUS[st]) {
    const dr = Number(info.disable_reason) || 0;
    issues["acc:" + st] = { i: ACC_ICON[st] || "🔒", s: ACC_STATUS[st] + (dr && DISABLE_REASON[dr] ? " (sabab: " + DISABLE_REASON[dr] + ")" : "") };
  }
  const cap = Number(info.spend_cap) || 0, spent = Number(info.amount_spent) || 0;
  if (cap > 0 && spent >= cap * 0.98) issues.cap = { i: "💰", s: "Xarajat limiti tugadi (" + money(spent / 100) + " / " + money(cap / 100) + ") — limitni oshiring" };
  else if (cap > 0 && spent >= cap * 0.9) issues.capnear = { i: "💰", s: "Xarajat limiti tugayapti (" + money(spent / 100) + " / " + money(cap / 100) + ")" };

  // Rad etilgan va "muammo bor" reklamalar (faqat siz o'chirmagan, ya'ni yoqilgan reklamalar)
  try {
    const flt = encodeURIComponent(JSON.stringify(["DISAPPROVED", "WITH_ISSUES"]));
    const j = await get(`/${acc}/ads?fields=id,name,effective_status,configured_status,issues_info,ad_review_feedback,adset{effective_status},campaign{effective_status}&effective_status=${flt}&limit=200`, token);
    // Faqat yoniq kampaniya va to'plamdagi reklamalar (pauzadagi eski nusxalar hisobga olinmaydi)
    const on = (x) => !x || !x.effective_status || x.effective_status === "ACTIVE" || x.effective_status === "WITH_ISSUES";
    (j.data || []).filter((a) => a.configured_status === "ACTIVE" && on(a.campaign) && on(a.adset)).forEach((a) => {
      const rej = a.effective_status === "DISAPPROVED";
      issues["ad:" + a.id + ":" + a.effective_status] = { i: rej ? "⛔" : "⚠️", ad: 1, rej, n: String(a.name || a.id).replace(/\s*—\s*Копия/g, "").slice(0, 30), w: shortWhy(adWhy(a)) };
    });
  } catch (e) { /* reklamalar o'qilmasa boshqa tekshiruvlar davom etadi */ }

  // Sarf to'xtadimi: kecha sarf bo'lgan, bugun 11:00 dan keyin ham deyarli 0
  const spendOf = async (preset) => {
    const j = await get(`/${acc}/insights?level=account&fields=spend&date_preset=${preset}`, token);
    return Number(((j.data || [])[0] || {}).spend) || 0;
  };
  try {
    const today = await spendOf("today");
    if (hour >= 11) {
      const yest = await spendOf("yesterday");
      if (yest >= 3 && today < 0.5) {
        let why;
        const other = Object.keys(issues).filter((k) => k !== "capnear");
        if (other.length) why = "";
        else {
          let active = 0;
          try {
            const flt = encodeURIComponent(JSON.stringify(["ACTIVE"]));
            const a = await get(`/${acc}/ads?fields=id&effective_status=${flt}&limit=1&summary=total_count`, token);
            active = Number(a.summary && a.summary.total_count) || (a.data || []).length;
          } catch (e) { active = -1; }
          why = active === 0
            ? "yoniq reklama yo'q (pauza yoki byudjet tugagan)"
            : "reklama yoniq, lekin ko'rsatilmayapti: to'lovni tekshiring";
        }
        issues.stop = { i: "📉", s: "Reklama to'xtagan: bugun " + money(today) + " (kecha " + money(yest) + ")" + (why ? " — " + why : "") };
      }
    } else if (prevIssues && prevIssues.stop && today < 0.5) issues.stop = prevIssues.stop; // ertalab holat saqlanadi
  } catch (e) { /* sarf o'qilmasa o'tkazib yuboriladi */ }

  return { name, issues, access: true };
}

// Barcha loyihalarni tekshiradi. Natija: { messages: [matn], state } — yangi va hal bo'lgan muammolar
// opts.all = true: o'zgarishdan qat'i nazar barcha joriy muammolar ro'yxati (/holat buyrug'i uchun; holat saqlanmaydi)
// opts.only = loyiha slug: faqat shu loyiha akkauntlari (sherik uchun)
// Natijada items: [{ slug, text }] — har xabar qaysi loyihaga tegishli (sheriklarga ajratib yuborish uchun)
export async function runWatch(opts) {
  opts = opts || {};
  const hour = tashkentNow(cfg).hour;
  const seen = new Set();
  const jobs = [];
  reportProjects().filter((p) => !opts.only || p.slug === opts.only).forEach((p) => {
    const c = projectEnv(p);
    c.metaAccounts.forEach((acc) => {
      if (seen.has(acc) || acc.startsWith("manual_")) return;
      seen.add(acc);
      jobs.push({ p, acc, token: c.metaToken });
    });
  });
  const res = await Promise.all(jobs.map(async (j) => {
    const key = "watch:" + j.acc;
    let prev = null;
    try { prev = await cacheGet(key); } catch (e) { prev = null; }
    let r;
    try { r = await checkAccount(j.acc, j.token, hour, prev && prev.issues); } catch (e) { r = { name: j.acc, issues: {}, access: true }; }
    // Ruxsati yo'q eski akkauntlar: birinchi marta ko'rilganda xabar qilinmaydi (oldindan ma'lum holat)
    if (!prev && r.issues.noaccess) prev = { issues: { noaccess: r.issues.noaccess } };
    const was = (prev && prev.issues) || {};
    const added = Object.keys(r.issues).filter((k) => !was[k]);
    // Eski formatdagi (matn) yozuvlar "hal bo'ldi" deb yuborilmaydi: ular yangi formatga o'tishda yo'qoladi
    const gone = Object.keys(was).filter((k) => !r.issues[k] && typeof was[k] !== "string");
    if (!opts.all) try { await cacheSet(key, { issues: r.issues, at: Date.now() }, 30 * 86400); } catch (e) { /* saqlanmasa keyingi safar qayta yuboriladi */ }
    return { ...j, ...r, added, gone, was };
  }));

  // Xabar: akkaunt boshiga 1 sarlavha, har muammo turi 1 qator, reklamalar bitta qatorga yig'iladi
  const txt = (v) => (typeof v === "string" ? v : v || {});
  const lines = (map, keys) => {
    const out = [], ads = { rej: [], warn: [] }, why = {};
    keys.forEach((k) => {
      const v = txt(map[k]);
      if (typeof v === "string") { out.push("• " + esc(v.split(":")[0])); return; }
      if (v.ad) { (v.rej ? ads.rej : ads.warn).push(v.n); if (v.w) why[v.rej ? "rej" : "warn"] = why[v.rej ? "rej" : "warn"] || v.w; return; }
      out.push(v.i + " " + esc(v.s));
    });
    const names = (a) => esc(a.slice(0, 3).join(", ")) + (a.length > 3 ? " +" + (a.length - 3) + " ta" : "");
    if (ads.rej.length) out.push("⛔ " + ads.rej.length + " ta reklama rad etildi: " + names(ads.rej) + (why.rej ? "\n    <i>" + esc(why.rej) + "</i>" : ""));
    if (ads.warn.length) out.push("⚠️ " + ads.warn.length + " ta reklamada muammo: " + names(ads.warn) + (why.warn ? "\n    <i>" + esc(why.warn) + "</i>" : ""));
    return out;
  };
  const items = [];
  res.forEach((r) => {
    const head = "<b>" + esc(r.p.short) + " · " + esc(r.name) + "</b>";
    if (opts.all) {
      const ks = Object.keys(r.issues).filter((k) => k !== "noaccess");
      if (ks.length) items.push({ slug: r.p.slug, text: "🚨 " + head + "\n" + lines(r.issues, ks).join("\n") });
      return;
    }
    if (r.added.length) items.push({ slug: r.p.slug, text: "🚨 " + head + "\n" + lines(r.issues, r.added).join("\n") });
    if (r.gone.length) items.push({ slug: r.p.slug, text: "✅ " + head + " — hal bo'ldi:\n" + lines(r.was, r.gone).join("\n") });
  });
  return { items, messages: items.map((x) => x.text), checked: res.length };
}
