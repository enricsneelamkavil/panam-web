import {
  Home,
  ArrowLeftRight,
  Wallet,
  TrendingUp,
  PieChart,
  CreditCard,
  CalendarClock,
  Users,
  Settings,
  UserRound,
  Tags,
  Plug,
  Archive,
  Shield,
  Landmark,
  History,
  Repeat,
  CalendarDays,
  Activity,
  Plus,
  type LucideIcon,
} from "lucide-react";
export type NavItem = { href: string; label: string; icon: LucideIcon };
export const primaryNav: NavItem[] = [
  { href: "/today", label: "Overview", icon: Home },
  { href: "/flow", label: "Transactions", icon: ArrowLeftRight },
  { href: "/accounts", label: "Accounts", icon: Wallet },
  { href: "/investments", label: "Investments", icon: TrendingUp },
  { href: "/analyze", label: "Insights", icon: PieChart },
];
export const manageNav: NavItem[] = [
  { href: "/cards", label: "Credit Cards", icon: CreditCard },
  { href: "/recurring", label: "Commitments", icon: CalendarClock },
  { href: "/lending", label: "People", icon: Users },
];
export const settingsNav: NavItem[] = [
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/profile", label: "Profile", icon: UserRound },
  { href: "/settings/categories", label: "Categories", icon: Tags },
  { href: "/email", label: "Integrations", icon: Plug },
  { href: "/backup", label: "Data & Backup", icon: Archive },
  { href: "/settings/#security", label: "Application security", icon: Shield },
];
export const relatedNav: NavItem[] = [
  { href: "/loans", label: "Loans", icon: Landmark },
  { href: "/emi", label: "EMI", icon: Repeat },
  { href: "/future", label: "Outlook", icon: CalendarDays },
  { href: "/replay", label: "Monthly replay", icon: History },
  { href: "/health", label: "Data health", icon: Activity },
  { href: "/settings/merchants", label: "Merchants", icon: Tags },
  { href: "/settings/upi-apps", label: "UPI apps", icon: Wallet },
];
export const addNavItem: NavItem = { href: "/flow/new", label: "Add transaction", icon: Plus };
export function isActivePath(pathname: string, href: string) {
  const path = pathname.replace(/\/+$/, "");
  const target = href.replace(/\/+$/, "");
  return path === target || path.startsWith(`${target}/`);
}
