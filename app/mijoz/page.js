// Loyiha egasi (mijoz) uchun panel: faqat bitta loyiha (lib/rop.js VIEW_USERS), barcha raqamlar ko'rinadi, faqat ko'rish.
// Kirish: Vercel'dagi VIEW_LOGIN_P4 + VIEW_PASSWORD_P4 (Polaris Consulting). Admin ham kira oladi (?p= bilan).
import Panel from "../Panel";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default function ViewPage(props) {
  return <Panel {...props} mode="view" />;
}
