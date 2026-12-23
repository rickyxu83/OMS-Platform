import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useLocation, useNavigationType } from "react-router-dom";
import {
  LayoutDashboard,
  ListTodo,
  ClipboardPenLine,
  Database,
  FileText,
  FileSignature,
  ClipboardCheck,
  Users,
  UserCog,
  Server,
  Building2,
  BarChart3,
  CalendarClock,
  Settings,
  Shield,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Languages,
  ChevronUp,
  TriangleAlert,
  Sparkles,
  Menu,
  Check,
  X,
} from "lucide-react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { toast } from "sonner";
import { ADMIN_WORKSPACE_LABEL, ADMIN_WORKSPACE_LABEL_HANT, APP_VERSION, goToWorkspace } from "@/config/app";
import { useAuth } from "@/contexts/AuthContext";
import { useTheme } from "@/contexts/ThemeContext";
import {
  PAGE_EFFECT_OPTIONS,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
} from "@/lib/theme";
import { useLanguage, type AppLang } from "@/contexts/LanguageContext";
import { MarkdownContent } from "@/lib/markdown";
import { api } from "@/services/api";
import { consumePendingDeviceCode, readDeviceCodeFromSearch, stripDeviceCodeFromSearch } from "@/lib/device-auth-link";
import { MySettingsDialog, UserAvatar } from "./MySettingsDialog";

interface NavItem {
  label: string;
  icon: any;
  path: string;
  requiredPermissions?: string[];
}

interface NavGroup {
  group: string;
  items: NavItem[];
}

interface NavConfigItem {
  labelKey: string;
  icon: any;
  path: string;
  requiredPermissions?: string[];
}

const STRINGS: Record<AppLang, {
  brand: { title: string; subtitle: string; version: string }
  common: {
    systemName: string
    quickNav: string
    quickNavTitle: string
    quickNavPlaceholder: string
    quickNavEmpty: string
    langShort: string
    switchedToCn: string
    switchedToTw: string
    switchEngineer: string
  }
  groups: Record<string, string>
  pages: Record<string, string>
  roles: Record<string, string>
}> = {
  "zh-CN": {
    brand: {
      title: "OMS · 运维智管",
      subtitle: "运维智管",
      version: "系统版本",
    },
    common: {
      systemName: ADMIN_WORKSPACE_LABEL,
      quickNav: "快速跳转",
      quickNavTitle: "快速跳转",
      quickNavPlaceholder: "搜索模块名称…",
      quickNavEmpty: "未找到匹配的模块",
      langShort: "简体",
      switchedToCn: "已切换至简体中文",
      switchedToTw: "已切换至繁體中文",
      switchEngineer: "工单填写",
    },
    groups: {
      workspace: "工作台",
      orders: "工单与巡检",
      assets: "客户与资产",
      reports: "报表中心",
      system: "系统与权限",
    },
    pages: {
      dashboard: "运营总览",
      "approval-tasks": "待办中心",
      "service-report": "工单填写",
      "service-orders": "工单处理",
      mr: "订购申请（MR）",
      "inspection-schedules": "巡检计划",
      customers: "客户档案",
      erp: "ERP 速查",
      devices: "设备资产",
      "maintenance-parties": "维保方目录",
      attendance: "假勤管理（内测）",
      "attendance-duty": "工程值班",
      timesheets: "月报导出",
      "smart-report": "智能报表",
      users: "成员与角色",
      "audit-logs": "操作审计",
      settings: "系统设置",
    },
    roles: {
      admin: "管理员",
      assistant: "助理",
      assistant_supervisor: "助理主管",
      dispatcher: "调度",
      operations_director: "运营负责人",
      engineering_supervisor: "工程主管",
      administrative_supervisor: "行政主管",
      sales_supervisor: "业务主管",
      sales: "业务",
      engineer: "工程师",
      purchaser: "采购",
      driver: "司机",
      finance: "财务",
      import_export: "进出口",
    },
  },
  "zh-TW": {
    brand: {
      title: "OMS · 運維智管",
      subtitle: "運維智管",
      version: "系統版本",
    },
    common: {
      systemName: ADMIN_WORKSPACE_LABEL_HANT,
      quickNav: "快速跳轉",
      quickNavTitle: "快速跳轉",
      quickNavPlaceholder: "搜尋模組名稱…",
      quickNavEmpty: "未找到匹配的模組",
      langShort: "繁體",
      switchedToCn: "已切換至简体中文",
      switchedToTw: "已切換至繁體中文",
      switchEngineer: "工單填寫",
    },
    groups: {
      workspace: "工作臺",
      orders: "工單與巡檢",
      assets: "客戶與資產",
      reports: "報表中心",
      system: "系統與權限",
    },
    pages: {
      dashboard: "運營總覽",
      "approval-tasks": "待辦中心",
      "service-report": "工單填寫",
      "service-orders": "工單處理",
      mr: "訂購申請（MR）",
      "inspection-schedules": "巡檢計畫",
      customers: "客戶檔案",
      erp: "ERP 速查",
      devices: "設備資產",
      "maintenance-parties": "維保方目錄",
      attendance: "假勤管理（內測）",
      "attendance-duty": "工程值班",
      timesheets: "月報導出",
      "smart-report": "智能報表",
      users: "成員與角色",
      "audit-logs": "操作審計",
      settings: "系統設定",
    },
    roles: {
      admin: "管理員",
      assistant: "助理",
      assistant_supervisor: "助理主管",
      dispatcher: "調度",
      operations_director: "營運負責人",
      engineering_supervisor: "工程主管",
      administrative_supervisor: "行政主管",
      sales_supervisor: "業務主管",
      sales: "業務",
      engineer: "工程師",
      purchaser: "採購",
      driver: "司機",
      finance: "財務",
      import_export: "進出口",
    },
  },
};

const NAV_CONFIG: Array<{ groupKey: string; items: NavConfigItem[] }> = [
  {
    groupKey: "workspace",
    items: [
      { labelKey: "dashboard", icon: LayoutDashboard, path: "dashboard", requiredPermissions: ["dashboard.view", "order.engineer.own"] },
      { labelKey: "approval-tasks", icon: ListTodo, path: "approval-tasks" },
    ],
  },
  {
    groupKey: "orders",
    items: [
      { labelKey: "service-report", icon: ClipboardPenLine, path: "service-report", requiredPermissions: ["order.engineer.own"] },
      { labelKey: "service-orders", icon: FileText, path: "service-orders", requiredPermissions: ["order.view"] },
      { labelKey: "mr", icon: FileSignature, path: "mr", requiredPermissions: ["mr.view"] },
      { labelKey: "inspection-schedules", icon: ClipboardCheck, path: "inspection-schedules", requiredPermissions: ["inspection.view"] },
    ],
  },
  {
    groupKey: "assets",
    items: [
      { labelKey: "customers", icon: Users, path: "customers", requiredPermissions: ["customer.view"] },
      { labelKey: "erp", icon: Database, path: "erp", requiredPermissions: ["customer.view", "order.engineer.own", "dashboard.view"] },
      { labelKey: "devices", icon: Server, path: "devices", requiredPermissions: ["device.view"] },
      { labelKey: "maintenance-parties", icon: Building2, path: "maintenance-parties", requiredPermissions: ["maintenance-party.view"] },
    ],
  },
  {
    groupKey: "reports",
    items: [
      { labelKey: "attendance", icon: CalendarClock, path: "attendance", requiredPermissions: ["attendance.apply", "attendance.approve", "attendance.view", "attendance.report.export", "attendance.admin.approve", "attendance.manage"] },
      // 月报导出并入智能报表（明细模式），导航隐藏；路由保留，稳定一段时间后下掉页面代码
      // { labelKey: "timesheets", icon: BarChart3, path: "timesheets", requiredPermissions: ["timesheet.view"] },
      { labelKey: "smart-report", icon: Sparkles, path: "smart-report", requiredPermissions: ["report.use"] },
    ],
  },
  {
    groupKey: "system",
    items: [
      {
        labelKey: "users",
        icon: UserCog,
        path: "users",
        requiredPermissions: ["user.view"],
      },
      {
        labelKey: "audit-logs",
        icon: Shield,
        path: "audit-logs",
        requiredPermissions: ["audit-log.view"],
      },
      {
        labelKey: "settings",
        icon: Settings,
        path: "settings",
        requiredPermissions: ["settings.view"],
      },
    ],
  },
];

/** 考勤 2026-10-20 内测上线：菜单常驻，不再按开关剔除 */

const MOBILE_NAV_LABELS: Record<"zh-CN" | "zh-TW", Record<string, string>> = {
  "zh-CN": {
    dashboard: "首页",
    "service-orders": "工单",
    "service-report": "填写",
    mr: "MR",
    "inspection-schedules": "巡检",
    customers: "客户",
    erp: "ERP 速查",
    devices: "设备",
    "maintenance-parties": "维保方",
    attendance: "假勤",
    "approval-tasks": "待办",
    "smart-report": "报表",
    users: "人员",
    "audit-logs": "审计",
    settings: "设置",
  },
  "zh-TW": {
    dashboard: "首頁",
    "service-orders": "工單",
    "service-report": "填寫",
    mr: "MR",
    "inspection-schedules": "巡檢",
    customers: "客戶",
    erp: "ERP 速查",
    devices: "設備",
    "maintenance-parties": "維保方",
    attendance: "假勤",
    "approval-tasks": "待辦",
    "smart-report": "報表",
    users: "人員",
    "audit-logs": "審計",
    settings: "設定",
  },
};

/**
 * 移动端底栏按角色定制高频关注模块（最多取前 4 项 + 右侧「菜单」= 5 格，无权限项会自动按 allNavItems 过滤）：
 * - 全角色均保留「假勤」，且相同模块组合统一固定顺序（首页固定首位、假勤固定末位）：
 * - 业务 / 业务主管 / 采购 / 助理 / 助理主管 / 行政主管：首页、MR、待办、假勤
 * - 工程师 / 工程主管：首页、填写（工单填写）、设备、假勤
 * - 调度：首页、工单、巡检、假勤
 * - 管理员 / 运营负责人：首页、工单、MR、假勤
 * - 财务 / 进出口：首页、客户、设备、假勤
 * - 司机：首页、待办、假勤
 */
const MOBILE_NAV_PRIORITY_BY_ROLE: Record<string, string[]> = {
  sales: ["dashboard", "mr", "approval-tasks", "attendance"],
  sales_supervisor: ["dashboard", "mr", "approval-tasks", "attendance"],
  purchaser: ["dashboard", "mr", "approval-tasks", "attendance"],
  assistant: ["dashboard", "mr", "approval-tasks", "attendance"],
  assistant_supervisor: ["dashboard", "mr", "approval-tasks", "attendance"],
  administrative_supervisor: ["dashboard", "mr", "approval-tasks", "attendance"],
  engineer: ["dashboard", "service-report", "devices", "attendance"],
  engineering_supervisor: ["dashboard", "service-report", "devices", "attendance"],
  dispatcher: ["dashboard", "service-orders", "inspection-schedules", "attendance"],
  operations_director: ["dashboard", "service-orders", "mr", "attendance"],
  admin: ["dashboard", "service-orders", "mr", "attendance"],
  finance: ["dashboard", "customers", "devices", "attendance"],
  import_export: ["dashboard", "customers", "devices", "attendance"],
  driver: ["dashboard", "approval-tasks", "attendance"],
};
const MOBILE_NAV_PRIORITY_DEFAULT = ["dashboard", "service-orders", "approval-tasks", "attendance"];

interface AdminLayoutProps {
  children: React.ReactNode;
}

interface Announcement {
  id: number;
  title: string;
  contentMarkdown: string;
  kind: "info" | "warning" | "success";
}

/** 导航待办角标：待办中心=红（聚总提醒），考勤/MR=紫（业务入口常规计数，自动适配深邃暮紫） */
function NavCountBadge({ count, tone = "purple", compact = false }: { count: number; tone?: "red" | "purple"; compact?: boolean }) {
  return (
    <span
      className={`oms-nav-badge ${tone === "red" ? "oms-nav-badge--red" : "oms-nav-badge--purple"} ${
        compact ? "absolute -right-1 -top-1 min-w-4 px-1 py-0 text-[9px] leading-4" : ""
      }`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** 拆分菜单项末尾的「（内测）」标注，渲染为独立圆角小标签 */
function splitBetaNavLabel(label: string): { text: string; betaTag: string | null } {
  const match = label.match(/^(.*?)\s*[（(](内测|內測)[）)]$/);
  if (!match) return { text: label, betaTag: null };
  return { text: match[1].trim(), betaTag: match[2] };
}

function displayUserName(user: Record<string, any> | null | undefined) {
  return String(user?.realName || user?.name || user?.username || "用户");
}

const IS_TEST_SERVER = String(import.meta.env.VITE_APP_ENVIRONMENT || "").toLowerCase() === "test";
const ENV_LABEL = String(import.meta.env.VITE_ENV_LABEL || "").trim();
const TEST_ENV_LABEL = ENV_LABEL || "测试开发服务器";

export function AdminLayout({ children }: AdminLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const { user, logout, hasPermission } = useAuth();
  const { lang, setLang } = useLanguage();
  const { pageEffect, setPageEffect } = useTheme();
  const currentPageEffectOption = PAGE_EFFECT_OPTIONS.find((item) => item.key === pageEffect) || PAGE_EFFECT_OPTIONS[0];
  const contentRef = useRef<HTMLElement | null>(null);
  const previousLocationKeyRef = useRef(location.key);
  const scrollPositionsRef = useRef(new Map<string, number>());
  const currentUser = user || { name: "", role: "" };
  const rawCurrentPage = location.pathname.replace(/^\//, "") || "dashboard";
  const currentPage = rawCurrentPage.startsWith("service-report")
    ? "service-report"
    : rawCurrentPage.startsWith("mr")
      ? "mr"
      : rawCurrentPage;
  const isServiceReportFormPage = /^\/service-report\/(?:new|[^/]+)/.test(location.pathname);
  const isMrDetailOrPrintPage = /^\/mr\/[^/]+/.test(location.pathname);
  const hideMobileChrome = isServiceReportFormPage || isMrDetailOrPrintPage;
  const [isDesktop, setIsDesktop] = useState(() => (
    typeof window === "undefined" ? true : window.matchMedia("(min-width: 1024px)").matches
  ));
  const [sidebarOpen, setSidebarOpen] = useState(() => (
    typeof window === "undefined" ? true : window.matchMedia("(min-width: 1024px)").matches
  ));
  const [desktopCollapsed, setDesktopCollapsed] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const isCollapsedRail = isDesktop && desktopCollapsed;
  const sidebarSyncedUserRef = useRef<number | null>(null);
  useEffect(() => {
    const uid = user?.id ? Number(user.id) : null;
    if (!uid || sidebarSyncedUserRef.current === uid) return;
    sidebarSyncedUserRef.current = uid;
    let cancelled = false;
    void api.get("/users/me")
      .then((res: any) => {
        if (cancelled) return;
        const remote = res?.user?.sidebarCollapsed;
        if (typeof remote === "boolean") {
          setDesktopCollapsed(remote);
          try {
            window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, remote ? "1" : "0");
          } catch {
            // 隐私模式下忽略
          }
        } else {
          let localRaw: string | null = null;
          try {
            localRaw = window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
          } catch {
            // 隐私模式下忽略
          }
          if (localRaw === "1" || localRaw === "0") {
            void api.put("/users/me", { sidebarCollapsed: localRaw === "1" }).catch(() => {});
          }
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.id]);
  const toggleSidebarCollapse = () => {
    if (isDesktop) {
      setDesktopCollapsed((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, next ? "1" : "0");
        } catch {
          // 隐私模式下忽略
        }
        void api.put("/users/me", { sidebarCollapsed: next }).catch(() => {});
        return next;
      });
    } else {
      setSidebarOpen(false);
    }
  };
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [announcementSubmitting, setAnnouncementSubmitting] = useState(false);
  const [mobileNavVisible, setMobileNavVisible] = useState(true);
  const [mobileFooterPanel, setMobileFooterPanel] = useState<"style" | "user" | null>(null);
  const [mySettingsOpen, setMySettingsOpen] = useState(false);
  const drawerTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const [pendingDeviceCode, setPendingDeviceCode] = useState("");
  const [pendingTaskCount, setPendingTaskCount] = useState(0);
  const [mrPendingCount, setMrPendingCount] = useState(0);
  const strings = STRINGS[lang];
  const logoSrc = `${import.meta.env.BASE_URL}dunyang-mark.png`;
  const appVersion = APP_VERSION;
  const layoutStyle = {
    "--admin-sidebar-width": isDesktop ? (desktopCollapsed ? "72px" : "236px") : (sidebarOpen ? "236px" : "0px"),
  } as CSSProperties;
  const lastMobileScrollTopRef = useRef(0);

  // 移动端抽屉打开时支持 Esc 关闭；收起抽屉时同步折叠底部内联面板
  useEffect(() => {
    if (!sidebarOpen) {
      setMobileFooterPanel(null);
      return;
    }
    if (isDesktop) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen, isDesktop]);
  const canSwitchEngineer = user?.role !== "engineer"
    && Array.isArray(user?.availableWorkspaces)
    && user.availableWorkspaces.some((workspace: { key?: string }) => workspace.key === "engineer");

  // 考勤待审批数量：给左侧「考勤管理」入口显示徽标。口径与考勤页 approvalTodos 一致（后端接口保证）。
  const canApproveAttendance = hasPermission(
    "attendance.approve", "attendance.view", "attendance.manage",
    "attendance.admin.approve", "attendance.hr.approve", "attendance.vp.approve",
  );
  const [attendancePendingCount, setAttendancePendingCount] = useState(0);
  useEffect(() => {
    if (!canApproveAttendance) return;
    let cancelled = false;
    async function loadPendingCount() {
      try {
        const data = await api.get("/attendance/requests/pending-count");
        if (!cancelled) setAttendancePendingCount(Number(data?.count || 0));
      } catch {
        // 徽标是辅助提示，拉取失败静默处理，不打断页面
      }
    }
    loadPendingCount();
    return () => {
      cancelled = true;
    };
    // location.key 变化时重新拉取，保证审批后切换页面能刷新徽标
  }, [canApproveAttendance, location.key]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    const previousKey = previousLocationKeyRef.current;
    if (previousKey && previousKey !== location.key) {
      scrollPositionsRef.current.set(previousKey, content.scrollTop);
    }

    const nextTop = navigationType === "POP"
      ? scrollPositionsRef.current.get(location.key) ?? 0
      : 0;

    const restoreScroll = () => {
      contentRef.current?.scrollTo({ top: nextTop, left: 0, behavior: "auto" });
    };
    const frame = window.requestAnimationFrame(restoreScroll);
    const timers = [50, 150, 300].map((delay) => window.setTimeout(restoreScroll, delay));
    previousLocationKeyRef.current = location.key;
    return () => {
      window.cancelAnimationFrame(frame);
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [location.key, navigationType]);

  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof window === "undefined") return;

    const media = window.matchMedia("(max-width: 1023px)");
    const handleScroll = () => {
      if (!media.matches) {
        setMobileNavVisible(true);
        return;
      }
      const currentTop = content.scrollTop;
      const previousTop = lastMobileScrollTopRef.current;
      const delta = currentTop - previousTop;
      lastMobileScrollTopRef.current = currentTop;

      if (currentTop < 24 || delta < -8) {
        setMobileNavVisible(true);
        return;
      }
      if (delta > 10 && currentTop > 80) {
        setMobileNavVisible(false);
      }
    };

    setMobileNavVisible(true);
    lastMobileScrollTopRef.current = content.scrollTop;
    content.addEventListener("scroll", handleScroll, { passive: true });
    return () => content.removeEventListener("scroll", handleScroll);
  }, [location.pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(min-width: 1024px)");
    const syncSidebar = () => {
      setIsDesktop(media.matches);
      setSidebarOpen(media.matches);
    };
    syncSidebar();
    media.addEventListener("change", syncSidebar);
    return () => media.removeEventListener("change", syncSidebar);
  }, []);

  // 监听 URL ?deviceCode=XXXX 或登录前暂存的短码：自动打开「我的设置 → API 令牌」并预填查询
  useEffect(() => {
    const urlCode = readDeviceCodeFromSearch(location.search);
    const storedCode = consumePendingDeviceCode();
    const code = urlCode || storedCode;
    if (!code) return;
    setPendingDeviceCode(code);
    setMySettingsOpen(true);
    if (urlCode) {
      const nextSearch = stripDeviceCodeFromSearch(location.search);
      navigate({ pathname: location.pathname, search: nextSearch }, { replace: true });
    }
  }, [location.pathname, location.search, navigate]);

  useEffect(() => {
    let cancelled = false;
    api.get("/announcements/unread")
      .then((data) => {
        if (cancelled) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        setAnnouncements(items);
        setAnnouncementOpen(items.length > 0);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    let active = true;
    const load = () => api.get("/approval-tasks?view=pending")
      .then((data) => {
        if (!active) return;
        setPendingTaskCount(Number(data?.pendingCount || 0));
        // MR 系待办（签核/采购/合同）计数：给左侧「订购申请 MR」入口挂角标
        const taskItems = Array.isArray(data?.items) ? data.items : [];
        setMrPendingCount(taskItems.filter((task: { businessType?: string }) => String(task?.businessType || "").startsWith("mr")).length);
      })
      .catch(() => {});
    void load();
    const timer = window.setInterval(load, 60000);
    const onApprovalChanged = () => void load();
    window.addEventListener("mr:approval-changed", onApprovalChanged);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("mr:approval-changed", onApprovalChanged); };
  }, [user?.id, location.pathname]);

  const handleLangToggle = () => {
    const nextLang = lang === "zh-CN" ? "zh-TW" : "zh-CN";
    setLang(nextLang);
    toast.success(nextLang === "zh-TW" ? STRINGS[nextLang].common.switchedToTw : STRINGS[nextLang].common.switchedToCn);
  };

  const hasAccess = (requiredPermissions?: string[]) => {
    if (!requiredPermissions) return true;
    return hasPermission(...requiredPermissions);
  };

  const navGroups: NavGroup[] = useMemo(() => (
    NAV_CONFIG.map((group) => ({
      group: strings.groups[group.groupKey],
      items: group.items
        .map((item) => ({
          label: strings.pages[item.labelKey],
          icon: item.icon,
          path: item.path,
          requiredPermissions: item.requiredPermissions,
        })),
    }))
  ), [strings]);

  const allNavItems = navGroups.flatMap(g => g.items).filter(item => hasAccess(item.requiredPermissions));

  const mobileNavPriority = MOBILE_NAV_PRIORITY_BY_ROLE[user?.role || ""] || MOBILE_NAV_PRIORITY_DEFAULT;
  const mobileNavItems = (mobileNavPriority
    .map((path) => allNavItems.find((item) => item.path === path))
    .filter(Boolean) as NavItem[]).slice(0, 4);

  const navigateTo = (path: string) => {
    if (typeof window !== "undefined") {
      const event = new CustomEvent("oms:before-navigate", { cancelable: true, detail: { path } });
      if (!window.dispatchEvent(event)) return false;
    }
    navigate(`/${path}`);
    setMobileNavVisible(true);
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches) {
      setSidebarOpen(false);
    }
    return true;
  };

  const logoutToLogin = () => {
    setAnnouncementOpen(false);
    setMySettingsOpen(false);
    logout();
    window.setTimeout(() => {
      window.location.replace(`${import.meta.env.BASE_URL}login`);
    }, 0);
  };

  const currentAnnouncement = announcements[0] || null;

  const acknowledgeAnnouncement = async () => {
    if (!currentAnnouncement || announcementSubmitting) return;
    setAnnouncementSubmitting(true);
    try {
      await api.post(`/announcements/${currentAnnouncement.id}/read`);
      setAnnouncements((items) => {
        const nextItems = items.filter((item) => item.id !== currentAnnouncement.id);
        setAnnouncementOpen(nextItems.length > 0);
        return nextItems;
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "确认公告失败");
    } finally {
      setAnnouncementSubmitting(false);
    }
  };

  const announcementIcon = currentAnnouncement?.kind === "warning"
    ? "⚠️"
    : currentAnnouncement?.kind === "success"
      ? "✅"
      : "📣";
  const currentRoleLabel = strings.roles[currentUser.role] || currentUser.role || "";
  const currentDisplayName = displayUserName(currentUser);

  const isFullHeightDesktopPage = currentPage === "smart-report";
  const hasMobileBottomNav = !hideMobileChrome && mobileNavItems.length > 0;

  return (
    <div className="oms-workbench-shell relative flex h-screen supports-[height:100dvh]:h-[100dvh]" style={layoutStyle}>
      {/* Sidebar */}
      <aside
        data-collapsed={isCollapsedRail ? "true" : "false"}
        data-mobile-open={!isDesktop && sidebarOpen ? "true" : "false"}
        onTouchStart={(event) => {
          if (isDesktop || !sidebarOpen) return;
          const touch = event.touches[0];
          if (touch) drawerTouchStartRef.current = { x: touch.clientX, y: touch.clientY };
        }}
        onTouchEnd={(event) => {
          if (isDesktop || !sidebarOpen || !drawerTouchStartRef.current) return;
          const touch = event.changedTouches[0];
          const start = drawerTouchStartRef.current;
          drawerTouchStartRef.current = null;
          if (!touch) return;
          const dx = touch.clientX - start.x;
          const dy = Math.abs(touch.clientY - start.y);
          if (dx < -56 && dy < 72) setSidebarOpen(false);
        }}
        className={`${
          sidebarOpen ? "translate-x-0" : "-translate-x-full max-lg:pointer-events-none lg:translate-x-0"
        } ${
          desktopCollapsed ? "lg:w-[72px]" : "lg:w-[236px]"
        } oms-sidebar fixed inset-y-0 left-0 z-40 w-[60vw] max-w-[210px] flex-shrink-0 overflow-hidden max-lg:h-screen max-lg:supports-[height:100dvh]:h-[100dvh] max-lg:rounded-r-[18px] max-lg:pt-[env(safe-area-inset-top,0px)] lg:relative lg:z-[2] lg:max-w-none lg:shadow-none`}
      >
        <style>{`
          @keyframes admin-test-banner-sweep {
            0% { transform: translateX(-180%) skewX(-18deg); }
            55%, 100% { transform: translateX(340%) skewX(-18deg); }
          }
          .admin-test-banner {
            background-color: #fbbf24;
            background-image: repeating-linear-gradient(
              -45deg,
              rgba(0, 0, 0, 0.13) 0,
              rgba(0, 0, 0, 0.13) 3px,
              transparent 3px,
              transparent 16px
            );
          }
          .admin-test-banner::after {
            content: "";
            position: absolute;
            top: 0;
            bottom: 0;
            left: 0;
            width: 38%;
            background: linear-gradient(105deg, transparent, rgba(255,255,255,.5), transparent);
            animation: admin-test-banner-sweep 3s ease-in-out infinite;
            pointer-events: none;
          }
          @media (prefers-reduced-motion: reduce) {
            .admin-test-banner::after {
              animation: none;
            }
          }
          /* 矮视口（横屏 height<600px）：底部一行 flex 三等分、gap 8px、每按钮 h-10 同高、min-w-0 截断；版本号隐藏；内联面板占第二行 */
          @media (max-height: 600px) {
            .oms-mobile-footer {
              display: flex !important;
              flex-wrap: wrap !important;
              align-items: center !important;
              gap: 8px !important;
              padding-top: 4px !important;
            }
            .oms-mobile-footer > *,
            .oms-mobile-footer-row > * {
              margin: 0 !important;
            }
            .oms-mobile-footer-row {
              display: contents !important;
            }
            .oms-mobile-footer-row > button,
            .oms-mobile-footer .oms-mobile-drawer-card {
              order: 2 !important;
              flex: 1 1 0 !important;
              min-width: 0 !important;
              width: 0 !important;
              height: 40px !important;
              min-height: 40px !important;
              padding: 0 8px !important;
              font-size: 12px !important;
              overflow: hidden !important;
            }
            .oms-mobile-footer-label {
              display: none !important;
            }
            .oms-mobile-lang-btn {
              justify-content: center !important;
            }
            .oms-mobile-footer-sub {
              display: none !important;
            }
            .oms-mobile-footer-version {
              display: none !important;
            }
            .oms-mobile-footer .oms-mobile-drawer-panel {
              order: 1 !important;
              flex: 1 0 100% !important;
              max-height: 40vh;
              overflow-y: auto;
            }
          }
        `}</style>
        <div className="h-full flex flex-col">
          {/* Logo / 测试服横幅 + 一键窄栏折叠 */}
          {IS_TEST_SERVER ? (
            <div
              className={`admin-test-banner relative flex h-16 max-lg:h-[52px] shrink-0 items-center overflow-hidden border-b-2 border-amber-700 bg-amber-300 text-amber-950 ${
                isCollapsedRail ? "justify-center px-2" : "justify-between gap-2 px-3 max-lg:gap-1 max-lg:pl-2.5 max-lg:pr-1"
              }`}
            >
              {isCollapsedRail ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-testid="sidebar-collapse-toggle"
                  onClick={toggleSidebarCollapse}
                  className="h-9 w-9 text-amber-950 hover:bg-amber-200/70"
                  aria-label={`展开侧边栏（${TEST_ENV_LABEL}）`}
                  title={`展开侧边栏 · ${TEST_ENV_LABEL}`}
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </Button>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2.5 max-lg:gap-1.5">
                    <TriangleAlert className="h-5 w-5 shrink-0 max-lg:h-4 max-lg:w-4" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold leading-tight max-lg:text-[12.5px]">{TEST_ENV_LABEL}</p>
                      <p className="truncate text-[11px] font-medium leading-snug text-amber-900/90 max-lg:text-[10px]">
                        仅供测试，请勿录入正式业务数据
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid="sidebar-collapse-toggle"
                    onClick={toggleSidebarCollapse}
                    className="hidden h-8 w-8 shrink-0 text-amber-900 hover:bg-amber-200/70 hover:text-amber-950 lg:inline-flex"
                    aria-label="收起为窄图标栏"
                    title="收起为窄图标栏"
                  >
                    <PanelLeftClose className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid="mobile-sidebar-close"
                    onClick={() => setSidebarOpen(false)}
                    className="inline-flex h-11 w-11 shrink-0 rounded-full text-amber-950 hover:bg-amber-200/70 lg:hidden"
                    aria-label="关闭导航菜单"
                  >
                    <X className="h-5 w-5" />
                  </Button>
                </>
              )}
            </div>
          ) : (
            <div
              className={`flex h-16 max-lg:h-[52px] shrink-0 items-center border-b border-sidebar-border/60 ${
                isCollapsedRail ? "justify-center px-2" : "justify-between gap-2 px-3.5 max-lg:gap-1 max-lg:pl-2.5 max-lg:pr-1"
              }`}
            >
              {isCollapsedRail ? (
                <button
                  type="button"
                  data-testid="sidebar-collapse-toggle"
                  onClick={toggleSidebarCollapse}
                  className="oms-brand-emblem transition-transform hover:scale-105"
                  aria-label="展开侧边栏"
                  title={`展开侧边栏 · ${strings.brand.title}`}
                >
                  <img src={logoSrc} alt="" aria-hidden="true" />
                </button>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2.5 max-lg:gap-2">
                    <div className="oms-brand-emblem max-lg:!h-8 max-lg:!w-8 max-lg:!rounded-lg">
                      <img src={logoSrc} alt="" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <span className="block truncate text-sm font-bold leading-tight text-sidebar-foreground max-lg:text-[13px]">
                        {strings.brand.title}
                      </span>
                      <span title={strings.common.systemName} className="block truncate text-[11px] font-medium text-muted-foreground max-lg:text-[10px]">
                        {strings.common.systemName}
                      </span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid="sidebar-collapse-toggle"
                    onClick={toggleSidebarCollapse}
                    className="hidden h-8 w-8 shrink-0 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground lg:inline-flex"
                    aria-label="收起为窄图标栏"
                    title="收起为窄图标栏"
                  >
                    <PanelLeftClose className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-testid="mobile-sidebar-close"
                    onClick={() => setSidebarOpen(false)}
                    className="inline-flex h-11 w-11 shrink-0 rounded-full text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground lg:hidden"
                    aria-label="关闭导航菜单"
                  >
                    <X className="h-5 w-5" />
                  </Button>
                </>
              )}
            </div>
          )}

          {/* Navigation */}
          <nav className={`flex-1 overflow-y-auto overscroll-contain py-3.5 ${isCollapsedRail ? "px-2" : "px-2.5 max-lg:px-2 max-lg:py-2"}`} style={{ scrollbarGutter: 'stable' }}>
            {navGroups.map((group) => {
              const visibleItems = group.items.filter(item => hasAccess(item.requiredPermissions));
              if (visibleItems.length === 0) return null;

              return (
                <div key={group.group} className={isCollapsedRail ? "mb-3.5" : "mb-5 max-lg:mb-2.5"}>
                  {isCollapsedRail ? (
                    <div className="mx-auto mb-2 h-px w-6 bg-sidebar-border/80" aria-hidden="true" />
                  ) : (
                    <div className="oms-nav-group mb-1.5 px-3 text-[11px] font-semibold tracking-wide max-lg:mb-0.5 max-lg:px-2 max-lg:text-[10.5px]">
                      {group.group}
                    </div>
                  )}
                  <div className="space-y-1 max-lg:space-y-0.5">
                    {visibleItems.map((item) => {
                      const Icon = item.icon;
                      const isActive = currentPage === item.path;
                      const { text, betaTag } = splitBetaNavLabel(item.label);
                      const badgeCount = item.path === "attendance"
                        ? attendancePendingCount
                        : item.path === "mr"
                          ? mrPendingCount
                          : item.path === "approval-tasks"
                            ? pendingTaskCount
                            : 0;
                      const badgeTone = item.path === "approval-tasks" ? "red" : "purple";
                      return (
                        <button
                          key={item.path}
                          type="button"
                          data-nav-key={item.path}
                          data-active={isActive ? "true" : undefined}
                          title={item.label}
                          aria-label={item.label}
                          onClick={() => navigateTo(item.path)}
                          className={`oms-nav-item group flex w-full items-center rounded-xl text-left max-lg:min-h-[44px] max-lg:rounded-xl max-lg:active:scale-[0.985] ${
                            isCollapsedRail
                              ? "justify-center px-0 py-2.5"
                              : "justify-between gap-2 px-3 py-2 max-lg:gap-1 max-lg:px-2.5 max-lg:py-2"
                          }`}
                        >
                          <div className={`flex min-w-0 items-center ${isCollapsedRail ? "relative justify-center" : "gap-2.5 max-lg:gap-2"}`}>
                            <Icon className={`oms-nav-icon h-[17px] w-[17px] shrink-0 max-lg:h-4 max-lg:w-4 ${isActive ? "opacity-100" : "opacity-75"}`} />
                            {!isCollapsedRail ? (
                              <span className="truncate text-[13.5px] leading-snug max-lg:text-[13.5px]">{text}</span>
                            ) : null}
                            {isCollapsedRail && badgeCount > 0 ? (
                              <NavCountBadge count={badgeCount} tone={badgeTone} compact />
                            ) : null}
                          </div>
                          {!isCollapsedRail ? (
                            <div className="flex shrink-0 items-center gap-1.5">
                              {betaTag ? <span className="oms-beta-badge">{betaTag}</span> : null}
                              {badgeCount > 0 ? <NavCountBadge count={badgeCount} tone={badgeTone} /> : null}
                            </div>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </nav>

          {/* 桌面端底部（lg 以上保持原样不动） */}
          <div className={`hidden border-t border-sidebar-border/70 lg:block ${isCollapsedRail ? "p-2" : "p-2.5"}`}>
            {isCollapsedRail ? (
              <div className="mb-2 flex justify-center">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      data-testid="sidebar-page-effect-trigger"
                      className="h-9 w-9 rounded-xl text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                      aria-label={`切换页面风格，当前${currentPageEffectOption.label}`}
                      title={`页面风格：${currentPageEffectOption.label}`}
                    >
                      <Sparkles className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="right" align="end" sideOffset={8} className="w-60">
                    <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">页面风格</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {PAGE_EFFECT_OPTIONS.map(({ key, label, hint }, idx) => (
                      <div key={key}>
                        {idx === 1 ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuItem
                          data-testid={`page-effect-option-${key}`}
                          onSelect={() => setPageEffect(key)}
                          className="items-start justify-between gap-2 py-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium leading-tight">{label}</div>
                            <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</div>
                          </div>
                          {pageEffect === key ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" /> : null}
                        </DropdownMenuItem>
                      </div>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ) : null}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  title={`${currentDisplayName}${currentRoleLabel ? ` · ${currentRoleLabel}` : ""}`}
                  className={`flex w-full items-center rounded-xl text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${
                    isCollapsedRail ? "justify-center p-1.5" : "gap-2.5 px-2 py-1.5"
                  }`}
                  aria-label="打开我的账号菜单"
                >
                  <span className="relative shrink-0">
                    <UserAvatar user={currentUser} className="h-8 w-8 shrink-0" textClassName="text-xs" />
                    <span className="oms-online-dot" aria-hidden="true" />
                  </span>
                  {!isCollapsedRail ? (
                    <>
                      <div className="min-w-0 flex-1">
                        <div title={currentDisplayName} className="truncate text-[13px] font-medium leading-tight text-sidebar-foreground">
                          {currentDisplayName}
                        </div>
                        <div title={currentRoleLabel} className="truncate text-[11px] leading-snug text-muted-foreground">
                          {currentRoleLabel}
                        </div>
                      </div>
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    </>
                  ) : null}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-56">
                <DropdownMenuLabel>
                  <div className="min-w-0">
                    <div title={currentDisplayName} className="truncate">{currentDisplayName}</div>
                    <div title={currentRoleLabel} className="truncate text-xs font-normal text-muted-foreground">{currentRoleLabel}</div>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setMySettingsOpen(true)}>
                  <Settings className="h-4 w-4" />
                  我的设置
                </DropdownMenuItem>
                {canSwitchEngineer ? (
                  <DropdownMenuItem onSelect={() => goToWorkspace("engineer")}>
                    <ClipboardPenLine className="h-4 w-4" />
                    工单填写
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={logoutToLogin} variant="destructive">
                  <LogOut className="h-4 w-4" />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {!isCollapsedRail ? (
              <div className="mt-1.5 flex items-center justify-between gap-1">
                <div className="flex min-w-0 items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleLangToggle}
                    className="h-7 gap-1 px-1.5 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                    aria-label={`切换语言，当前${strings.common.langShort}`}
                  >
                    <Languages className="h-3.5 w-3.5 shrink-0" />
                    <span className="text-[11px] font-medium">{strings.common.langShort}</span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid="sidebar-page-effect-trigger"
                        className="h-7 gap-1 px-1.5 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                        aria-label={`切换页面风格，当前${currentPageEffectOption.label}`}
                        title={`页面风格：${currentPageEffectOption.label}`}
                      >
                        <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        <span className="text-[11px] font-medium">{currentPageEffectOption.shortLabel}</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-60">
                      <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">页面风格</DropdownMenuLabel>
                      <DropdownMenuSeparator />
                      {PAGE_EFFECT_OPTIONS.map(({ key, label, hint }, idx) => (
                        <div key={key}>
                          {idx === 1 ? <DropdownMenuSeparator /> : null}
                          <DropdownMenuItem
                            data-testid={`page-effect-option-${key}`}
                            onSelect={() => setPageEffect(key)}
                            className="items-start justify-between gap-2 py-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-medium leading-tight">{label}</div>
                              <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{hint}</div>
                            </div>
                            {pageEffect === key ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" /> : null}
                          </DropdownMenuItem>
                        </div>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground" title={strings.brand.version}>{appVersion}</span>
              </div>
            ) : null}
          </div>

          {/* 移动端底部（<1024px 专用：三个按钮统一 44px 高 / rounded-xl / px-2.5 py-1.5，全部向上弹菜单；横屏合并一行） */}
          <div className="oms-mobile-footer shrink-0 space-y-1.5 border-t border-sidebar-border/80 px-2 pt-2 pb-[max(0.7rem,env(safe-area-inset-bottom,0px))] lg:hidden">
            {/* 语言 + 页面风格：语言点击直接切换简繁（无菜单）；风格面板紧贴风格按钮上方展开 */}
            <div className="oms-mobile-footer-row space-y-1.5">
              <button
                type="button"
                data-testid="mobile-sidebar-lang-trigger"
                onClick={handleLangToggle}
                className="oms-mobile-lang-btn oms-mobile-drawer-tile flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[12.5px] font-medium transition-colors active:scale-[0.98]"
                aria-label={`切换语言，当前${strings.common.langShort}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Languages className="h-4 w-4 shrink-0 opacity-80" />
                  <span className="oms-mobile-footer-label truncate">语言</span>
                </span>
                <span className="oms-mobile-footer-label shrink-0 text-[12px] opacity-80">{strings.common.langShort}</span>
              </button>
              {mobileFooterPanel === "style" ? (
                <div data-testid="mobile-page-effect-grid" className="oms-mobile-drawer-panel grid grid-cols-2 gap-1 rounded-xl p-1.5">
                  {PAGE_EFFECT_OPTIONS.map(({ key, shortLabel }) => {
                    const selected = pageEffect === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        data-testid={`mobile-page-effect-option-${key}`}
                        data-selected={selected ? "true" : "false"}
                        onClick={() => setPageEffect(key)}
                        className="oms-mobile-swatch-btn flex min-h-[44px] min-w-0 items-center justify-between gap-1 rounded-lg px-1.5 text-left text-[11.5px] font-medium transition-colors active:scale-[0.98]"
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          <span className={`oms-swatch-dot oms-swatch-dot--${key}`} aria-hidden="true" />
                          <span className="truncate">{key === "baseline" ? "纯白" : shortLabel}</span>
                        </span>
                        {selected ? <Check className="h-3 w-3 shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              <button
                type="button"
                data-testid="mobile-sidebar-page-effect-trigger"
                data-expanded={mobileFooterPanel === "style" ? "true" : "false"}
                aria-expanded={mobileFooterPanel === "style"}
                onClick={() => setMobileFooterPanel((p) => (p === "style" ? null : "style"))}
                className="oms-mobile-drawer-tile flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-[12.5px] font-medium transition-colors active:scale-[0.98]"
                aria-label={`切换页面风格，当前${currentPageEffectOption.label}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className={`oms-swatch-dot oms-swatch-dot--${pageEffect}`} aria-hidden="true" />
                  <span className="oms-mobile-footer-label truncate">风格 · {currentPageEffectOption.shortLabel}</span>
                </span>
                <ChevronUp className={`h-3.5 w-3.5 shrink-0 opacity-70 transition-transform duration-200 ${mobileFooterPanel === "style" ? "rotate-180" : ""}`} />
              </button>
            </div>

            {/* 用户面板紧贴用户按钮上方展开 */}
            {mobileFooterPanel === "user" ? (
              <div data-testid="mobile-user-panel" className="oms-mobile-drawer-panel space-y-1 rounded-xl p-1.5">
                <button
                  type="button"
                  data-testid="mobile-user-option-settings"
                  onClick={() => {
                    setMobileFooterPanel(null);
                    setSidebarOpen(false);
                    setMySettingsOpen(true);
                  }}
                  className="oms-mobile-swatch-btn flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[12px] font-medium transition-colors active:scale-[0.98]"
                >
                  <Settings className="h-4 w-4 shrink-0 opacity-80" />
                  <span className="truncate">我的设置</span>
                </button>
                {canSwitchEngineer ? (
                  <button
                    type="button"
                    data-testid="mobile-user-option-engineer"
                    onClick={() => {
                      setMobileFooterPanel(null);
                      goToWorkspace("engineer");
                    }}
                    className="oms-mobile-swatch-btn flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[12px] font-medium transition-colors active:scale-[0.98]"
                  >
                    <ClipboardPenLine className="h-4 w-4 shrink-0 opacity-80" />
                    <span className="truncate">工单填写</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="mobile-user-option-logout"
                  onClick={() => {
                    setMobileFooterPanel(null);
                    logoutToLogin();
                  }}
                  className="oms-mobile-swatch-btn flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[12px] font-medium text-red-600 transition-colors active:scale-[0.98]"
                >
                  <LogOut className="h-4 w-4 shrink-0 opacity-80" />
                  <span className="truncate">退出登录</span>
                </button>
              </div>
            ) : null}

            {/* 移动端用户按钮：与风格按钮同结构同高同圆角同内边距，面板向上展开 */}
            <button
              type="button"
              data-testid="mobile-sidebar-user-trigger"
              data-expanded={mobileFooterPanel === "user" ? "true" : "false"}
              aria-expanded={mobileFooterPanel === "user"}
              title={`${currentDisplayName}${currentRoleLabel ? ` · ${currentRoleLabel}` : ""}`}
              onClick={() => setMobileFooterPanel((p) => (p === "user" ? null : "user"))}
              className="oms-mobile-drawer-card oms-mobile-drawer-tile flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left transition-colors active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              aria-label="打开我的账号面板"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="relative shrink-0">
                  <UserAvatar user={currentUser} className="oms-mobile-footer-avatar h-[24px] w-[24px] shrink-0" textClassName="text-[11px]" />
                  <span className="oms-online-dot" aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span title={currentDisplayName} className="block truncate text-[12.5px] font-medium leading-tight text-sidebar-foreground">
                    {currentDisplayName}
                  </span>
                  <span title={currentRoleLabel} className="oms-mobile-footer-sub mt-0.5 block truncate text-[10.5px] leading-snug text-muted-foreground">
                    {currentRoleLabel || strings.common.systemName}
                  </span>
                </span>
              </span>
              <ChevronUp className={`h-3.5 w-3.5 shrink-0 opacity-70 transition-transform duration-200 ${mobileFooterPanel === "user" ? "rotate-180" : ""}`} />
            </button>

            <div className="oms-mobile-footer-version flex items-center justify-between px-0.5 text-[10px] text-muted-foreground">
              <span className="truncate">OMS</span>
              <span className="shrink-0 font-mono tabular-nums" title={strings.brand.version}>v{appVersion}</span>
            </div>
          </div>
        </div>
      </aside>
      {/* 移动端抽屉遮罩：常驻以实现平滑淡入/淡出与背景微模糊层次 */}
      <button
        type="button"
        aria-hidden={!sidebarOpen}
        tabIndex={sidebarOpen ? 0 : -1}
        className={`oms-mobile-drawer-backdrop fixed inset-0 z-30 lg:hidden ${
          sidebarOpen ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
        aria-label="关闭导航菜单"
        onClick={() => setSidebarOpen(false)}
      />

      {/* 左侧边缘展开柄：仅移动端无底栏时显示（桌面端已保留 72px 窄图标栏与顶部展开按钮） */}
      {!sidebarOpen && (hideMobileChrome || mobileNavItems.length === 0) ? (
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => setSidebarOpen(true)}
          className="fixed left-0 top-1/2 z-40 inline-flex h-12 w-8 -translate-y-1/2 rounded-l-none rounded-r-xl border-l-0 bg-card text-muted-foreground shadow-md hover:text-foreground lg:hidden"
          aria-label="展开侧边栏"
          title="展开侧边栏"
        >
          <PanelLeftOpen className="h-4 w-4" />
        </Button>
      ) : null}

      {/* Main Content */}
      <div className="relative z-[1] flex-1 flex flex-col min-w-0 overflow-hidden bg-transparent">
        {/* 手机端顶部安全区占位：独立于滚动容器之外，确保页面顶部内容与 sticky 工具条都不被刘海/灵动岛/系统顶栏遮挡；桌面隐藏，env=0 时高度为 0 */}
        <div aria-hidden="true" className="oms-mobile-safe-top shrink-0 lg:hidden" />

        {ENV_LABEL ? (
          <div
            role="status"
            data-testid="env-topbar-banner"
            className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-400/80 bg-amber-100/95 px-3 py-1 text-xs font-medium text-amber-950"
          >
            <TriangleAlert className="h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
            <span className="truncate font-bold">{ENV_LABEL}</span>
            <span className="hidden text-amber-800/70 sm:inline">·</span>
            <span className="hidden truncate text-amber-900/90 sm:inline">仅供开发与整合测试，已禁用邮件与定时任务</span>
          </div>
        ) : null}

        {/* Page Content：key 随 pathname 变化触发进入动画，PUSH 右滑入、POP（返回）左滑入 */}
        {/* 注意：子容器必须用 min-h-full 而非固定 h-full，否则超高页面溢出出子容器后，滚动容器底部 padding 会失效导致最底按钮被底栏遮挡 */}
        <main
          ref={contentRef}
          data-has-mobile-nav={hasMobileBottomNav ? "true" : "false"}
          data-hide-mobile-chrome={hideMobileChrome ? "true" : "false"}
          className="mobile-admin-content relative z-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto bg-transparent"
        >
          <div
            key={location.pathname}
            className={`mobile-admin-page ${isFullHeightDesktopPage ? "min-h-full lg:h-full" : "min-h-full"} ${navigationType === "POP" ? "route-enter-pop" : "route-enter-push"}`}
          >
            {children}
          </div>
        </main>

        {!hideMobileChrome && mobileNavItems.length > 0 && (
          <nav
            className={`mobile-bottom-nav fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card px-3 pb-[calc(0.35rem_+_env(safe-area-inset-bottom,0px))] pt-1.5 shadow-[0_-12px_30px_rgba(15,23,42,0.08)] transition-transform duration-200 lg:hidden ${
              mobileNavVisible ? "translate-y-0" : "translate-y-[calc(100%-0.35rem)]"
            }`}
            onFocusCapture={() => setMobileNavVisible(true)}
          >
            <div
              className="mx-auto grid max-w-md gap-1"
              style={{ gridTemplateColumns: `repeat(${mobileNavItems.length + 1}, minmax(0, 1fr))` }}
            >
              {mobileNavItems.map((item) => {
                const Icon = item.icon;
                const isActive = currentPage === item.path;
                const label = MOBILE_NAV_LABELS[lang]?.[item.path] || item.label;
                const badgeCount = item.path === "approval-tasks"
                  ? pendingTaskCount
                  : item.path === "mr"
                    ? mrPendingCount
                    : item.path === "attendance"
                      ? attendancePendingCount
                      : 0;
                const badgeTone = item.path === "approval-tasks" ? "bg-red-600" : "bg-primary";
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => navigateTo(item.path)}
                    className={`relative flex min-h-[44px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1.5 text-[11px] font-medium transition-colors sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-2.5 sm:py-2 sm:text-xs ${
                      isActive
                        ? "bg-primary-soft text-primary"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    <span className="relative inline-flex shrink-0">
                      <Icon className="h-4 w-4 shrink-0" />
                      {badgeCount > 0 ? (
                        <span className={`absolute -right-2 -top-1.5 min-w-3.5 rounded-full px-1 text-center text-[9px] font-bold leading-3.5 text-white ${badgeTone}`}>
                          {badgeCount > 99 ? "99+" : badgeCount}
                        </span>
                      ) : null}
                    </span>
                    <span title={label} className="truncate">{label}</span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setSidebarOpen((open) => !open)}
                aria-expanded={sidebarOpen}
                aria-label="展开全部导航菜单"
                className={`flex min-h-[44px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1.5 py-1.5 text-[11px] font-medium transition-colors sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-2.5 sm:py-2 sm:text-xs ${
                  sidebarOpen
                    ? "bg-primary-soft text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <Menu className="h-4 w-4 shrink-0" />
                <span className="truncate">菜单</span>
              </button>
            </div>
          </nav>
        )}
        {!hideMobileChrome && mobileNavItems.length > 0 && !mobileNavVisible && (
          <button
            type="button"
            className="fixed bottom-[calc(0.45rem_+_env(safe-area-inset-bottom,0px))] left-1/2 z-30 flex h-8 w-14 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-lg lg:hidden"
            onClick={() => setMobileNavVisible(true)}
            aria-label="显示底部导航"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
        )}
      </div>


      <Dialog
        open={announcementOpen && Boolean(currentAnnouncement)}
        onOpenChange={(open) => {
          if (!open) acknowledgeAnnouncement();
        }}
      >
        <DialogContent className="sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 pr-8">
              <span aria-hidden="true" className="text-xl">{announcementIcon}</span>
              <span>{currentAnnouncement?.title || "公告"}</span>
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[56vh] overflow-y-auto rounded-lg border bg-muted/40 p-4">
            <MarkdownContent content={currentAnnouncement?.contentMarkdown || ""} />
          </div>
          <div className="flex justify-end gap-2">
            <Button onClick={acknowledgeAnnouncement} disabled={announcementSubmitting}>
              {announcementSubmitting ? "确认中…" : announcements.length > 1 ? `已读，下一条 (${announcements.length - 1})` : "已读并关闭"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <MySettingsDialog
        open={mySettingsOpen}
        onOpenChange={setMySettingsOpen}
        roleLabel={currentRoleLabel}
        initialDeviceCode={pendingDeviceCode}
        onDeviceCodeHandled={() => setPendingDeviceCode("")}
      />
    </div>
  );
}
