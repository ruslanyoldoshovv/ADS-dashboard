// Meta Marketing API: reklama darajasidagi sarf va lidlar.
import cfg from "../projects.config";
const API = "https://graph.facebook.com/v21.0";

// Akkaunt boshlanish sanasi (projects.config -> metaAccountStart): akkaunt oldin boshqa loyihada ishlatilgan bo'lsa,
// shu sanadan oldingi ma'lumot hech qayerda (panel, guruh hisoboti, Sheets) hisoblanmaydi.
const ACC_START = {};
(cfg.projects || []).forEach((p) => Object.entries(p.metaAccountStart || {}).forEach(([id, d]) => { ACC_START["act_" + String(id).replace(/^act_/, "")] = d; }));
const todayTk = () => new Date(Date.now() + (cfg.timezoneOffsetHours || 5) * 3600000).toISOString().slice(0, 10);
// URL'dagi davrni akkaunt boshlanish sanasiga moslaydi. Davr butunlay boshlanishdan oldin bo'lsa: null (so'rov yuborilmaydi)
function clipUrl(url) {
  const m = /\/(act_\d+)\/insights/.exec(url);
  const start = m && ACC_START[m[1]];
  if (!start) return url;
  if (/date_preset=today/.test(url)) return todayTk() < start ? null : url;
  const tm = /time_range=([^&]+)/.exec(url);
  if (!tm) return url;
  const r = JSON.parse(decodeURIComponent(tm[1]));
  if (r.until < start) return null;
  if (r.since >= start) return url;
  return url.replace(tm[0], "time_range=" + encodeURIComponent(JSON.stringify({ since: start, until: r.until })));
}

// Akkaunt boshqa biznes-portfeldagi tokendan o'qilishi kerak bo'lsa (masalan eski akkauntlar Nexus tokeni bilan,
// yangilari Tabrikchilar "panel" tokeni bilan): Vercel'da META_ACCOUNT_<loyiha> ichida "ID@P3" deb yoziladi,
// shunda shu akkauntga so'rov META_TOKEN_P3 bilan ketadi. Qolgan akkauntlar loyihaning o'z tokenini ishlatadi.
const ACC_TOKEN = {};
Object.keys(process.env).filter((k) => /^META_ACCOUNT_/.test(k)).forEach((k) => {
  String(process.env[k] || "").split(/[,;\s]+/).forEach((s) => {
    const m = /^(?:act[_=]?)?(\d+)@(P\d+)$/i.exec(s.trim());
    const t = m ? String(process.env["META_TOKEN_" + m[2].toUpperCase()] || "").trim() : "";
    if (t) ACC_TOKEN["act_" + m[1]] = t;
  });
});
function tokenFor(url, token) {
  const m = /\/(act_\d+)(?:[\/?]|$)/.exec(url);
  return m && ACC_TOKEN[m[1]] ? ACC_TOKEN[m[1]] : token;
}

// ---------------------------------------------------------------------
// Qo'lda kiritilgan sarf (projects.config -> metaManual). Soxta akkaunt "manual_<loyiha>" ga kelgan so'rovlarga
// Meta API javobi ko'rinishida javob qaytariladi: shunda panel, grafik, hisobot va Sheets uni oddiy akkaunt kabi hisoblaydi.
// ---------------------------------------------------------------------
const MANUAL = {};
(cfg.projects || []).forEach((p) => { if (Array.isArray(p.metaManual) && p.metaManual.length) MANUAL["manual_" + String(p.slug).replace(/[^a-z0-9]/gi, "")] = p.metaManual; });
const MANUAL_NAME = "Qo'lda kiritilgan (eski akkauntlar)";
const shiftDay = (s, n) => new Date(Date.parse(s + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
function manualReply(url) {
  const m = /\/(manual_[a-z0-9-]+)(\/[a-z]+)?(?:\?(.*))?$/i.exec(url);
  if (!m || !MANUAL[m[1]]) return null;
  const id = m[1], edge = m[2] || "", q = new URLSearchParams(m[3] || "");
  const adId = id + "_ad", setId = id + "_set", campId = id + "_camp";
  if (!edge) return { id, name: MANUAL_NAME, currency: "USD", account_status: 1 };
  if (edge === "/adsets") return { data: [{ id: setId, destination_type: "ON_AD", optimization_goal: "LEAD_GENERATION" }] };
  if (edge === "/ads") return { data: [{ id: adId, effective_status: "ARCHIVED" }] };
  if (edge !== "/insights") return { data: [] };
  // Filtr reklama ID bo'yicha bo'lsa va bizning reklama bo'lmasa: bo'sh
  const filt = q.get("filtering");
  if (filt && !filt.includes(adId) && !filt.includes(setId)) return { data: [] };
  let since, until;
  if (q.get("time_range")) { const r = JSON.parse(q.get("time_range")); since = r.since; until = r.until; }
  else if (q.get("date_preset") === "yesterday") { since = until = shiftDay(todayTk(), -1); }
  else { since = until = todayTk(); }
  const rows = MANUAL[id].filter((e) => e.d >= since && e.d <= until && (Number(e.spend) > 0 || Number(e.leads) > 0));
  const daily = q.get("time_increment") === "1";
  const buckets = {};
  rows.forEach((e) => {
    const k = daily ? e.d : "all";
    const b = buckets[k] = buckets[k] || { d: e.d, spend: 0, leads: 0 };
    b.spend += Number(e.spend) || 0; b.leads += Number(e.leads) || 0;
  });
  return { data: Object.values(buckets).map((b) => ({
    date_start: daily ? b.d : since, date_stop: daily ? b.d : until,
    spend: String(Math.round(b.spend * 100) / 100),
    actions: b.leads ? [{ action_type: "onsite_conversion.lead_grouped", value: String(b.leads) }] : [],
    ad_id: adId, ad_name: MANUAL_NAME, adset_id: setId, adset_name: MANUAL_NAME, campaign_id: campId, campaign_name: MANUAL_NAME,
    impressions: "0", inline_link_clicks: "0"
  })) };
}

async function get(url, token) {
  const man = manualReply(url);
  if (man) return man;
  token = tokenFor(url, token);
  const res = await fetch(url, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
  const json = await res.json();
  if (!res.ok || json.error) {
    const msg = json.error ? json.error.message : "HTTP " + res.status;
    throw new Error("Meta: " + msg);
  }
  return json;
}

async function paged(firstUrl, token) {
  let url = clipUrl(firstUrl), out = [], guard = 0;
  while (url && guard++ < 20) {
    const j = await get(url, token);
    out = out.concat(j.data || []);
    url = j.paging && j.paging.next ? j.paging.next : null;
  }
  return out;
}

// Lid forma lidlari (Ads Manager'dagi "Лиды (форма)" bilan bir xil).
// Diqqat: "lead" turi barcha lid hodisalarini qo'shadi, jumladan CRM'dan Conversions API orqali qaytarilgan
// "Lead" hodisalarini ham (Nexus). Shuning uchun avval faqat forma lidlari olinadi, aks holda lid 2 marta sanalardi.
function leadsFromActions(actions) {
  if (!actions) return 0;
  const val = (k) => { const a = actions.find((x) => x.action_type === k); return a ? Number(a.value) || 0 : null; };
  const form = val("onsite_conversion.lead_grouped");
  if (form != null) return form;
  const all = val("lead"), pixel = val("offsite_conversion.fb_pixel_lead");
  if (all != null) return Math.max(all - (pixel || 0), 0) || (pixel || 0);
  return pixel || 0;
}

// Qo'ng'iroq targeti natijasi: Ads Manager'dagi "Совершенные звонки" (amalga oshirilgan qo'ng'iroqlar)
const CALL_ACTIONS = ["click_to_call_native_call_placed", "click_to_call_call_confirm", "onsite_conversion.call_placed"];
export function callsFromActions(actions) {
  if (!actions) return 0;
  for (const k of CALL_ACTIONS) { const a = actions.find((x) => x.action_type === k); if (a) return Number(a.value) || 0; }
  const any = actions.find((x) => /call_placed|click_to_call/.test(String(x.action_type)));
  return any ? Number(any.value) || 0 : 0;
}
// Reklama to'plami qo'ng'iroq uchunmi (yo'nalishi telefon qo'ng'irog'i yoki optimallashtirish "sifatli qo'ng'iroq")
const isCallSet = (s) => {
  const d = String((s && s.destination_type) || "").toUpperCase(), g = String((s && s.optimization_goal) || "").toUpperCase();
  return /PHONE_CALL|CALL/.test(d) || g === "QUALITY_CALL" || g === "CALLS";
};
// Reklama to'plamlari turi (100 tadan): { adsetId: { destination_type, optimization_goal } }
async function adsetInfo(account, token, ids) {
  const uniq = Array.from(new Set(ids.filter(Boolean))), info = {};
  for (let i = 0; i < uniq.length; i += 100) {
    const filt = encodeURIComponent(JSON.stringify([{ field: "id", operator: "IN", value: uniq.slice(i, i + 100) }]));
    (await paged(`${API}/${account}/adsets?fields=id,destination_type,optimization_goal&filtering=${filt}&limit=500`, token)).forEach((s) => { info[s.id] = s; });
  }
  return info;
}

// since/until: "YYYY-MM-DD"
export async function fetchAds({ token, account, since, until }) {
  const fields = "ad_id,ad_name,adset_id,campaign_name,adset_name,spend,actions";
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const url = `${API}/${account}/insights?level=ad&fields=${fields}&time_range=${range}&limit=500`;
  const rows = await paged(url, token);
  // Qo'ng'iroq targeti: reklama to'plami turi bo'yicha (o'qilmasa natijadagi qo'ng'iroqlar soniga qaraladi)
  let info = {};
  try { info = await adsetInfo(account, token, rows.map((r) => r.adset_id)); } catch (e) { info = {}; }
  return rows.map((r) => ({
    isCall: isCallSet(info[r.adset_id]) || (callsFromActions(r.actions) > 0 && !leadsFromActions(r.actions)),
    calls: callsFromActions(r.actions),
    id: r.ad_id,
    name: r.ad_name,
    campaign: r.campaign_name,
    adset: r.adset_name,
    spend: Math.round((Number(r.spend) || 0) * 100) / 100, // akkaunt valyutasida ($ bo'lsa tiyinlari bilan)
    metaLeads: leadsFromActions(r.actions)
  }));
}

// Kunlik sarf (akkaunt bo'yicha): { "YYYY-MM-DD": sarf }. Grafik uchun.
export async function fetchDailySpend({ token, account, since, until }) {
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const rows = await paged(`${API}/${account}/insights?level=account&fields=spend&time_increment=1&time_range=${range}&limit=500`, token);
  const out = {};
  rows.forEach((r) => { out[r.date_start] = Math.round((Number(r.spend) || 0) * 100) / 100; });
  return out;
}

// Kampaniyalar bo'yicha kunlik sarf (davlat filtri uchun): [{ d: "YYYY-MM-DD", campaign, spend }]
export async function fetchDailySpendByCampaign({ token, account, since, until }) {
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const rows = await paged(`${API}/${account}/insights?level=campaign&fields=campaign_name,spend&time_increment=1&time_range=${range}&limit=500`, token);
  return rows.map((r) => ({ d: r.date_start, campaign: r.campaign_name, spend: Number(r.spend) || 0 }));
}

// Kunlik qo'ng'iroq targeti sarfi va qo'ng'iroqlar (grafik uchun): { "YYYY-MM-DD": { callSpend, calls } }
// keep(kampaniya nomi): davlat filtri uchun (false bo'lsa o'tkazib yuboriladi)
export async function fetchDailyCalls({ token, account, since, until, keep }) {
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const rows = await paged(`${API}/${account}/insights?level=adset&fields=adset_id,campaign_name,spend,actions&time_increment=1&time_range=${range}&limit=500`, token);
  const info = await adsetInfo(account, token, rows.map((r) => r.adset_id));
  const out = {};
  rows.forEach((r) => {
    const c = callsFromActions(r.actions);
    if (keep && !keep(r.campaign_name)) return;
    if (!(isCallSet(info[r.adset_id]) || (c > 0 && !leadsFromActions(r.actions)))) return;
    const o = out[r.date_start] = out[r.date_start] || { callSpend: 0, calls: 0 };
    o.callSpend += Number(r.spend) || 0; o.calls += c;
  });
  return out;
}

// Kampaniyalar bo'yicha kunlik sarf va Meta forma lidlari ("Faqat Meta" rejimi uchun): [{ d, campaign, spend, leads }]
export async function fetchDailyCampaignStats({ token, account, since, until }) {
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const rows = await paged(`${API}/${account}/insights?level=campaign&fields=campaign_name,spend,actions&time_increment=1&time_range=${range}&limit=500`, token);
  return rows.map((r) => ({ d: r.date_start, campaign: r.campaign_name, spend: Number(r.spend) || 0, leads: leadsFromActions(r.actions) }));
}

// Bugungi sarf kampaniyalar bo'yicha (davlat filtri uchun): [{ campaign, spend }]
export async function fetchTodaySpendByCampaign({ token, account }) {
  const rows = await paged(`${API}/${account}/insights?level=campaign&fields=campaign_name,spend&date_preset=today&limit=500`, token);
  return rows.map((r) => ({ campaign: r.campaign_name, spend: Number(r.spend) || 0 }));
}

// Reklamalar holati (yoniq, pauza, rad etilgan...): { adId: effective_status }.
// Akkaunt reklamalari ro'yxatidan ID bo'yicha filtr bilan olinadi (100 tadan).
export async function fetchAdStatuses({ token, account, ids }) {
  const out = {};
  for (let i = 0; i < ids.length; i += 100) {
    const filt = encodeURIComponent(JSON.stringify([{ field: "id", operator: "IN", value: ids.slice(i, i + 100) }]));
    const rows = await paged(`${API}/${account}/ads?fields=id,effective_status&filtering=${filt}&limit=500`, token);
    rows.forEach((r) => { out[r.id] = r.effective_status; });
  }
  return out;
}

// Reklamalar sarf qilgan kunlar: { adId: { f: birinchi kun, l: oxirgi kun } } (faqat sarf > 0 kunlar)
export async function fetchAdSpendSpan({ token, account, ids, since, until }) {
  const out = {};
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  for (let i = 0; i < ids.length; i += 100) {
    const filt = encodeURIComponent(JSON.stringify([{ field: "ad.id", operator: "IN", value: ids.slice(i, i + 100) }]));
    const rows = await paged(`${API}/${account}/insights?level=ad&fields=ad_id,spend&time_increment=1&time_range=${range}&filtering=${filt}&limit=500`, token);
    rows.forEach((r) => {
      if (!(Number(r.spend) > 0)) return;
      const o = out[r.ad_id] || (out[r.ad_id] = { f: r.date_start, l: r.date_start });
      if (r.date_start < o.f) o.f = r.date_start;
      if (r.date_start > o.l) o.l = r.date_start;
    });
  }
  return out;
}

export async function fetchTodaySpend({ token, account }) {
  const url = `${API}/${account}/insights?level=account&fields=spend&date_preset=today`;
  const j = await get(url, token);
  const row = (j.data || [])[0];
  return row ? Math.round((Number(row.spend) || 0) * 100) / 100 : 0;
}

// Reklama akkaunti valyutasi ("USD", "UZS"...). Xato bo'lsa null: panel ishlashda davom etadi.
export async function fetchCurrency({ token, account }) {
  try {
    const j = await get(`${API}/${account}?fields=currency`, token);
    return j.currency || null;
  } catch (e) { return null; }
}

export async function pingMeta({ token, account }) {
  const j = await get(`${API}/${account}?fields=name,currency,account_status`, token);
  return { name: j.name, currency: j.currency, status: j.account_status };
}

// Token ko'ra oladigan reklama akkauntlari (tekshiruv uchun): [{ id, name, status }]
export async function fetchMyAccounts({ token }) {
  const rows = await paged(`${API}/me/adaccounts?fields=account_id,name,account_status&limit=100`, token);
  return rows.map((r) => ({ id: r.account_id, name: r.name, status: r.account_status }));
}

// ---------------------------------------------------------------------
// Guruh hisoboti uchun: sarfni "lid forma" va "Direct (yozishmalar)" ga ajratish.
// Reklama to'plamining yo'nalishi (destination_type) yoki optimallashtirish maqsadi yozishma bo'lsa: Direct.
// Natija: { lead: { spend, leads }, direct: { spend, msgs } }
// ---------------------------------------------------------------------
const MSG_ACTION = "onsite_conversion.messaging_conversation_started_7d";
const isMessagingSet = (s) => {
  const d = String((s && s.destination_type) || "").toUpperCase(), g = String((s && s.optimization_goal) || "").toUpperCase();
  return /MESSENG|WHATSAPP|INSTAGRAM_DIRECT|MESSAGING/.test(d) || g === "CONVERSATIONS" || g === "REPLIES";
};
// groupOf(kampaniya nomi) berilsa: natija guruhlar (davlat, vakansiya) bo'yicha ham ajratiladi -> out.groups
export async function fetchLeadDirectSplit({ token, account, since, until, groupOf }) {
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const rows = await paged(`${API}/${account}/insights?level=adset&fields=adset_id,campaign_name,spend,actions&time_range=${range}&limit=500`, token);
  const out = { lead: { spend: 0, leads: 0 }, direct: { spend: 0, msgs: 0 }, call: { spend: 0, calls: 0 }, groups: {} };
  if (!rows.length) return out;
  // Reklama to'plamlari turi (100 tadan)
  const ids = rows.map((r) => r.adset_id), info = {};
  for (let i = 0; i < ids.length; i += 100) {
    const filt = encodeURIComponent(JSON.stringify([{ field: "id", operator: "IN", value: ids.slice(i, i + 100) }]));
    (await paged(`${API}/${account}/adsets?fields=id,destination_type,optimization_goal&filtering=${filt}&limit=500`, token)).forEach((s) => { info[s.id] = s; });
  }
  rows.forEach((r) => {
    const spend = Number(r.spend) || 0;
    const msgs = Number(((r.actions || []).find((a) => a.action_type === MSG_ACTION) || {}).value) || 0;
    const G = groupOf ? (out.groups[groupOf(r.campaign_name)] = out.groups[groupOf(r.campaign_name)] || { lead: { spend: 0, leads: 0 }, direct: { spend: 0, msgs: 0 }, call: { spend: 0, calls: 0 } }) : null;
    const cl = callsFromActions(r.actions);
    if (isCallSet(info[r.adset_id]) || (cl > 0 && !leadsFromActions(r.actions))) { out.call.spend += spend; out.call.calls += cl; if (G) { G.call.spend += spend; G.call.calls += cl; } }
    else if (isMessagingSet(info[r.adset_id]) || (msgs > 0 && !leadsFromActions(r.actions))) { out.direct.spend += spend; out.direct.msgs += msgs; if (G) { G.direct.spend += spend; G.direct.msgs += msgs; } }
    else { const n = leadsFromActions(r.actions); out.lead.spend += spend; out.lead.leads += n; if (G) { G.lead.spend += spend; G.lead.leads += n; } }
  });
  out.lead.spend = Math.round(out.lead.spend * 100) / 100;
  out.direct.spend = Math.round(out.direct.spend * 100) / 100;
  out.call.spend = Math.round(out.call.spend * 100) / 100;
  return out;
}

// ---------------------------------------------------------------------
// Google Sheets eksporti uchun: kunma-kun to'liq Meta ko'rsatkichlari (reklama to'plami turi bo'yicha ajratilgan).
// Natija: { "YYYY-MM-DD": { ls, ln, ds, dn, cs, cn, im, cl, v3, tp } }
//  ls/ln: lid forma sarfi va lidlari · ds/dn: Direct sarfi va yozishmalar · cs/cn: qo'ng'iroq targeti sarfi va qo'ng'iroqlar
//  im: ko'rishlar · cl: havola bosishlar · v3: 3 soniya video ko'rishlar · tp: ThruPlay
// ---------------------------------------------------------------------
export async function fetchDailyFull({ token, account, since, until }) {
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  const fields = "adset_id,spend,impressions,inline_link_clicks,actions,video_thruplay_watched_actions";
  const rows = await paged(`${API}/${account}/insights?level=adset&fields=${fields}&time_increment=1&time_range=${range}&limit=500`, token);
  const info = rows.length ? await adsetInfo(account, token, rows.map((r) => r.adset_id)) : {};
  const out = {};
  const act = (list, k) => { const a = (list || []).find((x) => x.action_type === k); return a ? Number(a.value) || 0 : 0; };
  rows.forEach((r) => {
    const o = out[r.date_start] = out[r.date_start] || { ls: 0, ln: 0, ds: 0, dn: 0, cs: 0, cn: 0, im: 0, cl: 0, v3: 0, tp: 0 };
    const spend = Number(r.spend) || 0, leads = leadsFromActions(r.actions), calls = callsFromActions(r.actions), msgs = act(r.actions, MSG_ACTION);
    const s = info[r.adset_id];
    if (isCallSet(s) || (calls > 0 && !leads)) { o.cs += spend; o.cn += calls; }
    else if (isMessagingSet(s) || (msgs > 0 && !leads)) { o.ds += spend; o.dn += msgs; }
    else { o.ls += spend; o.ln += leads; }
    o.im += Number(r.impressions) || 0;
    o.cl += Number(r.inline_link_clicks) || 0;
    o.v3 += act(r.actions, "video_view");
    o.tp += act(r.video_thruplay_watched_actions, "video_view");
  });
  Object.values(out).forEach((o) => { ["ls", "ds", "cs"].forEach((k) => { o[k] = Math.round(o[k] * 100) / 100; }); });
  return out;
}
