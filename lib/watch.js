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
  2: "Akkaunt BLOKLANGAN (disabled)",
  3: "To'lov o'tmadi: kartada pul yetmadi yoki karta rad etildi (akkauntda qarz bor). Kartani to'ldiring yoki boshqa karta qo'shing, keyin qarzni to'lang",
  7: "Akkaunt Meta xavfsizlik tekshiruvida (risk review): reklama to'xtatilgan",
  8: "To'lov kutilmoqda (pending settlement): qarz to'lanmaguncha reklama yurmaydi",
  9: "To'lov muammosi bo'yicha imtiyozli davr (grace period): tez orada to'lanmasa reklama to'xtaydi",
  100: "Akkaunt yopilish jarayonida",
  101: "Akkaunt YOPILGAN"
};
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
    issues[isAccessErr(msg) ? "noaccess" : "token"] = tokenReason(msg);
    return { name: acc.replace("act_", ""), issues, access: !isAccessErr(msg) };
  }
  const name = info.name || acc;
  const st = Number(info.account_status);
  if (st !== 1 && ACC_STATUS[st]) {
    const dr = Number(info.disable_reason) || 0;
    issues["acc:" + st] = ACC_STATUS[st] + (dr && DISABLE_REASON[dr] ? " (Meta sababi: " + DISABLE_REASON[dr] + ")" : "");
  }
  const cap = Number(info.spend_cap) || 0, spent = Number(info.amount_spent) || 0;
  if (cap > 0 && spent >= cap * 0.98) issues.cap = "Akkaunt xarajat limiti (spend cap) tugagan: " + money(spent / 100) + " / " + money(cap / 100) + ". Ads Manager > To'lov sozlamalari'da limitni oshiring yoki tiklang";
  else if (cap > 0 && spent >= cap * 0.9) issues.capnear = "Xarajat limiti (spend cap) tugashiga oz qoldi: " + money(spent / 100) + " / " + money(cap / 100);

  // Rad etilgan va "muammo bor" reklamalar (faqat siz o'chirmagan, ya'ni yoqilgan reklamalar)
  try {
    const flt = encodeURIComponent(JSON.stringify(["DISAPPROVED", "WITH_ISSUES"]));
    const j = await get(`/${acc}/ads?fields=id,name,effective_status,configured_status,issues_info,ad_review_feedback,campaign{name}&effective_status=${flt}&limit=100`, token);
    (j.data || []).filter((a) => a.configured_status === "ACTIVE").slice(0, 8).forEach((a) => {
      const what = a.effective_status === "DISAPPROVED" ? "Reklama RAD ETILDI" : "Reklamada muammo";
      const why = adWhy(a);
      issues["ad:" + a.id + ":" + a.effective_status] = what + ": «" + (a.name || a.id) + "»" + (a.campaign && a.campaign.name ? " (" + a.campaign.name + ")" : "") + (why ? ". Sabab: " + why : "");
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
        if (other.length) why = "sababi yuqorida";
        else {
          let active = 0;
          try {
            const flt = encodeURIComponent(JSON.stringify(["ACTIVE"]));
            const a = await get(`/${acc}/ads?fields=id&effective_status=${flt}&limit=1&summary=total_count`, token);
            active = Number(a.summary && a.summary.total_count) || (a.data || []).length;
          } catch (e) { active = -1; }
          why = active === 0
            ? "yoniq reklama qolmagan: kampaniya/to'plamlar pauzada, muddati tugagan yoki byudjeti tugagan"
            : "reklamalar yoniq, lekin Meta ko'rsatmayapti. Ko'pincha sababi: kartadan to'lov yechilmadi (balans/limit), to'lov chegarasi (billing threshold) yoki auktsion. Ads Manager > To'lov'ni tekshiring";
        }
        issues.stop = "Bugun sarf " + money(today) + " (kecha " + money(yest) + "): reklama to'xtagan, " + why;
      }
    } else if (prevIssues && prevIssues.stop && today < 0.5) issues.stop = prevIssues.stop; // ertalab holat saqlanadi
  } catch (e) { /* sarf o'qilmasa o'tkazib yuboriladi */ }

  return { name, issues, access: true };
}

// Barcha loyihalarni tekshiradi. Natija: { messages: [matn], state } — yangi va hal bo'lgan muammolar
// opts.all = true: o'zgarishdan qat'i nazar barcha joriy muammolar ro'yxati (/holat buyrug'i uchun)
export async function runWatch(opts) {
  opts = opts || {};
  const hour = tashkentNow(cfg).hour;
  const seen = new Set();
  const jobs = [];
  reportProjects().forEach((p) => {
    const c = projectEnv(p);
    c.metaAccounts.forEach((acc) => {
      if (seen.has(acc)) return;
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
    const gone = Object.keys(was).filter((k) => !r.issues[k]);
    try { await cacheSet(key, { issues: r.issues, at: Date.now() }, 30 * 86400); } catch (e) { /* saqlanmasa keyingi safar qayta yuboriladi */ }
    return { ...j, ...r, added, gone, was };
  }));

  const msgs = [];
  res.forEach((r) => {
    const head = "<b>" + esc(r.p.short) + "</b> · " + esc(r.name) + " (" + r.acc.replace("act_", "") + ")";
    if (opts.all) {
      const ks = Object.keys(r.issues).filter((k) => k !== "noaccess");
      if (ks.length) msgs.push("🚨 " + head + "\n" + ks.map((k) => "• " + esc(r.issues[k])).join("\n"));
      return;
    }
    if (r.added.length) msgs.push("🚨 " + head + "\n" + r.added.map((k) => "• " + esc(r.issues[k])).join("\n"));
    if (r.gone.length) msgs.push("✅ " + head + " — hal bo'ldi:\n" + r.gone.map((k) => "• " + esc(String(r.was[k]).split(":")[0])).join("\n"));
  });
  return { messages: msgs, checked: res.length };
}
