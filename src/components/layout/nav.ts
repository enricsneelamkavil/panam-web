import {
  ArrowLeftRight,
  CalendarClock,
  Home,
  Landmark,
  PieChart,
  Plus,
  RefreshCw,
  Settings,
  TrendingUp,
  UserRound,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
};

/** The five iOS tabs (02 §2). "Add" is an action, not a persistent tab. */
export const primaryNav: readonly NavItem[] = [
  { href: "/today", label: "Today", icon: Home },
  { href: "/flow", label: "Flow", icon: ArrowLeftRight },
  { href: "/analyze", label: "Analyze", icon: PieChart },
  { href: "/investments", label: "Investments", icon: TrendingUp },
];

export const addNavItem: NavItem = { href: "/flow/new", label: "Add", icon: Plus };

/** Screens reachable from Today/Settings in iOS, surfaced in the desktop rail. */
export const secondaryNav: readonly NavItem[] = [
  { href: "/accounts", label: "Accounts", icon: Wallet },
  { href: "/recurring", label: "Recurring", icon: RefreshCw },
  { href: "/loans", label: "Loans", icon: Landmark },
  { href: "/lending", label: "Lending", icon: Users },
  { href: "/replay", label: "Replay", icon: CalendarClock },
  { href: "/future", label: "Outlook", icon: CalendarClock },
  { href: "/profile", label: "Profile", icon: UserRound },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function isActivePath(pathname: string, href: string) {
  const clean = (value: string) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  const current = clean(pathname);
  const target = clean(href);
  return current === target || current.startsWith(`${target}/`);
}
