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
  Monitor,
  Moon,
  Package,
  Pencil,
  QrCode,
  Save,
  Settings,
  ShieldCheck,
  Sun,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { startRegistration, WebAuthnAbortService } from "@simplewebauthn/browser";
import {
  OPTIONS_REQUEST_TIMEOUT_MS,
  PasskeyTimeoutError,
  REGISTRATION_TIMEOUT_MS,
  VERIFY_REQUEST_TIMEOUT_MS,
  isSilentPasskeyFallbackError,
  runWithAbortTimeout,
  runWithCeremonyTimeout,
} from "@/lib/passkey-ceremony";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { SignatureCapture } from "@/components/SignatureCapture";
import { useAuth } from "@/contexts/AuthContext";
import { useTheme } from "@/contexts/ThemeContext";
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

export function MySettingsDialog({
  open,
  onOpenChange,
  roleLabel,
  initialDeviceCode = "",
  onDeviceCodeHandled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roleLabel: string;
  initialDeviceCode?: string;
  onDeviceCodeHandled?: () => void;
}) {
  const { user, logout, refreshUser } = useAuth();
  const { lightTheme, appearance, resolvedAppearance, setLightTheme, setAppearance } = useTheme();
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
  const [showPasskeyGuide, setShowPasskeyGuide] = useState(false);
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
  const [deviceAuthCode, setDeviceAuthCode] = useState("");
  const [deviceAuthInfo, setDeviceAuthInfo] = useState<{
    userCode: string;
    clientName: string;
    clientIp: string | null;
    status: string;
    preset: string | null;
    expiresAt: string;
    createdAt: string;
  } | null>(null);
  const [deviceAuthPreset, setDeviceAuthPreset] = useState<'readonly' | 'edit' | 'full'>('edit');
  const [deviceAuthTtlDays, setDeviceAuthTtlDays] = useState("90");
  const [deviceAuthBusy, setDeviceAuthBusy] = useState(false);

  async function loadDeviceAuthInfo(codeOverride?: string) {
    const code = String(codeOverride ?? deviceAuthCode).trim().toUpperCase();
    if (!code) { toast.error("请输入短码"); return; }
    setDeviceAuthBusy(true);
    try {
      const data = await api.get(`/device-auth/info?userCode=${encodeURIComponent(code)}`);
      setDeviceAuthInfo(data);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "查询失败");
      setDeviceAuthInfo(null);
    } finally {
      setDeviceAuthBusy(false);
    }
  }

  async function approveDeviceAuth(action: 'approve' | 'reject') {
    const code = String(deviceAuthInfo?.userCode || deviceAuthCode).trim().toUpperCase();
    if (!code) { toast.error("请输入短码"); return; }
    setDeviceAuthBusy(true);
    try {
      const ttlDays = deviceAuthTtlDays === "never" ? "never" : (Number(deviceAuthTtlDays) || 90);
      await api.post("/device-auth/approve", {
        userCode: code,
        action,
        preset: deviceAuthPreset,
        ...(action === "approve" ? { ttlDays } : {}),
      });
      toast.success(action === 'approve' ? "已批准授权，AI 工具即将自动完成配置" : "已拒绝授权请求");
      setDeviceAuthInfo(null);
      setDeviceAuthCode("");
      setDeviceAuthTtlDays("90");
      if (action === "approve") {
        await reloadApiTokens();
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setDeviceAuthBusy(false);
    }
  }

  // 从带 ?deviceCode=XXXX 的直达链接打开时：自动切到「API 令牌」分区、预填短码并触发查询
  useEffect(() => {
    const code = initialDeviceCode.trim().toUpperCase();
    if (!open || !code) return;
    setActiveTab("tokens");
    setDeviceAuthCode(code);
    void loadDeviceAuthInfo(code);
    onDeviceCodeHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialDeviceCode]);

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

  // 设置弹窗关闭或组件卸载时中止挂起的通行密钥登记仪式，避免 Safari 残留挂起状态
  useEffect(() => {
    if (!open) {
      WebAuthnAbortService.cancelCeremony();
    }
    return () => {
      WebAuthnAbortService.cancelCeremony();
    };
  }, [open]);

  async function registerThisDevice() {
    setPasskeyBusy(true);
    // 先清理可能残留的旧仪式，避免 Safari 并发冲突
    WebAuthnAbortService.cancelCeremony();
    try {
      const options = await runWithAbortTimeout(
        (signal) => api.post("/auth/webauthn/register/options", {}, { signal }),
        OPTIONS_REQUEST_TIMEOUT_MS,
      );
      const response = await runWithCeremonyTimeout(
        startRegistration({ optionsJSON: options.publicKey }),
        REGISTRATION_TIMEOUT_MS,
        () => WebAuthnAbortService.cancelCeremony(),
      );
      await runWithAbortTimeout(
        (signal) => api.post("/auth/webauthn/register/verify", { challengeToken: options.challengeToken, response }, { signal }),
        VERIFY_REQUEST_TIMEOUT_MS,
      );
      toast.success("通行密钥已登记，下次登录可直接刷脸/按指纹");
      await reloadPasskeys();
    } catch (error: any) {
      if (error instanceof PasskeyTimeoutError) {
        toast.error("通行密钥验证超时，请重试");
      } else if (isSilentPasskeyFallbackError(error)) {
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
      <DialogContent className="flex h-[min(94vh,860px)] max-h-[94vh] w-[calc(100vw-0.75rem)] max-w-[calc(100vw-0.75rem)] flex-col gap-0 overflow-hidden rounded-xl bg-card p-0 sm:h-[min(90vh,960px)] sm:max-h-[90vh] sm:w-[calc(100vw-2rem)] sm:max-w-[calc(100vw-2rem)] sm:p-0 supports-[height:100dvh]:h-[min(94dvh,860px)] supports-[height:100dvh]:max-h-[94dvh] sm:supports-[height:100dvh]:h-[min(90dvh,960px)] sm:supports-[height:100dvh]:max-h-[90dvh] lg:h-[min(88vh,820px)] lg:max-w-[1120px] lg:supports-[height:100dvh]:h-[min(88dvh,820px)]">
        {/* 隐藏文件选择器（三端共用） */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(event) => uploadAvatar(event.target.files?.[0])}
        />

        {/* 顶部固定标题栏：紧凑对齐内置关闭按钮 */}
        <DialogHeader className="shrink-0 border-b bg-card px-4 py-3 pr-12 sm:px-5 sm:py-3">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold sm:text-base">
            <Settings className="h-4 w-4 text-primary" />
            <span>我的设置</span>
            <span className="hidden text-xs font-normal text-muted-foreground sm:inline">
              · {displayName(user)}（{roleLabel || user?.role || "-"}）
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">管理个人账号信息、API 令牌及 AI 技能包</DialogDescription>
        </DialogHeader>

        {/* 手机/平板（< lg）顶部紧凑身份条 + 下划线分区 Tab，释放全部横向宽度给表格与双列布局 */}
        <div className="shrink-0 border-b bg-muted/40 lg:hidden">
          <div className="flex items-center justify-between gap-2.5 px-4 py-2.5 sm:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <UserAvatar user={user} className="h-9 w-9" textClassName="text-sm" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span title={displayName(user)} className="truncate text-sm font-semibold text-foreground">
                    {displayName(user)}
                  </span>
                  <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    user?.status === "active" ? "bg-success-soft text-success-text" : "bg-muted text-muted-foreground"
                  }`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${user?.status === "active" ? "bg-success" : "bg-muted-foreground"}`} />
                    {user?.status === "active" ? "启用" : user?.status || "未知"}
                  </span>
                  {user?.loginAlias ? (
                    <span className="hidden rounded bg-muted px-1.5 py-0.5 text-[10px] text-foreground/80 sm:inline">
                      别名登录
                    </span>
                  ) : null}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {roleLabel || user?.role || "-"}
                  {user?.email || user?.username ? ` · ${String(user?.email || user?.username)}` : ""}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 gap-1 bg-card px-2.5 text-xs"
                onClick={() => fileInputRef.current?.click()}
                disabled={savingAvatar}
              >
                <Camera className="h-3.5 w-3.5" />
                <span>{savingAvatar ? "处理中" : "头像"}</span>
              </Button>
              {user?.hasAvatar ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-9 w-9 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  title="删除头像"
                  aria-label="删除头像"
                  onClick={removeAvatar}
                  disabled={savingAvatar}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 gap-1 px-2 text-xs text-slate-600 hover:bg-destructive/10 hover:text-destructive"
                onClick={handleLogout}
                title="退出登录"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">退出登录</span>
              </Button>
            </div>
          </div>

          <div role="tablist" aria-label="设置分区" className="grid grid-cols-3 border-t bg-card sm:flex sm:gap-1 sm:px-5">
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
                  className={`relative flex h-11 items-center justify-center gap-1.5 px-3 text-xs font-medium transition-colors sm:px-4 sm:text-sm ${
                    active
                      ? "text-primary"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{item.mobileLabel}</span>
                  {item.badge ? (
                    <span className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold ${
                      active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"
                    }`}>
                      {item.badge}
                    </span>
                  ) : null}
                  {active ? <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary sm:inset-x-2" /> : null}
                </button>
              );
            })}
          </div>
        </div>

        {/* 主体区域：桌面端左侧紧凑导航栏 + 右侧高密度平铺工作区；手机/平板全宽滚动 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* 桌面端（lg+）左侧纤细导航栏 */}
          <aside className="hidden w-[196px] shrink-0 flex-col border-r bg-muted/40 lg:flex">
            <div className="border-b px-3.5 py-3.5">
              <div className="flex items-center gap-2.5">
                <UserAvatar user={user} className="h-10 w-10" textClassName="text-base" />
                <div className="min-w-0 flex-1">
                  <div title={displayName(user)} className="truncate text-sm font-semibold text-foreground">
                    {displayName(user)}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="truncate">{roleLabel || user?.role || "-"}</span>
                    <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${user?.status === "active" ? "bg-success" : "bg-muted-foreground"}`} title={user?.status === "active" ? "启用" : String(user?.status || "")} />
                  </div>
                </div>
              </div>
              <div className="mt-2.5 flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 flex-1 gap-1 bg-card px-2 text-xs"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={savingAvatar}
                >
                  <Camera className="h-3 w-3" />
                  {savingAvatar ? "处理中..." : "更换头像"}
                </Button>
                {user?.hasAvatar ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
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

            <nav role="tablist" aria-label="设置分区" className="flex-1 space-y-0.5 p-2">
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
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors ${
                      active
                        ? "bg-primary/10 font-semibold text-primary"
                        : "font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                    }`}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.badge ? (
                      <span className={`inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold ${
                        active ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                      }`}>
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>

            <div className="border-t p-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 w-full justify-start gap-2 px-2.5 text-slate-600 hover:bg-destructive/10 hover:text-destructive"
                onClick={handleLogout}
              >
                <LogOut className="h-4 w-4" />
                退出登录
              </Button>
            </div>
          </aside>

          {/* 右侧主内容滚动容器：扁平无卡片堆叠，细分割线分区，最大化信息密度 */}
          <div
            ref={contentScrollRef}
            className="min-w-0 flex-1 overflow-y-auto overscroll-contain bg-card"
          >
            {/* ==================== 分区 1：账号信息 ==================== */}
            {activeTab === "account" ? (
              <div className="divide-y divide-border/80">
                {/* 区块 1：个人资料与偏好（紧凑只读键值条 + 内联可编辑项） */}
                <section className="px-4 py-4 sm:px-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">个人资料与偏好</h3>
                    <span className="text-xs text-muted-foreground">
                      角色：{roleLabel || user?.role || "-"} · 权限由管理员在「成员与角色」中维护
                    </span>
                  </div>

                  {/* 只读元数据键值条：手机 2 列、平板/桌面 4 列，无需厚重禁用输入框 */}
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-y border-border/60 bg-muted/40 px-3 py-2.5 text-xs sm:grid-cols-4">
                    <div className="min-w-0">
                      <dt className="text-[11px] text-muted-foreground">姓名</dt>
                      <dd title={displayName(user)} className="mt-0.5 truncate font-medium text-foreground">
                        {displayName(user)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-muted-foreground">邮箱账号</dt>
                      <dd title={String(user?.email || user?.username || "")} className="mt-0.5 truncate font-medium text-foreground">
                        {String(user?.email || user?.username || "-")}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-muted-foreground">手机号</dt>
                      <dd className="mt-0.5 truncate font-medium tabular-nums text-foreground">
                        {String(user?.phone || "-")}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] text-muted-foreground">最近登录</dt>
                      <dd className="mt-0.5 truncate font-medium tabular-nums text-foreground">
                        {String(user?.lastLoginAt || "-")}
                      </dd>
                    </div>
                  </dl>

                  {/* 可编辑表单行：手机单列、平板双列、桌面三列带保存按钮 */}
                  <div className={`mt-3 grid gap-3 sm:grid-cols-2 ${canSetAssistant ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto]" : "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"} lg:items-end`}>
                    <div className="space-y-1">
                      <Label htmlFor="settings-login-alias" className="text-xs">登录别名</Label>
                      <Input
                        id="settings-login-alias"
                        value={loginAlias}
                        onChange={(event) => setLoginAlias(event.target.value)}
                        placeholder="2-32 位字母/数字/._-"
                        className="h-10"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="settings-workspace" className="text-xs">默认工作区</Label>
                      <Select value={preferredWorkspace} onValueChange={setPreferredWorkspaceState} disabled={workspaces.length <= 1}>
                        <SelectTrigger id="settings-workspace" className="h-10">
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
                    {canSetAssistant ? (
                      <div className="space-y-1 sm:col-span-2 lg:col-span-1">
                        <Label className="text-xs">MR 对应助理</Label>
                        <Select value={assistantUserId} onValueChange={setAssistantUserId}>
                          <SelectTrigger className="h-10">
                            <SelectValue placeholder="请选择负责你的 MR 助理" />
                          </SelectTrigger>
                          <SelectContent>
                            {assistants.map((assistant) => (
                              <SelectItem key={assistant.id} value={String(assistant.id)}>
                                {assistant.realName || assistant.username} · {assistant.email || "未配置邮箱"}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                    <div className="sm:col-span-2 sm:flex sm:justify-end lg:col-span-1">
                      <Button onClick={saveProfile} disabled={savingProfile} className="h-10 w-full gap-1.5 sm:w-auto">
                        <Save className="h-4 w-4" />
                        {savingProfile ? "保存中..." : "保存资料"}
                      </Button>
                    </div>
                  </div>
                  {canSetAssistant ? (
                    <p className="mt-2 text-xs text-warning-text">
                      更换 MR 助理后，尚未完成助理会签的 MR 会立即转给新助理并重新发送邮件。
                    </p>
                  ) : null}
                </section>

                {/* 区块 1.5：外观与主题（现状白 / 冷灰 + 跟随系统 / 浅色 / 深色曜紫冷石） */}
                <section className="px-4 py-4 sm:px-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">外观与主题</h3>
                    <span className="text-xs text-muted-foreground">
                      实时生效并保存至当前浏览器，刷新无闪烁
                    </span>
                  </div>

                  <div className="mt-3 grid gap-3 lg:grid-cols-2">
                    {/* 外观模式：跟随系统 / 浅色 / 深色 */}
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">外观模式</Label>
                      <div
                        role="radiogroup"
                        aria-label="外观模式"
                        className="grid grid-cols-3 rounded-lg border border-border bg-muted/40 p-1"
                      >
                        {(
                          [
                            { key: "system", label: "跟随系统", Icon: Monitor },
                            { key: "light", label: "浅色", Icon: Sun },
                            { key: "dark", label: "深色", Icon: Moon },
                          ] as const
                        ).map(({ key, label, Icon }) => {
                          const selected = appearance === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setAppearance(key)}
                              className={`flex h-9 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors ${
                                selected
                                  ? "bg-card text-primary shadow-xs ring-1 ring-border"
                                  : "text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              <Icon className="h-3.5 w-3.5 shrink-0" />
                              <span>{label}</span>
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        深色模式使用「曜紫冷石」暗色主题；跟随系统时自动响应操作系统深浅切换。
                      </p>
                    </div>

                    {/* 浅色配色：现状白 / 冷灰（Kimi） */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <Label className="text-xs text-muted-foreground">浅色配色</Label>
                        {resolvedAppearance === "dark" ? (
                          <span className="text-[11px] text-muted-foreground">当前为深色，切回浅色时生效</span>
                        ) : null}
                      </div>
                      <div
                        role="radiogroup"
                        aria-label="浅色配色"
                        className="grid grid-cols-2 gap-2"
                      >
                        {(
                          [
                            {
                              key: "classic",
                              label: "现状白",
                              desc: "纯白极简",
                              bg: "#ffffff",
                              sidebar: "#fafafa",
                              card: "#ffffff",
                              border: "#e5e5e5",
                            },
                            {
                              key: "cool",
                              label: "冷灰",
                              desc: "冷灰画布 + 白卡",
                              bg: "#f6f7f9",
                              sidebar: "#fafbfc",
                              card: "#ffffff",
                              border: "#e5e7eb",
                            },
                          ] as const
                        ).map((item) => {
                          const selected = lightTheme === item.key;
                          return (
                            <button
                              key={item.key}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setLightTheme(item.key)}
                              className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                                selected
                                  ? "border-primary bg-primary/5 ring-1 ring-primary/25"
                                  : "border-border bg-card hover:bg-muted/40"
                              }`}
                            >
                              {/* 迷你主题色卡（静态示意图） */}
                              <span
                                aria-hidden="true"
                                className="flex h-7 w-9 shrink-0 overflow-hidden rounded border"
                                style={{ backgroundColor: item.bg, borderColor: item.border }}
                              >
                                <span className="h-full w-3 border-r" style={{ backgroundColor: item.sidebar, borderColor: item.border }} />
                                <span className="flex flex-1 items-center justify-center p-1">
                                  <span className="h-full w-full rounded-[2px] border" style={{ backgroundColor: item.card, borderColor: item.border }} />
                                </span>
                              </span>
                              <span className="min-w-0">
                                <span className="block text-xs font-semibold text-foreground">{item.label}</span>
                                <span className="block truncate text-[11px] text-muted-foreground">{item.desc}</span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                {/* 区块 2：桌面端双列分栏（左：修改密码 + 通行密钥；右：手写签名），手机/平板自然纵向分割 */}
                <div className={`divide-y divide-border/80 ${canMaintainEngineerSignature ? "lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:divide-x lg:divide-y-0" : ""}`}>
                  {/* 左侧（或全宽）：安全设置（修改密码 + 通行密钥） */}
                  <div className="divide-y divide-border/80">
                    {/* 修改密码 */}
                    <section className="px-4 py-4 sm:px-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-baseline gap-2">
                          <h3 className="text-sm font-semibold text-foreground">修改密码</h3>
                          <span className="text-xs text-muted-foreground">修改成功后需重新登录</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {passwordRuleState.map((rule) => (
                            <span
                              key={rule.label}
                              className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                rule.passed
                                  ? "bg-success-soft text-success-text"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {rule.passed ? "✓ " : ""}{rule.label}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className={`mt-3 grid gap-2.5 sm:grid-cols-3 ${canMaintainEngineerSignature ? "" : "lg:grid-cols-[1fr_1fr_1fr_auto] lg:items-end"}`}>
                        <div className="space-y-1">
                          <Label className="text-xs">当前密码</Label>
                          <Input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} className="h-10" />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">新密码</Label>
                          <Input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className="h-10" />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">确认新密码</Label>
                          <Input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className="h-10" />
                        </div>
                        <div className={`sm:col-span-3 sm:flex sm:justify-end ${canMaintainEngineerSignature ? "" : "lg:col-span-1"}`}>
                          <Button variant="outline" onClick={savePassword} disabled={savingPassword} className="h-10 w-full gap-1.5 sm:w-auto">
                            <KeyRound className="h-4 w-4" />
                            {savingPassword ? "修改中..." : "修改密码"}
                          </Button>
                        </div>
                      </div>
                    </section>

                    {/* 通行密钥：表格式分组列表 */}
                    {passkeySupported ? (
                      <section className="px-4 py-4 sm:px-6">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="text-sm font-semibold text-foreground">通行密钥</h3>
                              <span className="text-xs text-muted-foreground">已登记 {passkeys.length} 台</span>
                              <button
                                type="button"
                                className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline"
                                onClick={() => setShowPasskeyGuide((prev) => !prev)}
                              >
                                {showPasskeyGuide ? "收起说明" : "使用说明"}
                                {showPasskeyGuide ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                              </button>
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">支持 Face ID / Touch ID / 指纹 / PIN 免密码登录。</p>
                          </div>
                          <Button variant="outline" size="sm" onClick={registerThisDevice} disabled={passkeyBusy} className="h-9 w-full gap-1.5 sm:w-auto">
                            {passkeyBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Fingerprint className="h-3.5 w-3.5" />}
                            {passkeyBusy ? "登记中..." : "登记本设备"}
                          </Button>
                        </div>

                        {showPasskeyGuide ? (
                          <div className="mt-2.5 border-l-2 border-primary/40 bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground">
                            <p>① 登记：在常用设备上点「登记本设备」，按系统提示完成验证。</p>
                            <p>② 本机登录：登录页输入邮箱点「继续」，直接唤起指纹/人脸/PIN 验证。</p>
                            <p>③ 未登记电脑：扫码刷脸即可登录（需开启蓝牙）。</p>
                          </div>
                        ) : null}

                        {passkeys.length ? (
                          <div className="mt-3 divide-y border-y">
                            {passkeys.map((item) => (
                              <div key={item.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                                {renamingPasskeyId === item.id ? (
                                  <div className="flex w-full items-center gap-1.5">
                                    <Fingerprint className="h-4 w-4 shrink-0 text-primary" />
                                    <Input
                                      value={passkeyRenameValue}
                                      onChange={(event) => setPasskeyRenameValue(event.target.value)}
                                      className="h-9 flex-1"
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
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                      <Fingerprint className="h-4 w-4 shrink-0 text-primary" />
                                      <div className="min-w-0 flex-1">
                                        <div title={item.deviceName} className="truncate text-sm font-medium text-foreground">
                                          {item.deviceName}
                                        </div>
                                        <div className="text-[11px] tabular-nums text-muted-foreground">
                                          登记 {formatDateTime(item.createdAt) || "-"}
                                          {item.lastUsedAt ? ` · 最近 ${formatDateTime(item.lastUsedAt)}` : ""}
                                        </div>
                                      </div>
                                    </div>
                                    <div className="flex shrink-0 items-center justify-end gap-1">
                                      <Button size="sm" variant="ghost" className="h-8 gap-1 px-2 text-xs" disabled={passkeyBusy} onClick={() => { setRenamingPasskeyId(item.id); setPasskeyRenameValue(item.deviceName); }}>
                                        <Pencil className="h-3.5 w-3.5" /> 改名
                                      </Button>
                                      {confirmDeletePasskeyId === item.id ? (
                                        <>
                                          <Button size="sm" variant="destructive" className="h-8 px-2.5 text-xs" disabled={passkeyBusy} onClick={() => deletePasskey(item.id)}>
                                            确认删除
                                          </Button>
                                          <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" disabled={passkeyBusy} onClick={() => setConfirmDeletePasskeyId(null)}>
                                            取消
                                          </Button>
                                        </>
                                      ) : (
                                        <Button size="sm" variant="ghost" className="h-8 gap-1 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={passkeyBusy} onClick={() => setConfirmDeletePasskeyId(item.id)}>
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
                          <div className="mt-2.5 border-y py-3 text-xs text-muted-foreground">尚未登记任何设备。</div>
                        )}
                      </section>
                    ) : null}
                  </div>

                  {/* 右侧（桌面端与密码/密钥并排）：手写签名 */}
                  {canMaintainEngineerSignature ? (
                    <section className="px-4 py-4 sm:px-6">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-foreground">手写签名</h3>
                          {engineerSignature ? (
                            <Badge variant="success" className="h-5 gap-1 px-1.5 text-[10px]"><CheckCircle2 className="h-3 w-3" />已填写</Badge>
                          ) : (
                            <Badge variant="warning" className="h-5 px-1.5 text-[10px]">未维护</Badge>
                          )}
                        </div>
                        <div className="flex w-full items-center gap-2 sm:w-auto">
                          <Button variant="outline" size="sm" className="h-9 flex-1 gap-1.5 sm:flex-none" onClick={generateSignatureLink} disabled={generatingLink}>
                            <QrCode className="h-3.5 w-3.5" />
                            {generatingLink ? "生成中..." : "扫码签名"}
                          </Button>
                          <Button size="sm" className="h-9 flex-1 gap-1.5 sm:flex-none" onClick={saveEngineerSignature} disabled={savingSignature}>
                            <Save className="h-3.5 w-3.5" />
                            {savingSignature ? "保存中..." : "保存签名"}
                          </Button>
                        </div>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">用于需要本人签署的业务记录，可直接手写或用手机扫码签写。</p>
                      <div className="mt-2.5">
                        <SignatureCapture value={engineerSignature} onChange={setEngineerSignature} />
                      </div>
                    </section>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* ==================== 分区 2：API 令牌（高密度单屏：表单 + 表格/分组列表） ==================== */}
            {activeTab === "tokens" ? (
              <div className="divide-y divide-slate-200/80">
                {/* 精简配套 AI 技能包顶条 */}
                <div className="flex flex-wrap items-center justify-between gap-2 bg-sky-50/60 px-4 py-2.5 sm:px-6">
                  <div className="flex min-w-0 items-center gap-2 text-xs">
                    <Package className="h-4 w-4 shrink-0 text-sky-700" />
                    <span className="font-semibold text-sky-950">配套 AI 技能包</span>
                    <span className="hidden text-sky-800/80 sm:inline">（推荐用设备码授权：运行 setup 点链接一键批准，无需在聊天里贴令牌明文）</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button asChild size="sm" variant="outline" className="h-8 gap-1 border-info-border bg-card px-2.5 text-xs text-info-text hover:bg-info-soft">
                      <a href="/api/v1/skill/download" download>
                        <Download className="h-3.5 w-3.5" />
                        下载技能包
                      </a>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-8 px-2 text-xs text-sky-800 hover:bg-sky-100/80 hover:text-sky-950"
                      onClick={() => switchTab("skill")}
                    >
                      安装说明
                    </Button>
                  </div>
                </div>

                {/* 新生成令牌一次性明文提示条 */}
                {createdTokenPlain ? (
                  <div className="bg-amber-50/90 px-4 py-3 sm:px-6">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-amber-900">新令牌仅显示这一次，请立即复制保存（关闭或刷新后不可再看）</p>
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
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                      <Input value={createdTokenPlain} readOnly className="h-9 bg-card font-mono text-xs" />
                      <Button size="sm" className="h-9 shrink-0 gap-1.5 sm:w-auto" onClick={copyCreatedToken}>
                        <Copy className="h-3.5 w-3.5" />
                        复制令牌
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* 区块 0：设备授权（推荐，PR #268 OAuth device-flow 批准入口，高密度单行） */}
                <section className="px-4 py-3 sm:px-6">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <h3 className="text-sm font-semibold text-foreground">设备授权</h3>
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">推荐</span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        AI 工具发起授权请求后输入短码批准，令牌不经过聊天窗口，比手动复制更安全。
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Input
                        id="device-auth-code"
                        aria-label="设备授权短码"
                        value={deviceAuthCode}
                        onChange={(event) => setDeviceAuthCode(event.target.value.toUpperCase())}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !deviceAuthBusy) {
                            event.preventDefault();
                            loadDeviceAuthInfo();
                          }
                        }}
                        placeholder="短码 如 A3B7K9M2"
                        maxLength={8}
                        className="h-9 w-full font-mono text-xs uppercase tracking-wider sm:w-40"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 shrink-0 px-3 text-xs"
                        onClick={() => void loadDeviceAuthInfo()}
                        disabled={deviceAuthBusy}
                      >
                        {deviceAuthBusy ? "查询中..." : "查询授权请求"}
                      </Button>
                    </div>
                  </div>

                  {deviceAuthInfo ? (
                    <div className="mt-2.5 border-l-2 border-sky-500 bg-sky-50/70 px-3.5 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-sky-900">授权请求信息（短码 {deviceAuthInfo.userCode}）</span>
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            deviceAuthInfo.status === "pending"
                              ? "bg-amber-100 text-amber-800"
                              : deviceAuthInfo.status === "approved" || deviceAuthInfo.status === "consumed"
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-muted text-muted-foreground"
                          }`}>
                            {deviceAuthInfo.status === "pending"
                              ? "待批准"
                              : deviceAuthInfo.status === "approved" || deviceAuthInfo.status === "consumed"
                                ? "已批准"
                                : deviceAuthInfo.status === "rejected"
                                  ? "已拒绝"
                                  : "已过期"}
                          </span>
                        </div>
                        <span className="text-[11px] tabular-nums text-sky-800/80">
                          有效期至 {formatDateTime(deviceAuthInfo.expiresAt) || "-"}
                        </span>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
                        <div className="min-w-0">
                          <dt className="text-[11px] text-muted-foreground">工具</dt>
                          <dd className="truncate font-medium text-foreground">{deviceAuthInfo.clientName}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[11px] text-muted-foreground">IP</dt>
                          <dd className="truncate font-mono text-[11px] text-foreground">{deviceAuthInfo.clientIp || "-"}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[11px] text-muted-foreground">发起时间</dt>
                          <dd className="truncate tabular-nums text-foreground">{formatDateTime(deviceAuthInfo.createdAt) || "-"}</dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[11px] text-muted-foreground">过期时间</dt>
                          <dd className="truncate tabular-nums text-foreground">{formatDateTime(deviceAuthInfo.expiresAt) || "-"}</dd>
                        </div>
                      </dl>

                      {deviceAuthInfo.status === "pending" ? (
                        <div className="mt-2.5 space-y-2 border-t border-sky-200/70 pt-2.5">
                          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                              <div className="flex flex-wrap items-center gap-2.5">
                                <span className="text-xs font-medium text-foreground/85">令牌档位：</span>
                                {(["readonly", "edit", "full"] as const).map((preset) => (
                                  <label key={preset} className="flex min-h-8 cursor-pointer items-center gap-1.5 text-xs text-foreground">
                                    <input
                                      type="radio"
                                      name="device-auth-preset"
                                      className="h-3.5 w-3.5 accent-primary"
                                      checked={deviceAuthPreset === preset}
                                      onChange={() => setDeviceAuthPreset(preset)}
                                    />
                                    <span>{API_TOKEN_PRESETS[preset].label}</span>
                                  </label>
                                ))}
                              </div>
                              <div className="flex items-center gap-2">
                                <Label htmlFor="device-auth-ttl" className="shrink-0 text-xs font-medium text-foreground/85">有效期：</Label>
                                <Select value={deviceAuthTtlDays} onValueChange={setDeviceAuthTtlDays}>
                                  <SelectTrigger id="device-auth-ttl" className="h-8 w-[140px] bg-card text-xs">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="30">30 天</SelectItem>
                                    <SelectItem value="90">90 天（默认）</SelectItem>
                                    <SelectItem value="365">365 天</SelectItem>
                                    <SelectItem value="never">长期（永不过期）</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              <Button size="sm" className="h-9 flex-1 sm:flex-none" onClick={() => approveDeviceAuth("approve")} disabled={deviceAuthBusy}>
                                批准授权
                              </Button>
                              <Button size="sm" variant="outline" className="h-9 flex-1 bg-card sm:flex-none" onClick={() => approveDeviceAuth("reject")} disabled={deviceAuthBusy}>
                                拒绝
                              </Button>
                            </div>
                          </div>
                          {deviceAuthTtlDays === "never" ? (
                            <p className="text-[11px] text-amber-800">
                              提示：「长期」令牌不会自动过期，仅建议在受信任设备使用，后续可随时在下方列表一键吊销。
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="mt-2 border-t border-sky-200/70 pt-2 text-xs text-muted-foreground">
                          该授权请求当前状态为「{deviceAuthInfo.status === "approved" || deviceAuthInfo.status === "consumed" ? "已批准" : deviceAuthInfo.status === "rejected" ? "已拒绝" : "已过期"}」，如需重新授权请在 AI 工具重新运行 setup。
                        </p>
                      )}
                    </div>
                  ) : null}
                </section>

                {/* 区块 A：签发新令牌（扁平紧凑表单 + 分段三档权限条） */}
                <section className="px-4 py-3.5 sm:px-6">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">签发新令牌</h3>
                    <span className="text-xs text-muted-foreground">给 AI 助手代查数据、存草稿、请假使用；权限不超过本人，可随时吊销</span>
                  </div>

                  {/* 第一行：名称 + 有效期 */}
                  <div className="mt-2.5 grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_164px]">
                    <div className="space-y-1">
                      <Label htmlFor="api-token-name" className="text-xs">令牌名称</Label>
                      <Input
                        id="api-token-name"
                        value={newTokenName}
                        onChange={(event) => setNewTokenName(event.target.value)}
                        placeholder="例如：Muse 助手、手机工作台"
                        maxLength={128}
                        className="h-10"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="api-token-ttl" className="text-xs">有效期</Label>
                      <Select value={newTokenTtlDays} onValueChange={setNewTokenTtlDays}>
                        <SelectTrigger id="api-token-ttl" className="h-10 w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="30">30 天</SelectItem>
                          <SelectItem value="90">90 天（推荐）</SelectItem>
                          <SelectItem value="180">180 天</SelectItem>
                          <SelectItem value="365">365 天</SelectItem>
                          <SelectItem value="never">长期（永不过期）</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {/* 第二行：扁平三档权限分段条（非卡片堆叠，一屏尽览） */}
                  <div className="mt-2.5">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <Label className="text-xs">权限档位</Label>
                      {newTokenPreset === "custom" ? (
                        <span className="text-[11px] font-medium text-primary">当前：自定义（已选 {newTokenScopes.length} 项）</span>
                      ) : null}
                    </div>
                    <div
                      role="radiogroup"
                      aria-label="API 令牌权限档位"
                      className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card sm:grid-cols-3 sm:divide-x sm:divide-y-0"
                    >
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
                            className={`flex min-h-[52px] flex-col justify-start px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/50 ${
                              selected
                                ? "bg-primary/[0.06]"
                                : "bg-card hover:bg-muted/40"
                            }`}
                          >
                            <div className="flex w-full items-center justify-between gap-1.5">
                              <span className="flex items-center gap-2">
                                <span className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                                  selected ? "border-primary bg-primary" : "border-border bg-card"
                                }`}>
                                  {selected ? <span className="h-1.5 w-1.5 rounded-full bg-primary-foreground" /> : null}
                                </span>
                                <span className={`text-xs font-semibold sm:text-sm ${selected ? "text-primary" : "text-foreground"}`}>
                                  {config.shortLabel}
                                </span>
                              </span>
                              {config.recommended ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">推荐</span>
                              ) : null}
                            </div>
                            <p className="mt-1 pl-5.5 text-[11px] leading-4 text-muted-foreground">
                              {config.description}
                              {config.caution ? <span className="text-amber-700">（{config.caution}）</span> : null}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 第三行：高级细权限展开 + 安全提示 + 生成按钮（同行对齐，省去冗余空白） */}
                  <div className="mt-2.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <button
                        type="button"
                        className="inline-flex h-8 items-center gap-1 text-xs font-medium text-slate-600 transition-colors hover:text-foreground"
                        onClick={() => setShowAdvancedScopes((prev) => !prev)}
                      >
                        {showAdvancedScopes ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        {showAdvancedScopes ? "收起细权限" : `高级选项：逐项勾选细权限（已选 ${newTokenScopes.length} 项）`}
                      </button>
                      <span className="text-[11px] text-muted-foreground">建议选有限期，勿选「永不过期」</span>
                    </div>
                    <Button onClick={createApiToken} disabled={apiTokenBusy} className="h-10 w-full shrink-0 gap-1.5 px-5 sm:w-auto">
                      {apiTokenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                      {apiTokenBusy ? "生成中..." : "生成令牌"}
                    </Button>
                  </div>

                  {/* 折叠的细权限勾选清单：高密度 2/3 列平铺 */}
                  {showAdvancedScopes ? (
                    <div className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1 border-t border-slate-200/80 pt-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {Object.entries(API_TOKEN_SCOPE_LABELS).map(([scope, label]) => {
                        const checked = newTokenScopes.includes(scope);
                        return (
                          <label
                            key={scope}
                            className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-xs text-foreground/85 hover:bg-muted/50"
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
                </section>

                {/* 区块 B：已签发令牌（平板/桌面用高密度表格，手机用扁平分割行列表） */}
                <section className="px-4 py-3.5 sm:px-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">已签发令牌</h3>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">有效 {activeTokenCount}</span>
                    </div>
                    {inactiveTokenCount > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-xs text-muted-foreground"
                        onClick={() => setShowInactiveTokens((prev) => !prev)}
                      >
                        {showInactiveTokens ? "隐藏已失效" : `查看已失效（${inactiveTokenCount}）`}
                      </Button>
                    ) : null}
                  </div>

                  {visibleTokens.length ? (
                    <>
                      {/* 平板/桌面端：紧凑数据表格，一屏可看多行 */}
                      <div className="hidden overflow-x-auto border-y border-slate-200 sm:block">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-border bg-table-header text-[11px] font-medium text-muted-foreground">
                              <th className="py-2 pl-2.5 pr-3 font-medium">名称 / 前缀</th>
                              <th className="px-3 py-2 font-medium">档位与权限</th>
                              <th className="hidden px-3 py-2 font-medium lg:table-cell">状态</th>
                              <th className="px-3 py-2 font-medium">有效期 / 创建</th>
                              <th className="py-2 pl-3 pr-2.5 text-right font-medium">操作</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {visibleTokens.map((item) => {
                              const isActive = item.status === "active";
                              const itemPreset = scopesToPreset(item.scopes);
                              const scopeText = item.scopes.map((scope) => API_TOKEN_SCOPE_LABELS[scope] || scope).join(" · ");
                              return (
                                <tr
                                  key={item.id}
                                  className={`transition-colors hover:bg-table-row-hover ${isActive ? "" : "opacity-60"}`}
                                >
                                  <td className="max-w-[200px] py-2.5 pl-2.5 pr-3 align-top">
                                    <div className="flex items-center gap-1.5">
                                      <span title={item.name} className="truncate font-semibold text-foreground">
                                        {item.name}
                                      </span>
                                      <span className={`inline-flex shrink-0 items-center gap-1 text-[10px] font-medium lg:hidden ${
                                        isActive ? "text-emerald-700" : "text-slate-500"
                                      }`}>
                                        <span className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-success" : "bg-muted-foreground"}`} />
                                        {isActive ? "正常" : item.status === "expired" ? "已过期" : "已吊销"}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                                      {item.tokenPrefix}…
                                    </div>
                                  </td>
                                  <td className="px-3 py-2.5 align-top">
                                    <div className="flex flex-wrap items-baseline gap-1.5">
                                      <span className="inline-flex shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                        {presetLabel(itemPreset)}
                                      </span>
                                      <span className="text-[11px] leading-4 text-slate-600">{scopeText}</span>
                                    </div>
                                  </td>
                                  <td className="hidden whitespace-nowrap px-3 py-2.5 align-top lg:table-cell">
                                    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                                      isActive ? "text-emerald-700" : "text-slate-500"
                                    }`}>
                                      <span className={`h-1.5 w-1.5 rounded-full ${isActive ? "bg-success" : "bg-muted-foreground"}`} />
                                      {isActive ? "正常" : item.status === "expired" ? "已过期" : "已吊销"}
                                    </span>
                                  </td>
                                  <td className="whitespace-nowrap px-3 py-2.5 align-top text-[11px] tabular-nums text-muted-foreground">
                                    <div className="text-foreground/85">到期：{apiTokenExpiryLabel(item.expiresAt)}</div>
                                    <div className="mt-0.5">
                                      创建：{formatDateTime(item.createdAt) || "-"}
                                      {item.lastUsedAt ? ` · 用过 ${formatDateTime(item.lastUsedAt)}` : ""}
                                    </div>
                                  </td>
                                  <td className="whitespace-nowrap py-2.5 pl-3 pr-2.5 text-right align-top">
                                    {isActive ? (
                                      confirmRevokeTokenId === item.id ? (
                                        <div className="inline-flex items-center gap-1">
                                          <Button size="sm" variant="destructive" className="h-7 px-2 text-xs" disabled={apiTokenBusy} onClick={() => revokeApiToken(item.id)}>
                                            确认吊销
                                          </Button>
                                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(null)}>
                                            取消
                                          </Button>
                                        </div>
                                      ) : (
                                        <Button size="sm" variant="ghost" className="h-8 gap-1 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(item.id)}>
                                          <Trash2 className="h-3.5 w-3.5" /> 吊销
                                        </Button>
                                      )
                                    ) : (
                                      <span className="text-[11px] text-slate-400">—</span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* 手机端（< sm）：高密度扁平分割列表，绝无卡片框体与横向溢出 */}
                      <div className="divide-y divide-slate-200/80 border-y border-slate-200 sm:hidden">
                        {visibleTokens.map((item) => {
                          const isActive = item.status === "active";
                          const itemPreset = scopesToPreset(item.scopes);
                          const scopeText = item.scopes.map((scope) => API_TOKEN_SCOPE_LABELS[scope] || scope).join(" · ");
                          return (
                            <div key={item.id} className={`py-2.5 ${isActive ? "" : "opacity-60"}`}>
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className={`h-2 w-2 shrink-0 rounded-full ${isActive ? "bg-success" : "bg-muted-foreground"}`} />
                                  <span title={item.name} className="truncate text-sm font-semibold text-foreground">
                                    {item.name}
                                  </span>
                                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                    {presetLabel(itemPreset)}
                                  </span>
                                </div>
                                {isActive ? (
                                  confirmRevokeTokenId === item.id ? (
                                    <div className="flex shrink-0 items-center gap-1">
                                      <Button size="sm" variant="destructive" className="h-8 px-2 text-xs" disabled={apiTokenBusy} onClick={() => revokeApiToken(item.id)}>
                                        确认
                                      </Button>
                                      <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(null)}>
                                        取消
                                      </Button>
                                    </div>
                                  ) : (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      className="h-9 shrink-0 gap-1 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                                      disabled={apiTokenBusy}
                                      onClick={() => setConfirmRevokeTokenId(item.id)}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      吊销
                                    </Button>
                                  )
                                ) : (
                                  <span className="shrink-0 text-[11px] text-slate-500">
                                    {item.status === "expired" ? "已过期" : "已吊销"}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
                                <span className="font-mono">{item.tokenPrefix}…</span>
                                <span>·</span>
                                <span>到期 {apiTokenExpiryLabel(item.expiresAt)}</span>
                                <span>·</span>
                                <span>创建 {formatDateTime(item.createdAt) || "-"}</span>
                              </div>
                              <p className="mt-1 text-xs leading-4 text-slate-600 break-words">
                                {scopeText}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="border-y py-5 text-center text-xs text-muted-foreground">
                      {apiTokens.length ? "当前没有有效令牌，可点击右上角查看已失效令牌或上方签发新令牌。" : "还没有生成过 API 令牌。"}
                    </div>
                  )}
                </section>
              </div>
            ) : null}

            {/* ==================== 分区 3：AI 技能包（扁平双列：步骤列表 + 安全规范表） ==================== */}
            {activeTab === "skill" ? (
              <div className="divide-y divide-slate-200/80">
                <section className="flex flex-col gap-3 bg-sky-50/50 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-foreground">OMS AI 技能包</h3>
                      <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-medium text-sky-800">官方配套</span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-slate-600">
                      适用于 Muse、WorkBuddy 等能运行脚本的 AI Agent。装上技能包后，口述即可查客户/设备、填工单草稿、提交或撤回假勤申请；推荐用「设备码授权」一键配置，不把令牌明文发进聊天。
                    </p>
                  </div>
                  <div className="grid shrink-0 grid-cols-2 gap-2 sm:flex">
                    <Button asChild className="h-10 gap-1.5 px-4">
                      <a href="/api/v1/skill/download" download>
                        <Download className="h-4 w-4" />
                        下载技能包
                      </a>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-10 gap-1.5 bg-card px-3.5"
                      onClick={() => switchTab("tokens")}
                    >
                      <KeyRound className="h-4 w-4" />
                      去设备授权 / 令牌
                    </Button>
                  </div>
                </section>

                <div className="divide-y divide-slate-200/80 lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
                  <section className="px-4 py-4 sm:px-6">
                    <h4 className="text-sm font-semibold text-foreground">快速安装（推荐设备码授权）</h4>
                    <ol className="mt-2.5 divide-y divide-slate-100 border-y border-slate-200/80">
                      {[
                        "点击上方「下载技能包」保存 zip，直接把 zip 丢给你的 AI Agent（如 Muse、WorkBuddy 等能跑脚本的 Agent）；",
                        "上传或导入技能包时若触发平台安全检查，核对为本站下载的官方包后手动点确认放行；",
                        "让 AI 解压安装并运行 setup（默认已内置正式服地址 https://oms.starkgrp.com，无需手动填地址），AI 会打印带短码的直达授权链接；",
                        "点开批准链接（未登录会先跳登录），网页自动预填并查出授权请求，选好档位一键批准即可（全程不贴令牌明文）；",
                        "批准后 AI 自动取回令牌写入 ~/.oms-skill.env（权限 600）并完成自检；后续有新版会自动提醒升级。",
                      ].map((step, index) => (
                        <li key={step} className="flex items-start gap-2.5 py-2.5 text-xs leading-5 text-foreground/85">
                          <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                            {index + 1}
                          </span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                  </section>

                  <section className="px-4 py-4 sm:px-6">
                    <div className="flex items-center gap-1.5">
                      <ShieldCheck className="h-4 w-4 text-amber-700" />
                      <h4 className="text-sm font-semibold text-foreground">适用范围与安全边界</h4>
                    </div>
                    <dl className="mt-2.5 divide-y divide-slate-100 border-y border-slate-200/80 text-xs">
                      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 py-2">
                        <dt className="font-medium text-slate-500">适用 Agent</dt>
                        <dd className="text-foreground/85">
                          适用于 Muse、WorkBuddy 等支持解压与执行脚本的 AI Agent，把 zip 交给它按包内说明安装即可。
                        </dd>
                      </div>
                      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 py-2">
                        <dt className="font-medium text-slate-500">安全检查</dt>
                        <dd className="text-foreground/85">上传技能包 zip 若遇安全扫描提示，确认来源为本系统下载后手动确认放行即可。</dd>
                      </div>
                      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 py-2">
                        <dt className="font-medium text-slate-500">授权方式</dt>
                        <dd className="text-foreground/85">首选设备码链接一键批准（明文不进聊天）；手动签发令牌仅作备选，切勿发到群聊。</dd>
                      </div>
                      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 py-2">
                        <dt className="font-medium text-slate-500">权限红线</dt>
                        <dd className="text-amber-800">受限于本人角色与所选档位，永远不支持直接提交正式工单、审批假勤或删除客户/设备。</dd>
                      </div>
                      <div className="grid grid-cols-[84px_minmax(0,1fr)] gap-2 py-2">
                        <dt className="font-medium text-slate-500">随时吊销</dt>
                        <dd className="text-foreground/85">可在「API 令牌」列表中一键吊销任意令牌，立即生效。</dd>
                      </div>
                    </dl>
                  </section>
                </div>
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
              <Input value={signatureLink} readOnly className="bg-muted/50 text-xs" />
              <Button variant="outline" className="shrink-0 gap-1.5" onClick={copySignatureLink}>
                <Copy className="h-4 w-4" />
                复制
              </Button>
            </div>
            {qrDataUrl ? (
              // theme-allow: QR 码需要纯白留白区确保深色模式下扫码可用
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
