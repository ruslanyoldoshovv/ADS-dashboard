// Mijoz paneli grafigi: faqat kirgan foydalanuvchining o'z loyihasi (middleware sarlavhasi). Admin ?p= bilan tanlaydi.
import cfg from "../../../../projects.config";
import { GET as chartGET } from "../../../api/chart/route";
import { VIEW_HEADER, VIEW_USERS } from "../../../../lib/rop";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req) {
  const u = new URL(req.url);
  const h = req.headers.get(VIEW_HEADER);
  const asked = cfg.projects.find((x) => x.slug === u.searchParams.get("p"));
  u.searchParams.set("p", h || (asked ? asked.slug : VIEW_USERS[0].project));
  return chartGET(new Request(u.toString(), { headers: req.headers }));
}
