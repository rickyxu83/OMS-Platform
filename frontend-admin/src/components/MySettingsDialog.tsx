import { useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  Link2,
  Loader2,
  LogOut,
  Package,
  Pencil,
  QrCode,
  Save,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { startRegistration } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { SignatureCapture } from "@/components/SignatureCapture";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/services/api";
import { getPreferredWorkspace, setPreferredWorkspace, workspaceLabel } from "@/config/app";
import { formatDateTime } from "@/lib/format";
import { toast } from "sonner";

type SettingsTab = "account" | "tokens" | "skill";

const passwordRules = [
  { label: "至少 8 位", test: (value: string) => value.length >= 8 },
  { label: "小写字母", test: (value: string) => /[a-z]/.test(value) },
  { label: "大写字母", test: (value: string) => /[A-Z]/.test(value) },
  { label: "数字", test: (value: string) => /\d/.test(value) },
  { label: "特殊符号", test: (value: string) => /[^A-Za-z0-9]/.test(value) },
];

function displayName(user: Record<string, any> | null | undefined) {
  return String(user?.realName || user?.name || user?.username || "用户");
}

function userInitial(user: Record<string, any> | null | undefined) {
  return displayName(user).trim().slice(0, 1).toUpperCase() || "U";
}

export function UserAvatar({ user, className = "h-9 w-9", textClassName = "text-sm" }: {
  user: Record<string, any> | null | undefined;
  className?: string;
  textClassName?: string;
}) {
  const name = displayName(user);
  return (
    <span className={`${className} inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-primary/10 text-primary shadow-sm`}>
      {user?.avatarUrl ? (
        <img src={user.avatarUrl} alt={name} className="h-full w-full object-cover" />
      ) : (
        <span className={`font-semibold ${textClassName}`}>{userInitial(user)}</span>
      )}
    </span>
  );
}

function passwordComplex(value: string) {
  return passwordRules.every((rule) => rule.test(value));
}

export function MySettingsDialog({ open, onOpenChange, roleLabel }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roleLabel: string;
}) {
  const { user, logout, refreshUser } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>("account");
  const [loginAlias, setLoginAlias] = useState("");
  const [preferredWorkspace, setPreferredWorkspaceState] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [engineerSignature, setEngineerSignature] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [savingAvatar, setSavingAvatar] = useState(false);
  const [savingSignature, setSavingSignature] = useState(false);
  const [signatureLinkOpen, setSignatureLinkOpen] = useState(false);
  const [generatingLink, setGeneratingLink] = useState(false);
  const [signatureLink, setSignatureLink] = useState("");
  const [signatureLinkExpiresAt, setSignatureLinkExpiresAt] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [assistants, setAssistants] = useState<Array<{ id: string | number; realName?: string; username?: string; email?: string }>>([]);
  const [assistantUserId, setAssistantUserId] = useState("");
  // 通行密钥（002-login-security）：列表/登记/改名/删除
  const [passkeySupported, setPasskeySupported] = useState(false);
  const [passkeys, setPasskeys] = useState<Array<{ id: number; deviceName: string; createdAt?: string; lastUsedAt?: string | null }>>([]);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [renamingPasskeyId, setRenamingPasskeyId] = useState<number | null>(null);
  const [passkeyRenameValue, setPasskeyRenameValue] = useState("");
  const [confirmDeletePasskeyId, setConfirmDeletePasskeyId] = useState<number | null>(null);
  // API 令牌（022-api-token-self-service）：自助生成/吊销给 AI 用的令牌
  type ApiTokenItem = {
    id: number;
    name: string;
    tokenPrefix: string;
    scopes: string[];
    status: "active" | "expired" | "revoked";
    expiresAt?: string;
    lastUsedAt?: string | null;
    createdAt?: string;
  };
  const [apiTokens, setApiTokens] = useState<ApiTokenItem[]>([]);
  const [apiTokenBusy, setApiTokenBusy] = useState(false);
  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenScopes, setNewTokenScopes] = useState<string[]>(["orders:read-submitted", "attendance:read", "orders:draft", "attendance:create", "attendance:withdraw", "devices:create", "devices:update"]);
  const [newTokenPreset, setNewTokenPreset] = useState<"readonly" | "edit" | "full" | "custom">("edit");
  const [showAdvancedScopes, setShowAdvancedScopes] = useState(false);
  const [newTokenTtlDays, setNewTokenTtlDays] = useState("90");
  const [createdTokenPlain, setCreatedTokenPlain] = useState("");
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<number | null>(null);
  const [showInactiveTokens, setShowInactiveTokens] = useState(false);

  const API_TOKEN_PRESETS = {
    readonly: {
      label: "只读",
      shortLabel: "只读",
      recommended: false,
      scopes: ["orders:read-submitted", "attendance:read"],
      description: "查已提交工单、查本人假勤申请",
      caution: "",
    },
    edit: {
      label: "编辑（推荐）",
      shortLabel: "编辑",
      recommended: true,
      scopes: ["orders:read-submitted", "attendance:read", "orders:draft", "attendance:create", "attendance:withdraw", "devices:create", "devices:update"],
      description: "只读 + 存工单草稿 + 假勤申请/撤回 + 新增/编辑设备",
      caution: "",
    },
    full: {
      label: "完全",
      shortLabel: "完全",
      recommended: false,
      scopes: ["orders:read", "orders:draft", "orders:delete-draft", "orders:read-submitted", "attendance:create", "attendance:read", "attendance:withdraw", "devices:create", "devices:update"],
      description: "编辑 + 删自己草稿及全部现有细权限",
      caution: "仍不含提交工单、审批假勤、删除设备/客户",
    },
  } as const;

  function presetToScopes(preset: "readonly" | "edit" | "full"): string[] {
    return [...API_TOKEN_PRESETS[preset].scopes];
  }

  function scopesToPreset(scopes: string[]): "readonly" | "edit" | "full" | "custom" {
    const sorted = [...scopes].sort().join(",");
    for (const preset of ["readonly", "edit", "full"] as const) {
      if ([...API_TOKEN_PRESETS[preset].scopes].sort().join(",") === sorted) return preset;
    }
    return "custom";
  }

  function presetLabel(preset: "readonly" | "edit" | "full" | "custom") {
    return preset === "custom" ? "自定义" : API_TOKEN_PRESETS[preset].shortLabel;
  }

  const API_TOKEN_SCOPE_LABELS: Record<string, string> = {
    "orders:read": "只读（查客户/设备/工单）",
    "orders:draft": "保存草稿",
    "orders:delete-draft": "删除草稿",
    "orders:read-submitted": "查已提交工单",
    // 假勤「一句话请假」（2026-12-07 佬拍板）：attendance:create 进 PHASE1 可签发，UI 同步放开勾选
    "attendance:create": "假勤申请（创建 / 撤回 / 删除）",
    "attendance:read": "查假勤申请",
    "attendance:withdraw": "撤回/删除假勤申请",
    // 设备新增接入（2026-12-10 佬拍板）：devices:create 进 PHASE1 可签发，UI 同步放开勾选
    "devices:create": "新增设备",
    // 设备编辑接入（2026-12-10 佬拍板）：devices:update 进 PHASE1 可签发，UI 同步放开勾选
    "devices:update": "编辑设备",
  };

  function apiTokenExpiryLabel(expiresAt?: string) {
    if (!expiresAt) return "-";
    if (String(expiresAt).startsWith("9999")) return "永不过期";
    return formatDateTime(expiresAt) || "-";
  }

  const workspaces = useMemo(() => (
    Array.isArray(user?.availableWorkspaces) ? user.availableWorkspaces : []
  ), [user?.availableWorkspaces]);
  const canMaintainEngineerSignature = Boolean(user);
  const canSetAssistant = ["sales", "sales_supervisor"].includes(String(user?.role || ""));
  const passwordRuleState = passwordRules.map((rule) => ({ ...rule, passed: rule.test(newPassword) }));
  const activeTokenCount = useMemo(
    () => apiTokens.filter((item) => item.status === "active").length,
    [apiTokens],
  );
  const inactiveTokenCount = apiTokens.length - activeTokenCount;
  const visibleTokens = useMemo(
    () => (showInactiveTokens ? apiTokens : apiTokens.filter((item) => item.status === "active")),
    [apiTokens, showInactiveTokens],
  );

  function switchTab(nextTab: SettingsTab) {
    setActiveTab(nextTab);
    if (contentScrollRef.current) {
      contentScrollRef.current.scrollTo({ top: 0, behavior: "auto" });
    }
  }

  useEffect(() => {
    if (!open) return;
    setLoginAlias(String(user?.loginAlias || ""));
    setPreferredWorkspaceState(getPreferredWorkspace(user?.id) || user?.defaultWorkspace || workspaces[0]?.key || "");
    refreshUser().catch(() => {});
    api.get("/users/me").then((data) => setEngineerSignature(String(data?.user?.engineerSignature || ""))).catch(() => {});
  }, [open]);

  useEffect(() => {
    if (!open || !canSetAssistant) return;
    let active = true;
    Promise.all([api.get("/users/assistants"), api.get("/mr/assistant-setting")])
      .then(([directory, setting]) => {
        if (!active) return;
        setAssistants(Array.isArray(directory?.items) ? directory.items : []);
        setAssistantUserId(setting?.assistantUserId ? String(setting.assistantUserId) : "");
      })
      .catch((error) => { if (active) toast.error(error instanceof Error ? error.message : "助理设置加载失败"); });
    return () => { active = false; };
  }, [open, canSetAssistant]);

  useEffect(() => {
    if (!open) return;
    setLoginAlias(String(user?.loginAlias || ""));
  }, [open, user?.loginAlias]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    (async () => {
      try {
        const supported = typeof window !== "undefined"
          && window.isSecureContext
          && typeof window.PublicKeyCredential !== "undefined";
        if (!supported) return;
        const methods = await api.get("/auth/login-methods");
        if (!active || !methods?.passkey) return;
        setPasskeySupported(true);
        const data = await api.get("/auth/webauthn/credentials");
        if (active) setPasskeys(Array.isArray(data?.items) ? data.items : []);
      } catch { /* 探测或加载失败：入口隐藏 */ }
    })();
    return () => { active = false; };
  }, [open]);

  async function reloadPasskeys() {
    try {
      const data = await api.get("/auth/webauthn/credentials");
      setPasskeys(Array.isArray(data?.items) ? data.items : []);
    } catch { /* 静默 */ }
  }

  async function registerThisDevice() {
    setPasskeyBusy(true);
    try {
      const options = await api.post("/auth/webauthn/register/options", {});
      const response = await startRegistration({ optionsJSON: options.publicKey });
      await api.post("/auth/webauthn/register/verify", { challengeToken: options.challengeToken, response });
      toast.success("通行密钥已登记，下次登录可直接刷脸/按指纹");
      await reloadPasskeys();
    } catch (error: any) {
      if (error?.name === "NotAllowedError" || error?.name === "AbortError") {
        toast.error("已取消登记");
      } else {
        toast.error(error instanceof Error ? error.message : "登记失败");
      }
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function savePasskeyRename(id: number) {
    const deviceName = passkeyRenameValue.trim();
    if (!deviceName) return;
    setPasskeyBusy(true);
    try {
      await api.patch(`/auth/webauthn/credentials/${id}`, { deviceName });
      setRenamingPasskeyId(null);
      await reloadPasskeys();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "改名失败");
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function deletePasskey(id: number) {
    setPasskeyBusy(true);
    try {
      await api.delete(`/auth/webauthn/credentials/${id}`);
      setConfirmDeletePasskeyId(null);
      toast.success("已删除，该设备的通行密钥即刻失效");
      await reloadPasskeys();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除失败");
    } finally {
      setPasskeyBusy(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    let active = true;
    api.get("/api-tokens/mine")
      .then((data) => { if (active) setApiTokens(Array.isArray(data?.items) ? data.items : []); })
      .catch(() => { if (active) setApiTokens([]); });
    return () => { active = false; };
  }, [open]);

  async function reloadApiTokens() {
    try {
      const data = await api.get("/api-tokens/mine");
      setApiTokens(Array.isArray(data?.items) ? data.items : []);
    } catch { /* 静默 */ }
  }

  async function createApiToken() {
    const name = newTokenName.trim();
    if (!name) {
      toast.error("请填写令牌名称");
      return;
    }
    if (!newTokenScopes.length) {
      toast.error("请至少勾选一个权限范围");
      return;
    }
    setApiTokenBusy(true);
    try {
      const data = await api.post("/api-tokens/mine", {
        name,
        scopes: newTokenScopes,
        ttlDays: newTokenTtlDays === "never" ? "never" : (Number(newTokenTtlDays) || 90),
      });
      setCreatedTokenPlain(String(data?.token?.plainToken || ""));
      setNewTokenName("");
      toast.success("令牌已生成，请立即复制保存");
      await reloadApiTokens();
      if (contentScrollRef.current) {
        contentScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "生成失败");
    } finally {
      setApiTokenBusy(false);
    }
  }

  async function revokeApiToken(id: number) {
    setApiTokenBusy(true);
    try {
      await api.delete(`/api-tokens/mine/${id}`);
      setConfirmRevokeTokenId(null);
      toast.success("已吊销，该令牌即刻失效");
      await reloadApiTokens();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "吊销失败");
    } finally {
      setApiTokenBusy(false);
    }
  }

  async function copyCreatedToken() {
    try {
      await navigator.clipboard.writeText(createdTokenPlain);
      toast.success("令牌已复制");
    } catch {
      toast.error("复制失败，请手动选择复制");
    }
  }

  async function saveProfile() {
    const normalizedAlias = loginAlias.trim();
    if (normalizedAlias && normalizedAlias.includes("@")) {
      toast.error("登录别名不能使用邮箱格式");
      return;
    }
    if (normalizedAlias && !/^[A-Za-z0-9._-]{2,32}$/.test(normalizedAlias)) {
      toast.error("登录别名仅支持 2-32 位字母、数字、点、下划线或短横线");
      return;
    }
    if (canSetAssistant && !assistantUserId) {
      toast.error("请选择对应助理");
      return;
    }

    setSavingProfile(true);
    try {
      await api.put("/users/me", { loginAlias: normalizedAlias || null });
      if (canSetAssistant) await api.put("/mr/assistant-setting", { assistantUserId });
      setPreferredWorkspace(user?.id, preferredWorkspace);
      await refreshUser();
      toast.success("我的设置已保存");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword() {
    if (!currentPassword || !newPassword || !confirmPassword) {
      toast.error("请填写当前密码、新密码和确认密码");
      return;
    }
    if (!passwordComplex(newPassword)) {
      toast.error("新密码至少 8 位，且需要包含大小写字母、数字和特殊符号");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("两次输入的新密码不一致");
      return;
    }

    setSavingPassword(true);
    try {
      await api.put("/users/me", { currentPassword, newPassword });
      toast.success("密码已修改，请重新登录");
      setTimeout(() => {
        logout();
        window.location.replace(`${import.meta.env.BASE_URL}login`);
      }, 900);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "密码修改失败");
    } finally {
      setSavingPassword(false);
    }
  }

  async function uploadAvatar(file: File | null | undefined) {
    if (!file) return;
    const formData = new FormData();
    formData.append("avatar", file);
    setSavingAvatar(true);
    try {
      await api.postForm("/users/me/avatar", formData);
      await refreshUser();
      toast.success("头像已更新");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "头像上传失败");
    } finally {
      setSavingAvatar(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function removeAvatar() {
    setSavingAvatar(true);
    try {
      await api.delete("/users/me/avatar");
      await refreshUser();
      toast.success("头像已删除");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "头像删除失败");
    } finally {
      setSavingAvatar(false);
    }
  }

  async function saveEngineerSignature() {
    setSavingSignature(true);
    try {
      await api.put("/users/me", { engineerSignature });
      await refreshUser();
      toast.success(engineerSignature ? "签名已保存" : "签名已清除");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "签名保存失败");
    } finally {
      setSavingSignature(false);
    }
  }

  // 外层设置弹窗关闭时，一并关闭签名链接弹窗，避免孤儿弹窗残留
  useEffect(() => {
    if (!open) setSignatureLinkOpen(false);
  }, [open]);

  async function generateSignatureLink() {
    setGeneratingLink(true);
    try {
      // 管理端可能部署在子路径（如 /admin/），把完整 base path 传给后端拼链接
      const publicBaseUrl = new URL(String((import.meta as any).env.BASE_URL || "/"), window.location.origin).toString().replace(/\/+$/, "");
      const data = await api.post("/users/me/signature-links", { publicBaseUrl });
      const url = String(data?.url || "");
      if (!url) {
        toast.error("链接生成失败，请稍后再试");
        return;
      }
      setSignatureLink(url);
      setSignatureLinkExpiresAt(String(data?.expiresAt || ""));
      setSignatureLinkOpen(true);
      try {
        setQrDataUrl(await QRCode.toDataURL(url, { width: 200, margin: 1 }));
      } catch {
        setQrDataUrl("");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "链接生成失败");
    } finally {
      setGeneratingLink(false);
    }
  }

  async function copySignatureLink() {
    try {
      await navigator.clipboard.writeText(signatureLink);
      toast.success("链接已复制，去微信或短信发送吧");
    } catch {
      toast.error("复制失败，请长按手动复制");
    }
  }

  function handleLogout() {
    logout();
    window.location.replace(`${import.meta.env.BASE_URL}login`);
  }

  const navItems: Array<{
    id: SettingsTab;
    label: string;
    mobileLabel: string;
    description: string;
    icon: typeof UserRound;
    badge?: string;
  }> = [
    {
      id: "account",
      label: "账号信息",
      mobileLabel: "账号信息",
      description: "资料、签名与安全",
      icon: UserRound,
    },
    {
      id: "tokens",
      label: "API 令牌",
      mobileLabel: "API 令牌",
      description: "签发与管理 AI 令牌",
      icon: KeyRound,
      badge: activeTokenCount ? String(activeTokenCount) : undefined,
    },
    {
      id: "skill",
      label: "AI 技能包",
      mobileLabel: "技能包",
      description: "下载与配置助手",
      icon: Package,
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(92vh,840px)] max-h-[92vh] w-[calc(100vw-1rem)] max-w-[calc(100vw-1rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-[calc(100vw-2rem)] sm:p-0 supports-[height:100dvh]:h-[min(92dvh,840px)] supports-[height:100dvh]:max-h-[92dvh] md:h-[min(86vh,760px)] md:max-w-[780px] md:supports-[height:100dvh]:h-[min(86dvh,760px)] lg:h-[min(84vh,760px)] lg:max-w-[920px] lg:supports-[height:100dvh]:h-[min(84dvh,760px)]">
        {/* 隐藏文件选择器（三端共用） */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(event) => uploadAvatar(event.target.files?.[0])}
        />

        {/* 顶部固定标题栏：确保手机端关闭按钮永远可见 */}
        <DialogHeader className="shrink-0 border-b bg-white px-4 py-3.5 pr-12 sm:px-5 sm:py-3.5">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Settings className="h-4 w-4" />
            </span>
            我的设置
          </DialogTitle>
          <DialogDescription className="sr-only">管理个人账号信息、API 令牌及 AI 技能包</DialogDescription>
        </DialogHeader>

        {/* 手机端顶部紧凑身份条 + 三分区 Tab */}
        <div className="shrink-0 border-b bg-slate-50/80 px-4 py-3 md:hidden">
          <div className="flex items-center gap-3">
            <UserAvatar user={user} className="h-11 w-11" textClassName="text-base" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span title={displayName(user)} className="truncate text-sm font-semibold text-foreground">
                  {displayName(user)}
                </span>
                <Badge variant={user?.status === "active" ? "success" : "outline"} className="h-5 px-1.5 text-[10px]">
                  {user?.status === "active" ? "启用" : user?.status || "未知"}
                </Badge>
              </div>
              <div className="truncate text-xs text-muted-foreground">{roleLabel || user?.role || "-"}</div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 gap-1 px-2.5 text-xs"
                onClick={() => fileInputRef.current?.click()}
                disabled={savingAvatar}
              >
                <Camera className="h-3.5 w-3.5" />
                {savingAvatar ? "处理中" : "头像"}
              </Button>
              {user?.hasAvatar ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-destructive hover:text-destructive"
                  title="删除头像"
                  aria-label="删除头像"
                  onClick={removeAvatar}
                  disabled={savingAvatar}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : null}
            </div>
          </div>

          <div role="tablist" aria-label="设置分区" className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-slate-200/70 p-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => switchTab(item.id)}
                  className={`flex h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-all ${
                    active
                      ? "bg-white text-primary shadow-sm ring-1 ring-black/5"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{item.mobileLabel}</span>
                  {item.badge ? (
                    <span className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${
                      active ? "bg-primary/10 text-primary" : "bg-slate-300/80 text-slate-700"
                    }`}>
                      {item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* 主体区域：平板/电脑双栏，手机单栏滚动 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 平板/电脑左侧导航栏 */}
          <aside className="hidden w-[228px] shrink-0 flex-col border-r bg-slate-50/75 md:flex">
            <div className="border-b px-4 py-5 text-center">
              <div className="flex justify-center">
                <UserAvatar user={user} className="h-14 w-14" textClassName="text-xl" />
              </div>
              <div title={displayName(user)} className="mt-2.5 truncate text-sm font-semibold text-foreground">
                {displayName(user)}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">{roleLabel || user?.role || "-"}</div>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-1">
                <Badge variant={user?.status === "active" ? "success" : "outline"} className="text-[11px]">
                  {user?.status === "active" ? "启用" : user?.status || "未知"}
                </Badge>
                {user?.loginAlias ? <Badge variant="outline" className="text-[11px]">别名登录</Badge> : null}
              </div>
              <div className="mt-3.5 flex items-center justify-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 flex-1 gap-1.5 bg-white text-xs"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={savingAvatar}
                >
                  <Camera className="h-3.5 w-3.5" />
                  {savingAvatar ? "处理中..." : "更换头像"}
                </Button>
                {user?.hasAvatar ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    title="删除头像"
                    aria-label="删除头像"
                    onClick={removeAvatar}
                    disabled={savingAvatar}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                ) : null}
              </div>
            </div>

            <nav role="tablist" aria-label="设置分区" className="flex-1 space-y-1 p-3">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => switchTab(item.id)}
                    className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-all ${
                      active
                        ? "bg-white text-primary shadow-sm ring-1 ring-primary/20"
                        : "text-slate-600 hover:bg-white/70 hover:text-slate-900"
                    }`}
                  >
                    <span className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      active ? "bg-primary/10 text-primary" : "bg-slate-200/60 text-slate-500"
                    }`}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-sm font-medium">{item.label}</span>
                        {item.badge ? (
                          <span className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold ${
                            active ? "bg-primary text-primary-foreground" : "bg-slate-200 text-slate-700"
                          }`}>
                            {item.badge}
                          </span>
                        ) : null}
                      </div>
                      <div className="truncate text-[11px] text-muted-foreground">{item.description}</div>
                    </div>
                  </button>
                );
              })}
            </nav>

            <div className="border-t p-3">
              <Button
                type="button"
                variant="ghost"
                className="w-full justify-start gap-2 text-slate-600 hover:bg-destructive/10 hover:text-destructive"
                onClick={handleLogout}
              >
                <LogOut className="h-4 w-4" />
                退出登录
              </Button>
            </div>
          </aside>

          {/* 右侧主内容滚动容器 */}
          <div
            ref={contentScrollRef}
            className="min-w-0 flex-1 overflow-y-auto overscroll-contain bg-slate-50/40 p-4 sm:p-5 md:p-6"
          >
            {/* ==================== 分区 1：账号信息 ==================== */}
            {activeTab === "account" ? (
              <div className="space-y-4">
                <section className="space-y-4 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">个人资料</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">姓名和角色由管理员维护，登录别名与默认工作区可自行修改。</p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">姓名</Label>
                      <Input value={displayName(user)} disabled className="bg-slate-50" />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">邮箱账号</Label>
                      <Input value={String(user?.email || user?.username || "")} disabled className="bg-slate-50" />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">手机号</Label>
                      <Input value={String(user?.phone || "-")} disabled className="bg-slate-50" />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">最近登录</Label>
                      <Input value={String(user?.lastLoginAt || "-")} disabled className="bg-slate-50" />
                    </div>
                  </div>
                  <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>登录别名</Label>
                      <Input
                        value={loginAlias}
                        onChange={(event) => setLoginAlias(event.target.value)}
                        placeholder="2-32 位字母/数字/._-"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>默认工作区</Label>
                      <Select value={preferredWorkspace} onValueChange={setPreferredWorkspaceState} disabled={workspaces.length <= 1}>
                        <SelectTrigger>
                          <SelectValue placeholder="选择默认入口" />
                        </SelectTrigger>
                        <SelectContent>
                          {workspaces.map((workspace: { key: string; label?: string }) => (
                            <SelectItem key={workspace.key} value={workspace.key}>
                              {workspaceLabel(workspace.key, workspace.label || "")}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  {canSetAssistant ? (
                    <div className="space-y-1.5 rounded-lg border border-amber-200/80 bg-amber-50/60 p-3">
                      <Label>MR 对应助理</Label>
                      <Select value={assistantUserId} onValueChange={setAssistantUserId}>
                        <SelectTrigger className="bg-white"><SelectValue placeholder="请选择负责你的 MR 助理" /></SelectTrigger>
                        <SelectContent>
                          {assistants.map((assistant) => (
                            <SelectItem key={assistant.id} value={String(assistant.id)}>
                              {assistant.realName || assistant.username} · {assistant.email || "未配置邮箱"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">更换后，尚未完成助理会签的 MR 会立即转给新助理并重新发送邮件。</p>
                    </div>
                  ) : null}
                  <div className="flex justify-end">
                    <Button onClick={saveProfile} disabled={savingProfile} className="w-full sm:w-auto">
                      <Save className="h-4 w-4" />
                      {savingProfile ? "保存中..." : "保存资料"}
                    </Button>
                  </div>
                </section>

                {canMaintainEngineerSignature ? (
                  <section className="space-y-3 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-foreground">手写签名</h3>
                          {engineerSignature ? (
                            <Badge variant="success"><CheckCircle2 className="h-3 w-3" />已填写</Badge>
                          ) : (
                            <Badge variant="warning">未维护</Badge>
                          )}
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">用于系统中需要本人签署的记录，可在此手写、更新或用手机扫码签写。</p>
                      </div>
                      <Button variant="outline" size="sm" className="w-full shrink-0 gap-1.5 sm:w-auto" onClick={generateSignatureLink} disabled={generatingLink}>
                        <QrCode className="h-4 w-4" />
                        {generatingLink ? "生成中..." : "手机扫码签名"}
                      </Button>
                    </div>
                    <SignatureCapture value={engineerSignature} onChange={setEngineerSignature} />
                    <div className="flex justify-end">
                      <Button onClick={saveEngineerSignature} disabled={savingSignature} className="w-full sm:w-auto">
                        <Save className="h-4 w-4" />
                        {savingSignature ? "保存中..." : "保存签名"}
                      </Button>
                    </div>
                  </section>
                ) : null}

                <section className="space-y-4 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">修改密码</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">修改成功后需要重新登录。</p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <Label>当前密码</Label>
                      <Input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label>新密码</Label>
                      <Input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label>确认新密码</Label>
                      <Input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {passwordRuleState.map((rule) => (
                      <Badge key={rule.label} variant={rule.passed ? "success" : "outline"} className="text-[11px]">
                        {rule.label}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex justify-end">
                    <Button variant="outline" onClick={savePassword} disabled={savingPassword} className="w-full sm:w-auto">
                      <KeyRound className="h-4 w-4" />
                      {savingPassword ? "修改中..." : "修改密码"}
                    </Button>
                  </div>
                </section>

                {passkeySupported ? (
                  <section className="space-y-4 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">通行密钥</h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">登记本设备后，登录页可直接使用 Face ID / Touch ID / 指纹 / 人脸验证，无需输密码。</p>
                    </div>
                    <div className="rounded-lg border bg-slate-50/80 px-3.5 py-2.5 text-xs leading-5 text-muted-foreground">
                      <p className="font-medium text-foreground">使用说明</p>
                      <p>① 登记：在常用设备上点下方「登记本设备」，按提示完成验证各一次。</p>
                      <p>② 本机登录：输入邮箱点「继续」，已登记设备会直接弹出指纹/人脸/PIN 验证。</p>
                      <p>③ 未登记电脑：屏幕出现二维码，用已登记手机扫码刷脸即可（需打开蓝牙）。</p>
                    </div>
                    {passkeys.length ? (
                      <div className="space-y-2">
                        {passkeys.map((item) => (
                          <div key={item.id} className="flex flex-col gap-2.5 rounded-xl border bg-slate-50/60 p-3 sm:flex-row sm:items-center">
                            {renamingPasskeyId === item.id ? (
                              <div className="flex w-full items-center gap-2">
                                <Fingerprint className="h-4 w-4 shrink-0 text-primary" />
                                <Input
                                  value={passkeyRenameValue}
                                  onChange={(event) => setPasskeyRenameValue(event.target.value)}
                                  className="h-9 flex-1 bg-white"
                                  maxLength={64}
                                  autoFocus
                                />
                                <Button size="sm" variant="outline" className="h-9 gap-1" disabled={passkeyBusy} onClick={() => savePasskeyRename(item.id)}>
                                  <Check className="h-3.5 w-3.5" /> 保存
                                </Button>
                                <Button size="sm" variant="ghost" className="h-9 px-2" disabled={passkeyBusy} onClick={() => setRenamingPasskeyId(null)}>
                                  <X className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            ) : (
                              <>
                                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                  <Fingerprint className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                                  <div className="min-w-0 flex-1">
                                    <div title={item.deviceName} className="truncate text-sm font-medium">{item.deviceName}</div>
                                    <div className="mt-0.5 text-xs text-muted-foreground">
                                      登记于 {formatDateTime(item.createdAt) || "-"}
                                      {item.lastUsedAt ? ` · 最近登录 ${formatDateTime(item.lastUsedAt)}` : ""}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center justify-end gap-1.5 border-t pt-2 sm:border-t-0 sm:pt-0">
                                  <Button size="sm" variant="ghost" className="h-8 gap-1" disabled={passkeyBusy} onClick={() => { setRenamingPasskeyId(item.id); setPasskeyRenameValue(item.deviceName); }}>
                                    <Pencil className="h-3.5 w-3.5" /> 改名
                                  </Button>
                                  {confirmDeletePasskeyId === item.id ? (
                                    <>
                                      <Button size="sm" variant="destructive" className="h-8 gap-1" disabled={passkeyBusy} onClick={() => deletePasskey(item.id)}>
                                        确认删除
                                      </Button>
                                      <Button size="sm" variant="ghost" className="h-8" disabled={passkeyBusy} onClick={() => setConfirmDeletePasskeyId(null)}>
                                        取消
                                      </Button>
                                    </>
                                  ) : (
                                    <Button size="sm" variant="ghost" className="h-8 gap-1 text-destructive hover:text-destructive" disabled={passkeyBusy} onClick={() => setConfirmDeletePasskeyId(item.id)}>
                                      <Trash2 className="h-3.5 w-3.5" /> 删除
                                    </Button>
                                  )}
                                </div>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">尚未登记任何设备。</p>
                    )}
                    <div className="flex justify-end">
                      <Button variant="outline" onClick={registerThisDevice} disabled={passkeyBusy} className="w-full sm:w-auto">
                        {passkeyBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />}
                        {passkeyBusy ? "登记中..." : "登记本设备"}
                      </Button>
                    </div>
                  </section>
                ) : null}

                <section className="space-y-3 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                  <h3 className="text-sm font-semibold text-foreground">账号备注</h3>
                  <Textarea value={`角色：${roleLabel || user?.role || "-"}\n权限由管理员在“成员与角色”中维护。`} readOnly className="min-h-[72px] bg-slate-50 text-sm" />
                  <div className="flex justify-end md:hidden">
                    <Button variant="outline" className="w-full gap-2 text-destructive hover:text-destructive" onClick={handleLogout}>
                      <LogOut className="h-4 w-4" />
                      退出登录
                    </Button>
                  </div>
                </section>
              </div>
            ) : null}

            {/* ==================== 分区 2：API 令牌 ==================== */}
            {activeTab === "tokens" ? (
              <div className="space-y-4">
                {/* 精巧克制的技能包快捷入口条：醒目但不抢主流程 */}
                <div className="flex flex-col gap-2.5 rounded-xl border border-sky-200/80 bg-sky-50/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-100 text-sky-700">
                      <Package className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-sky-950">配套 AI 技能包（填工单 / 一句话请假）</div>
                      <p className="mt-0.5 text-xs text-sky-800/80">把技能包与下方令牌一起交给 AI 助手即可自动配置。</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 border-sky-300 bg-white text-sky-800 hover:bg-sky-100 hover:text-sky-950">
                      <a href="/api/v1/skill/download" download>
                        <Download className="h-3.5 w-3.5" />
                        下载技能包
                      </a>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2.5 text-xs text-sky-800 hover:bg-sky-100/80 hover:text-sky-950"
                      onClick={() => switchTab("skill")}
                    >
                      安装说明
                    </Button>
                  </div>
                </div>

                {/* 新生成令牌一次性明文卡 */}
                {createdTokenPlain ? (
                  <div className="space-y-2.5 rounded-xl border border-amber-300 bg-amber-50/90 p-4 shadow-xs">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-amber-900">新令牌仅显示这一次，请立即复制保存</p>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-amber-800 hover:bg-amber-200/50"
                        onClick={() => setCreatedTokenPlain("")}
                        aria-label="收起明文令牌"
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input value={createdTokenPlain} readOnly className="bg-white font-mono text-xs" />
                      <Button className="shrink-0 gap-1.5 sm:w-auto" onClick={copyCreatedToken}>
                        <Copy className="h-4 w-4" />
                        复制令牌
                      </Button>
                    </div>
                    <p className="text-[11px] text-amber-800/90">关闭弹窗或刷新页面后无法再次查看完整明文，请勿发到群聊或公开渠道。</p>
                  </div>
                ) : null}

                {/* 新建令牌表单卡片 */}
                <section className="space-y-4 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">生成新令牌</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">给 AI 助手（如 Muse）代你查数据、存草稿、请假使用；令牌权限不超过本人权限，可随时吊销。</p>
                  </div>

                  {/* 第一行：名称 + 有效期齐整对齐 */}
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
                    <div className="space-y-1.5">
                      <Label htmlFor="api-token-name">令牌名称</Label>
                      <Input
                        id="api-token-name"
                        value={newTokenName}
                        onChange={(event) => setNewTokenName(event.target.value)}
                        placeholder="例如：Muse 助手、手机工作台"
                        maxLength={128}
                        className="h-10"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="api-token-ttl">有效期</Label>
                      <Select value={newTokenTtlDays} onValueChange={setNewTokenTtlDays}>
                        <SelectTrigger id="api-token-ttl" className="h-10 w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="30">30 天</SelectItem>
                          <SelectItem value="90">90 天（推荐）</SelectItem>
                          <SelectItem value="180">180 天</SelectItem>
                          <SelectItem value="365">365 天</SelectItem>
                          <SelectItem value="never">永不过期</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {/* 第二块：三档预设大点击区单选卡片 */}
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label>权限档位</Label>
                      {newTokenPreset === "custom" ? (
                        <Badge variant="outline" className="border-primary/40 bg-primary/5 text-[11px] text-primary">
                          当前：自定义（已选 {newTokenScopes.length} 项）
                        </Badge>
                      ) : null}
                    </div>
                    <div role="radiogroup" aria-label="API 令牌权限档位" className="grid gap-2.5 sm:grid-cols-3">
                      {(Object.entries(API_TOKEN_PRESETS) as Array<["readonly" | "edit" | "full", typeof API_TOKEN_PRESETS.readonly]>).map(([preset, config]) => {
                        const selected = newTokenPreset === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => {
                              setNewTokenPreset(preset);
                              setNewTokenScopes(presetToScopes(preset));
                            }}
                            className={`flex min-h-[92px] flex-col justify-between rounded-xl border p-3.5 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                              selected
                                ? "border-primary bg-primary/[0.04] ring-2 ring-primary/20 shadow-xs"
                                : "border-border bg-slate-50/40 hover:border-primary/40 hover:bg-white"
                            }`}
                          >
                            <div className="w-full space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="flex items-center gap-2">
                                  <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                    selected ? "border-primary bg-primary" : "border-slate-300 bg-white"
                                  }`}>
                                    {selected ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
                                  </span>
                                  <span className={`text-sm font-semibold ${selected ? "text-primary" : "text-foreground"}`}>
                                    {config.shortLabel}
                                  </span>
                                </span>
                                {config.recommended ? (
                                  <Badge variant="success" className="h-5 px-1.5 text-[10px]">推荐</Badge>
                                ) : null}
                              </div>
                              <p className="text-xs leading-5 text-muted-foreground break-words">
                                {config.description}
                              </p>
                            </div>
                            {config.caution ? (
                              <p className="mt-2 border-t border-border/60 pt-1.5 text-[11px] leading-4 text-amber-700">
                                {config.caution}
                              </p>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>

                    {/* 折叠的高级细权限选项 */}
                    <div className="pt-0.5">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                        onClick={() => setShowAdvancedScopes((prev) => !prev)}
                      >
                        {showAdvancedScopes ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        {showAdvancedScopes ? "收起高级细权限" : `高级选项：逐项勾选细权限（已选 ${newTokenScopes.length} 项）`}
                      </button>

                      {showAdvancedScopes ? (
                        <div className="mt-2.5 grid gap-2 rounded-xl border bg-slate-50/70 p-3 sm:grid-cols-2">
                          {Object.entries(API_TOKEN_SCOPE_LABELS).map(([scope, label]) => {
                            const checked = newTokenScopes.includes(scope);
                            return (
                              <label
                                key={scope}
                                className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                                  checked ? "border-primary/40 bg-white text-foreground" : "border-transparent bg-white/60 text-muted-foreground hover:bg-white"
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  className="h-4 w-4 shrink-0 rounded border-slate-300 accent-primary"
                                  checked={checked}
                                  onChange={(event) => {
                                    const next = event.target.checked
                                      ? [...newTokenScopes, scope]
                                      : newTokenScopes.filter((item) => item !== scope);
                                    setNewTokenScopes(next);
                                    setNewTokenPreset(scopesToPreset(next));
                                  }}
                                />
                                <span className="leading-4 break-words">{label}</span>
                              </label>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {/* 底部提交区 */}
                  <div className="flex flex-col gap-3 border-t pt-3.5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs leading-5 text-muted-foreground">
                      「永不过期」请谨慎使用：令牌泄露后长期有效，建议优先选择有限期并定期更换。
                    </p>
                    <Button onClick={createApiToken} disabled={apiTokenBusy} className="h-10 w-full shrink-0 gap-1.5 px-5 sm:w-auto">
                      {apiTokenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                      {apiTokenBusy ? "生成中..." : "生成令牌"}
                    </Button>
                  </div>
                </section>

                {/* 已签发令牌卡片列表（手机卡片式、绝不横向溢出） */}
                <section className="space-y-3 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">已签发令牌</h3>
                      <Badge variant="outline" className="text-[11px]">有效 {activeTokenCount}</Badge>
                    </div>
                    {inactiveTokenCount > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs text-muted-foreground"
                        onClick={() => setShowInactiveTokens((prev) => !prev)}
                      >
                        {showInactiveTokens ? "隐藏已失效" : `查看已失效（${inactiveTokenCount}）`}
                      </Button>
                    ) : null}
                  </div>

                  {visibleTokens.length ? (
                    <div className="space-y-2.5">
                      {visibleTokens.map((item) => {
                        const isActive = item.status === "active";
                        const itemPreset = scopesToPreset(item.scopes);
                        return (
                          <div
                            key={item.id}
                            className={`rounded-xl border p-3.5 transition-colors ${
                              isActive ? "bg-slate-50/50" : "bg-slate-50/30 opacity-65"
                            }`}
                          >
                            {/* 卡片头部：名称 + 状态 + 档位 + 桌面端操作按钮 */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                <span className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                                  isActive ? "bg-primary/10 text-primary" : "bg-slate-200/70 text-slate-500"
                                }`}>
                                  <KeyRound className="h-4 w-4" />
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span title={item.name} className="max-w-full truncate text-sm font-semibold text-foreground">
                                      {item.name}
                                    </span>
                                    <Badge variant={isActive ? "success" : "outline"} className="h-5 px-1.5 text-[10px]">
                                      {isActive ? "正常" : item.status === "expired" ? "已过期" : "已吊销"}
                                    </Badge>
                                    <Badge variant="outline" className="h-5 bg-white px-1.5 text-[10px] text-slate-700">
                                      {presetLabel(itemPreset)}
                                    </Badge>
                                  </div>
                                  <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                                    {item.tokenPrefix}…
                                  </div>
                                </div>
                              </div>

                              {/* 平板/电脑端右侧操作 */}
                              {isActive ? (
                                <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
                                  {confirmRevokeTokenId === item.id ? (
                                    <>
                                      <Button size="sm" variant="destructive" className="h-8 gap-1" disabled={apiTokenBusy} onClick={() => revokeApiToken(item.id)}>
                                        确认吊销
                                      </Button>
                                      <Button size="sm" variant="ghost" className="h-8" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(null)}>
                                        取消
                                      </Button>
                                    </>
                                  ) : (
                                    <Button size="sm" variant="ghost" className="h-8 gap-1 text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(item.id)}>
                                      <Trash2 className="h-3.5 w-3.5" /> 吊销
                                    </Button>
                                  )}
                                </div>
                              ) : null}
                            </div>

                            {/* 权限标签胶囊（自动换行，绝不挤压溢出） */}
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {item.scopes.map((scope) => (
                                <span
                                  key={scope}
                                  className="inline-flex max-w-full items-center rounded-md border border-slate-200/80 bg-white px-2 py-0.5 text-[11px] text-slate-600"
                                >
                                  {API_TOKEN_SCOPE_LABELS[scope] || scope}
                                </span>
                              ))}
                            </div>

                            {/* 时间信息行 */}
                            <div className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                              <span>创建：{formatDateTime(item.createdAt) || "-"}</span>
                              <span>到期：{apiTokenExpiryLabel(item.expiresAt)}</span>
                              {item.lastUsedAt ? <span>最近使用：{formatDateTime(item.lastUsedAt)}</span> : null}
                            </div>

                            {/* 手机端底部独立操作行，宽大易按 */}
                            {isActive ? (
                              <div className="mt-3 flex items-center justify-end gap-2 border-t pt-2.5 sm:hidden">
                                {confirmRevokeTokenId === item.id ? (
                                  <>
                                    <Button size="sm" variant="ghost" className="h-9 flex-1" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(null)}>
                                      取消
                                    </Button>
                                    <Button size="sm" variant="destructive" className="h-9 flex-1 gap-1" disabled={apiTokenBusy} onClick={() => revokeApiToken(item.id)}>
                                      确认吊销
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-9 w-full gap-1.5 border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                    disabled={apiTokenBusy}
                                    onClick={() => setConfirmRevokeTokenId(item.id)}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                    吊销此令牌
                                  </Button>
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed bg-slate-50/50 px-4 py-6 text-center text-xs text-muted-foreground">
                      {apiTokens.length ? "当前没有有效令牌，可点击右上角查看已失效令牌或上方生成新令牌。" : "还没有生成过 API 令牌。"}
                    </div>
                  )}
                </section>
              </div>
            ) : null}

            {/* ==================== 分区 3：AI 技能包 ==================== */}
            {activeTab === "skill" ? (
              <div className="space-y-4">
                <section className="rounded-xl border border-sky-200/90 bg-gradient-to-br from-sky-50/90 via-white to-indigo-50/40 p-5 shadow-xs">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="space-y-1.5">
                      <div className="inline-flex items-center gap-1.5 rounded-full bg-sky-100/90 px-2.5 py-0.5 text-[11px] font-medium text-sky-800">
                        <Sparkles className="h-3 w-3" />
                        AI 助手官方配套
                      </div>
                      <h3 className="text-base font-semibold text-slate-900">OMS AI 技能包</h3>
                      <p className="max-w-md text-xs leading-5 text-slate-600">
                        给 Muse 等 AI 助手装上技能包后，只需口述即可帮你查客户/设备、填工单草稿、提交或撤回假勤申请。
                      </p>
                    </div>
                    <div className="flex flex-col gap-2 sm:shrink-0">
                      <Button asChild className="h-10 w-full gap-2 px-4 sm:w-auto">
                        <a href="/api/v1/skill/download" download>
                          <Download className="h-4 w-4" />
                          下载最新技能包
                        </a>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 w-full gap-1.5 bg-white sm:w-auto"
                        onClick={() => switchTab("tokens")}
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        去签发 API 令牌
                      </Button>
                    </div>
                  </div>
                </section>

                <section className="space-y-3 rounded-xl border bg-white p-4 shadow-xs sm:p-5">
                  <h3 className="text-sm font-semibold text-foreground">5 步快速上手</h3>
                  <ol className="space-y-2.5">
                    {[
                      "点击上方「下载最新技能包」并解压到本地；",
                      "切到「API 令牌」分区生成一枚「编辑（推荐）」档位令牌并复制；",
                      "把技能包和这枚令牌一起交给你的 AI，说一句「按包里的说明装一下」；",
                      "AI 会自动完成配置与连通性自检，之后填工单、请假、录设备一句话即可；",
                      "后续技能包有新版本时 AI 会自动提醒你升级，点一下更新即可。",
                    ].map((step, index) => (
                      <li key={step} className="flex items-start gap-3 rounded-lg border bg-slate-50/50 px-3 py-2.5 text-xs leading-5 text-slate-700">
                        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                          {index + 1}
                        </span>
                        <span>{step}</span>
                      </li>
                    ))}
                  </ol>
                </section>

                <section className="flex items-start gap-2.5 rounded-xl border border-amber-200/90 bg-amber-50/70 px-4 py-3 text-xs leading-5 text-amber-900">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div>
                    <span className="font-semibold">安全提醒：</span>
                    API 令牌明文仅在生成时显示一次，请勿发到微信群或任何公开渠道；令牌权限严格受限于你本人角色权限，且永远不支持直接提交正式工单、审批假勤或删除客户/设备，随时可在「API 令牌」页一键吊销。
                  </div>
                </section>
              </div>
            ) : null}
          </div>
        </div>

        <Dialog open={signatureLinkOpen} onOpenChange={setSignatureLinkOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Link2 className="h-5 w-5 text-primary" />
                手机签名链接
              </DialogTitle>
              <DialogDescription>
                在手机上打开链接即可直接手写签名，无需登录。链接 1 小时内有效，生成新链接会作废之前的链接。
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2">
              <Input value={signatureLink} readOnly className="bg-slate-50 text-xs" />
              <Button variant="outline" className="shrink-0 gap-1.5" onClick={copySignatureLink}>
                <Copy className="h-4 w-4" />
                复制
              </Button>
            </div>
            {qrDataUrl ? (
              <div className="flex justify-center rounded-lg border bg-white p-3">
                <img src={qrDataUrl} alt="签名链接二维码" className="h-44 w-44" />
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">
              微信扫一扫可直接打开；也可以复制链接后通过微信或短信发送。
              {signatureLinkExpiresAt ? <span>有效期至 {signatureLinkExpiresAt}。</span> : null}
            </p>
            <div className="flex justify-end">
              <Button onClick={() => setSignatureLinkOpen(false)}>完成</Button>
            </div>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
