// Telegram hisoboti: panel hisoblagan ko'rsatkichlardan qisqa matn (HTML). Panel bilan bir xil raqamlar chiqadi.
import cfg from "../projects.config";
import { getProjectData, projectStatus } from "./data";
import { buildView, tashkentNow } from "./calc";
import { getUsdRate } from "./rate";
import { getPlans, planEntry, projectWithThresholds } from "./store";
import { buildDailyPlan, monthKey } from "./plan";
import { resolveRange } from "./range";
import { esc } from "./telegram";
import { projectEnv } from "./env";
import { fetchLeadDirectSplit } from "./meta";
import { adGroup, leadCountry, OTHER } from "./country";
import { fetchLeads } from "./amo";
import { nkey } from "./stages";

// Davlat bayroqlari (hisobotda davlat nomi oldidan). Topilmasa 🌍
const FLAGS = { ITALIYA: "🇮🇹", ITALY: "🇮🇹", KIPR: "🇨🇾", CYPRUS: "🇨🇾", MALAYZIYA: "🇲🇾", MALAYSIA: "🇲🇾", GERMANIYA: "🇩🇪", GERMANY: "🇩🇪",
  LATVIYA: "🇱🇻", LATVIA: "🇱🇻", LITVA: "🇱🇹", LITHUANIA: "🇱🇹", ESTONIYA: "🇪🇪", POLSHA: "🇵🇱", POLAND: "🇵🇱", CHEXIYA: "🇨🇿", VENGRIYA: "🇭🇺", HUNGARY: "🇭🇺",
  FRANSIYA: "🇫🇷", FRANCE: "🇫🇷", ISPANIYA: "🇪🇸", SPAIN: "🇪🇸", AVSTRIYA: "🇦🇹", AUSTRIA: "🇦🇹", ANGLIYA: "🇬🇧", UK: "🇬🇧", BRITANIYA: "🇬🇧",
  AQSH: "🇺🇸", USA: "🇺🇸", KANADA: "🇨🇦", CANADA: "🇨🇦", TURKIYA: "🇹🇷", TURKEY: "🇹🇷", KOREYA: "🇰🇷", KOREA: "🇰🇷", XITOY: "🇨🇳", CHINA: "🇨🇳",
  YAPONIYA: "🇯🇵", JAPAN: "🇯🇵", BAA: "🇦🇪", DUBAY: "🇦🇪", DUBAI: "🇦🇪", RUSSIYA: "🇷🇺", ROSSIYA: "🇷🇺", QOZOGISTON: "🇰🇿", AVSTRALIYA: "🇦🇺", AUSTRALIA: "🇦🇺",
  FINLANDIYA: "🇫🇮", SHVETSIYA: "🇸🇪", NIDERLANDIYA: "🇳🇱", GOLLANDIYA: "🇳🇱", BELGIYA: "🇧🇪", SHVEYSARIYA: "🇨🇭", BOLGARIYA: "🇧🇬", RUMINIYA: "🇷🇴", SERBIYA: "🇷🇸", GRUZIYA: "🇬🇪" };
const flagOf = (k) => FLAGS[String(k).replace(/[^A-Z]/g, "")] || "🌍";

export const reportProjects = () => cfg.projects.filter((p) => projectStatus(p).ok);

// key: "yesterday" (kecha) yoki "today" (bugun hozirgacha). opts.ads: reklamalar bo'yicha eng yaxshi/yomon ro'yxati
export async function loadView(p0, key) {
  const p = await projectWithThresholds(p0); // paneldan saqlangan chegaralar
  const now = tashkentNow(cfg);
  const range = resolveRange({ r: key }, now);
  const [plans, rate] = await Promise.all([getPlans(), getUsdRate(cfg)]);
  const plan = buildDailyPlan(p, range.planMonth, planEntry(plans, p, range.planMonthKey));
  const isCur = range.planMonth.y === now.y && range.planMonth.m === now.m;
  const todayPlan = isCur ? plan : buildDailyPlan(p, now, planEntry(plans, p, monthKey(now, 0)));
  const D = await getProjectData(p, range, { planToday: todayPlan.byDay[now.day] || 0, rate: rate.rate });
  const v = buildView(p, D, cfg, "ad", { rate, plan, planMonth: range.planMonth, showToday: range.includesToday });
  return { v, D, range };
}

export async function buildReport(p, key, opts) {
  const o = opts || {};
  const { v, range } = await loadView(p, key);
  const k = (label) => v.kpis.find((x) => x.label === label || x.label.startsWith(label));
  const line = (icon, label, kpi, extra) => kpi ? icon + " " + label + ": <b>" + esc(kpi.value) + "</b>" + (extra || "") + (kpi.flag ? " ⚠️" : "") : null;
  const f = (label) => { const s = v.funnel.find((x) => x.label === label); return s ? s.count : null; };
  const L = [];
  L.push("📊 <b>" + esc(p.name) + "</b>");
  L.push("🗓 " + esc(range.label));
  // CRM uzilishi bo'lsa: hisobot boshida ogohlantirish (CRM'ga asoslangan raqamlar to'liq emas)
  if (v.crmGap && v.crmGap.bad) { L.push(""); L.push("🚨 <b>CRM'ga " + v.crmGap.gap + " ta lid tushmagan</b> (Meta formasida " + v.crmGap.meta + ", CRM'da reklamadan " + v.crmGap.crm + "). Sarf, lid va Meta CPL Meta bo'yicha to'g'ri; sifat ko'rsatkichlari CRM to'ldirilgach hisoblanadi."); }
  L.push("");
  L.push(line("💰", "Sarf", k("Umumiy sarf")));
  const jl = k("Jami lid"), G = v.crmGap, GAP = !!(G && G.bad);
  // Lid: Meta forma lidlari (Ads Manager bilan bir xil) va CRM'dagi soni yonma-yon
  if (G && G.meta != null) L.push("👥 Lid: <b>" + G.meta + "</b> (Meta formasi) · CRM'da <b>" + esc(jl ? jl.value : "—") + "</b>" + (jl && jl.note ? " <i>(" + esc(jl.note.split(" · ")[0]) + ")</i>" : ""));
  else L.push(jl ? "👥 Lid: <b>" + esc(jl.value) + "</b>" + (jl.note ? " <i>(" + esc(jl.note) + ")</i>" : "") : null);
  L.push(line("💵", "Meta CPL", k("Meta CPL")));
  const fn = v.funnel || [];
  if (v.metaOnly) { L.push("ℹ️ <i>CRM ulanmagan: faqat Meta ko'rsatkichlari</i>"); o.ads = false; }
  const sq = k("Sifatli lid ulushi"), good = p.crm === "bitrix" ? (fn[1] || {}).count : (fn[2] || {}).count;
  if (v.metaOnly) { /* CRM yo'q: sifat, keldi, sotuv yozilmaydi */ }
  else if (GAP) L.push("✅ Sifatli lid va 🎯 sifatli lid narxi: ⏳ <i>CRM to'liq emas, hisoblanmadi</i>");
  else {
    L.push(sq ? "✅ Sifatli lid: <b>" + esc(good || "—") + "</b> (" + esc(sq.value) + ")" + (sq.flag ? " ⚠️" : "") : null);
    L.push(line("🎯", "Sifatli lid narxi", k("Sifatli lid narxi")));
  }
  // Voronka qadamlari tartibi bo'yicha (bosqich nomlari loyihada har xil bo'lishi mumkin)
  const visit = p.crm === "bitrix" ? null : fn[4] ? fn[4].count : null, sale = fn.length ? fn[fn.length - 1].count : null;
  if (v.metaOnly) { /* o'tkazib yuboriladi */ }
  else if (p.crm === "bitrix") L.push("📦 Buyurtma: <b>" + esc(sale || 0) + "</b>");
  else L.push("🤝 Keldi: <b>" + esc(visit || 0) + "</b> · 💳 Sotuv: <b>" + esc(sale || 0) + "</b>");
  const sn = v.metaOnly ? null : k("Sotuv narxi");
  if (sn && sn.value !== "—") L.push("🧾 " + (p.crm === "bitrix" ? "Buyurtma narxi" : "Sotuv narxi") + ": <b>" + esc(sn.value) + "</b>");
  const roas = k("ROAS");
  if (roas && Number(String(roas.value).replace("x", "")) > 0) L.push("📈 ROAS: <b>" + esc(roas.value) + "</b> · " + esc(roas.note.split(" · ")[0]));
  // Oylik reja
  if (v.plan && v.plan.monthPlan !== "0") {
    L.push("");
    L.push("📅 <b>" + esc(v.plan.monthTitle) + " rejasi</b>: " + esc(v.plan.fact) + " / " + esc(v.plan.monthPlan) + " " + esc(v.planUnit) + " (" + esc(v.plan.monthPct) + ")" + (v.plan.pace !== "—" ? " · tezlik " + esc(v.plan.pace) : ""));
  }
  // Reklamalar: sifatli lid narxi bo'yicha eng yaxshi va eng yomon (kamida 3 lid bo'lganlar)
  if (o.ads !== false && !GAP) { // CRM to'liq bo'lmasa sifat bo'yicha reklamalar reytingi berilmaydi
    const ads = v.rows.filter((r) => r.sv && r.sv.spend > 0 && r.sv.leads >= 3);
    const withQ = ads.filter((r) => r.sv.qCpl != null).sort((a, b) => a.sv.qCpl - b.sv.qCpl);
    const zero = ads.filter((r) => r.sv.qCpl == null && r.sv.spend > 0).sort((a, b) => b.sv.spend - a.sv.spend);
    const nm = (r) => esc(String(r.name).slice(0, 40));
    if (withQ.length) {
      L.push("");
      L.push("🏆 <b>Eng yaxshi reklamalar</b> (sifatli lid narxi):");
      withQ.slice(0, 3).forEach((r, i) => L.push((i + 1) + ". " + nm(r) + " — <b>" + esc(r.qCpl) + "</b> · " + r.leads + " lid, " + r.good + " sifatli"));
    }
    const worst = zero.concat(withQ.slice(3).reverse()).slice(0, 3);
    if (worst.length) {
      L.push("🔻 <b>E'tibor kerak:</b>");
      worst.forEach((r) => L.push("• " + nm(r) + " — " + (r.sv.qCpl == null ? "<b>sifatli lid yo'q</b>" : "<b>" + esc(r.qCpl) + "</b>") + " · sarf " + esc(r.spend) + ", " + r.leads + " lid"));
    }
  }
  // Ogohlantirishlar (qizil va sariq)
  const al = (v.alerts || []).filter((a) => (a.isRed || a.isAmber) && !/^CRM.ga \d+ ta lid/.test(a.title)); // CRM uzilishi yuqorida alohida yozilgan
  if (al.length) {
    L.push("");
    L.push("⚠️ <b>Ogohlantirishlar</b>:");
    al.slice(0, 5).forEach((a) => { const t = String(a.text || "").replace(/\s+/g, " "); L.push((a.isRed ? "🔴 <b>" : "🟡 <b>") + esc(a.title) + "</b>" + (t ? " — " + esc(t.length > 140 ? t.slice(0, 137) + "..." : t) : "")); });
  }
  if (o.panel) { L.push(""); L.push('🔗 <a href="' + esc(o.panel) + '?p=' + p.slug + '&r=' + key + '">Panelda ochish</a>'); }
  return { text: L.filter((x) => x !== null).join("\n"), red: v.redCount, amber: v.amberCount, kpis: v.kpis, crmGap: v.crmGap, metaOnly: v.metaOnly };
}

// Admin uchun qisqa umumiy xulosa: har loyiha bir qator
export function digestLine(p, r) {
  const g = (label) => { const x = r.kpis.find((k) => k.label === label || k.label.startsWith(label)); return x ? x.value : "—"; };
  return "• <b>" + esc(p.short) + "</b>: sarf " + esc(g("Umumiy sarf")) + ", lid " + esc(g("Jami lid")) + (r.metaOnly ? ", CPL " + esc(g("Meta CPL")) + " <i>(faqat Meta)</i>" : ", sifatli lid narxi " + esc(g("Sifatli lid narxi"))) + (r.red ? " · 🔴 " + r.red : "") + (r.amber ? " · 🟡 " + r.amber : "") + (r.crmGap && r.crmGap.bad ? " · 🚨 CRM'ga " + r.crmGap.gap + " ta lid tushmagan" : "");
}

// ---------------------------------------------------------------------
// GURUH uchun qisqa hisobot: lid forma (sarf, lid, lid narxi), Direct (sarf, yozishmalar, narxi), jami kunlik.
// Lid soni = Meta lid formalari (Ads Manager bilan bir xil). Kiruvchi qo'ng'iroqlar qo'shilmaydi.
// ---------------------------------------------------------------------

// key: "yesterday" | "today", yoki opts.from/opts.to ("YYYY-MM-DD") bilan ixtiyoriy kun/oraliq (/kun buyrug'i)
export async function buildGroupReport(p, key, opts) {
  const now = tashkentNow(cfg);
  const range = opts && opts.from ? resolveRange({ from: opts.from, to: opts.to || opts.from }, now) : resolveRange({ r: key }, now);
  const c = projectEnv(p);
  // groupReport: "countries" -> har bir davlat (va vakansiya) alohida blok, oxirida jami
  const byGroup = p.groupReport === "countries" && p.countries;
  const groupOf = byGroup ? (name) => adGroup(name, p.countries) : null;
  const parts = await Promise.all(c.metaAccounts.map((account) => fetchLeadDirectSplit({ token: c.metaToken, account, since: range.fromStr, until: range.toStr, groupOf }).catch((e) => ({ err: String(e.message || e) }))));
  const ok = parts.filter((x) => !x.err);
  if (!ok.length) throw new Error(parts.map((x) => x.err).join(" | "));
  const sum = (f) => Math.round(ok.reduce((s, x) => s + f(x), 0) * 100) / 100;
  const L = { spend: sum((x) => x.lead.spend), n: sum((x) => x.lead.leads) };
  const D = { spend: sum((x) => x.direct.spend), n: sum((x) => x.direct.msgs) };
  const C = { spend: sum((x) => (x.call ? x.call.spend : 0)), n: sum((x) => (x.call ? x.call.calls : 0)) }; // qo'ng'iroq targeti
  const hasCall = C.spend > 0 || C.n > 0;
  const usd = p.currency === "USD";
  const money = (v) => usd ? "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : Math.round(v).toLocaleString("ru-RU").replace(/,/g, " ") + " so'm";
  const per = (s, n) => (n > 0 ? money(s / n) : "—");
  const T = [];
  T.push("📊 <b>" + esc(p.name) + "</b>");
  // Bugun: sana yozilmaydi (eski hisobotlar bilan adashtirmaslik uchun). Kecha va boshqa davrlar: sana bilan.
  T.push(key === "today" ? "🗓 Bugun (hozirgacha)" : "🗓 " + esc(range.label));
  const hasLead = L.spend > 0 || L.n > 0, hasDirect = D.spend > 0 || D.n > 0;
  let tailLine = null, extraN = 0, extraErr = null, vac = null;
  const XL = p.extraLeads || null; // masalan Polaris: Google Form orqali tushgan sertifikatsizlar (Meta'da lid emas, faqat CRM'da)
  if (byGroup) {
    // Guruhlar yig'indisi (bir nechta akkaunt bo'lsa qo'shiladi)
    const G = {};
    const gOf = (k) => (G[k] = G[k] || { ls: 0, ln: 0, ds: 0, dn: 0, xn: 0, cs: 0, cn: 0 });
    ok.forEach((x) => Object.keys(x.groups || {}).forEach((k) => {
      const g = gOf(k), s2 = x.groups[k];
      g.ls += s2.lead.spend; g.ln += s2.lead.leads; g.ds += s2.direct.spend; g.dn += s2.direct.msgs;
      if (s2.call) { g.cs += s2.call.spend; g.cn += s2.call.calls; }
    }));
    // Qo'shimcha lidlar: amoCRM'da shu tegli, shu davrda tushgan lidlar; davlati "<DAVLAT>_LEADS" tegidan
    if (XL && c.amoSub && c.amoToken) {
      try {
        const off = cfg.timezoneOffsetHours * 3600;
        const ts = (o) => Math.floor(Date.UTC(o.y, o.m, o.d) / 1000) - off;
        const fromTs = ts(range.from), toTs = Math.min(ts(range.to) + 86399, Math.floor(Date.now() / 1000));
        const want = nkey(XL.tag);
        (await fetchLeads(c.amoSub, c.amoToken, fromTs, toTs)).forEach((l) => {
          const tags = ((l._embedded && l._embedded.tags) || []).map((t) => nkey(t.name));
          if (!tags.includes(want)) return;
          gOf(leadCountry(l, p.countries)).xn++; extraN++;
        });
      } catch (e) { extraErr = String(e.message || e).slice(0, 120); }
    }
    const VAK = "VAKANSIYA", XW = (XL && XL.label) || "qo'shimcha", XM = (XL && XL.mainLabel) || "asosiy";
    const keys = Object.keys(G).filter((k) => G[k].ls + G[k].ds + G[k].cs > 0 || G[k].ln + G[k].dn + G[k].xn + G[k].cn > 0)
      .sort((a, b) => (a === OTHER) - (b === OTHER) || (a === VAK) - (b === VAK) || (G[b].ls + G[b].ds + G[b].cs) - (G[a].ls + G[a].ds + G[a].cs));
    keys.forEach((k) => {
      const g = G[k], all = g.ln + g.xn;
      T.push("");
      T.push((k === VAK ? "💼 " : k === OTHER ? "📁 " : flagOf(k) + " ") + "<b>" + esc(k === OTHER ? "BOSHQA" : k) + "</b>");
      if (g.ls > 0 || all > 0 || !(g.ds > 0 || g.dn > 0 || g.cs > 0 || g.cn > 0)) {
        T.push("💰 Sarf: <b>" + money(g.ls) + "</b>");
        if (g.xn > 0) {
          T.push("👥 Lid: <b>" + all + "</b> (" + g.ln + " " + XM + " + " + g.xn + " " + XW + ")");
          T.push("💵 Lid narxi: <b>" + per(g.ls, all) + "</b> (hammasi bo'yicha)");
          T.push("🎓 " + XM.charAt(0).toUpperCase() + XM.slice(1) + " lid narxi: <b>" + per(g.ls, g.ln) + "</b>");
        } else {
          T.push("👥 Lid: <b>" + g.ln + "</b>");
          T.push("💵 Lid narxi: <b>" + per(g.ls, g.ln) + "</b>");
        }
      }
      if (g.ds > 0 || g.dn > 0) {
        T.push("💬 Direct sarf: <b>" + money(g.ds) + "</b> · yozishmalar: <b>" + g.dn + "</b> · narxi: <b>" + per(g.ds, g.dn) + "</b>");
      }
      if (g.cs > 0 || g.cn > 0) {
        T.push("📞 Qo'ng'iroq sarf: <b>" + money(g.cs) + "</b> · qo'ng'iroqlar: <b>" + g.cn + "</b> · narxi: <b>" + per(g.cs, g.cn) + "</b>");
      }
    });
    // Vakansiya (masalan SALES MANAGER kampaniyasi): yuqorida alohida blok, JAMI'ga qo'shilmaydi
    if (G[VAK]) vac = G[VAK];
  }
  else if (hasLead || !(hasDirect || hasCall)) {
    T.push("");
    T.push("📝 <b>LID FORMA</b>");
    T.push("💰 Sarf: <b>" + money(L.spend) + "</b>");
    T.push("👥 Lid: <b>" + L.n + "</b>");
    T.push("💵 Lid narxi: <b>" + per(L.spend, L.n) + "</b>");
  }
  if (hasDirect && !byGroup) {
    T.push("");
    T.push("💬 <b>DIRECT (yozishmalar)</b>");
    T.push("💰 Sarf: <b>" + money(D.spend) + "</b>");
    T.push("✉️ Yozishmalar: <b>" + D.n + "</b>");
    T.push("💵 1 yozishma narxi: <b>" + per(D.spend, D.n) + "</b>");
  }
  if (hasCall && !byGroup) {
    T.push("");
    T.push("📞 <b>QO'NG'IROQ TARGETI</b>");
    T.push("💰 Sarf: <b>" + money(C.spend) + "</b>");
    T.push("☎️ Qo'ng'iroqlar: <b>" + C.n + "</b>");
    T.push("💵 1 qo'ng'iroq narxi: <b>" + per(C.spend, C.n) + "</b>");
  }
  T.push("");
  T.push("━━━━━━━━━━━━");
  T.push("📌 <b>JAMI KUNLIK</b>" + (vac ? " <i>(vakansiyasiz)</i>" : ""));
  if (vac) { // Vakansiya sarfi va lidlari jamidan ayiriladi
    L.spend = Math.round((L.spend - vac.ls) * 100) / 100; L.n -= vac.ln;
    D.spend = Math.round((D.spend - vac.ds) * 100) / 100; D.n -= vac.dn;
    C.spend = Math.round((C.spend - vac.cs) * 100) / 100; C.n -= vac.cn;
    extraN -= vac.xn;
  }
  T.push("💰 Xarajat: <b>" + money(L.spend + D.spend + C.spend) + "</b>");
  const XW2 = (XL && XL.label) || "qo'shimcha";
  const leadTxt = extraN > 0 ? "<b>" + (L.n + extraN) + "</b> (" + L.n + " Meta formasi + " + extraN + " " + XW2 + ")" : "<b>" + L.n + "</b>";
  if (extraN > 0) { T.push("👥 Lid: " + leadTxt); if (hasDirect) T.push("✉️ Yozishmalar: <b>" + D.n + "</b>"); }
  else T.push(hasDirect ? "👥 Lid + yozishma: <b>" + L.n + " + " + D.n + " = " + (L.n + D.n) + "</b>" : "👥 Lid: <b>" + L.n + "</b>");
  if (hasCall) T.push("📞 Qo'ng'iroqlar: <b>" + C.n + "</b>");
  if (L.n > 0 && (byGroup || hasDirect || hasCall)) T.push("💵 Lid narxi: <b>" + per(L.spend, L.n + Math.max(extraN, 0)) + "</b>");
  if (tailLine) T.push(tailLine);
  if (extraErr) T.push("<i>Eslatma: " + esc(XW2) + " lidlar CRM'dan o'qilmadi.</i>");
  if (parts.length > ok.length) T.push("<i>Eslatma: " + (parts.length - ok.length) + " ta reklama akkaunti o'qilmadi.</i>");
  return { text: T.join("\n"), lead: L, direct: D };
}
