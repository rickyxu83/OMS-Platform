import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, CheckCircle2, Copy, Download, Fingerprint, KeyRound, Link2, Loader2, LogOut, Pencil, QrCode, Save, Settings, Trash2, X } from "lucide-react";
import QRCode from "qrcode";
import { startRegistration } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { SignatureCapture } from "@/components/SignatureCapture";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/services/api";
import { getPreferredWorkspace, setPreferredWorkspace, workspaceLabel } from "@/config/app";
import { formatDateTime } from "@/lib/format";
import { toast } from "sonner";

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
  const [newTokenPreset, setNewTokenPreset] = useState<'readonly' | 'edit' | 'full' | 'custom'>('edit');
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
  const [deviceAuthBusy, setDeviceAuthBusy] = useState(false);

  async function loadDeviceAuthInfo() {
    const code = deviceAuthCode.trim().toUpperCase();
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
    setDeviceAuthBusy(true);
    try {
      await api.post("/device-auth/approve", { userCode: deviceAuthCode.trim().toUpperCase(), action, preset: deviceAuthPreset });
      toast.success(action === 'approve' ? "已批准" : "已拒绝");
      setDeviceAuthInfo(null);
      setDeviceAuthCode("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setDeviceAuthBusy(false);
    }
  }

  const API_TOKEN_PRESETS = {
    readonly: {
      label: "只读",
      scopes: ["orders:read-submitted", "attendance:read"],
      description: "查已提交工单、查假勤申请",
    },
    edit: {
      label: "编辑（推荐）",
      scopes: ["orders:read-submitted", "attendance:read", "orders:draft", "attendance:create", "attendance:withdraw", "devices:create", "devices:update"],
      description: "只读 + 保存草稿 + 假勤申请 + 撤回未审批假勤 + 新增/编辑设备",
    },
    full: {
      label: "完全",
      scopes: ["orders:read", "orders:draft", "orders:delete-draft", "orders:read-submitted", "attendance:create", "attendance:read", "attendance:withdraw", "devices:create", "devices:update"],
      description: "编辑 + 删自己草稿（及其余现有细 scope 全开）；仍不含提交工单、审批假勤、删除设备/客户——这些永远不给令牌",
    },
  } as const;

  function presetToScopes(preset: 'readonly' | 'edit' | 'full'): string[] {
    return [...API_TOKEN_PRESETS[preset].scopes];
  }

  function scopesToPreset(scopes: string[]): 'readonly' | 'edit' | 'full' | 'custom' {
    const sorted = [...scopes].sort().join(',');
    for (const preset of ['readonly', 'edit', 'full'] as const) {
      if ([...API_TOKEN_PRESETS[preset].scopes].sort().join(',') === sorted) return preset;
    }
    return 'custom';
  }

  function presetLabel(preset: 'readonly' | 'edit' | 'full' | 'custom') {
    return preset === 'custom' ? '自定义' : API_TOKEN_PRESETS[preset].label;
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="p-0 sm:max-w-[760px]">
        <DialogHeader className="border-b px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5 text-primary" />
            我的设置
          </DialogTitle>
        </DialogHeader>

        <div className="grid gap-0 md:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="border-b bg-slate-50/70 p-5 md:border-b-0 md:border-r">
            <div className="flex items-center gap-3 md:block md:text-center">
              <UserAvatar user={user} className="h-16 w-16" textClassName="text-2xl" />
              <div className="min-w-0 md:mt-3">
                <div title={displayName(user)} className="truncate text-base font-semibold">{displayName(user)}</div>
                <div className="mt-1 text-sm text-muted-foreground">{roleLabel || user?.role || "-"}</div>
                <div className="mt-2 flex flex-wrap gap-1 md:justify-center">
                  <Badge variant={user?.status === "active" ? "success" : "outline"}>
                    {user?.status === "active" ? "启用" : user?.status || "未知"}
                  </Badge>
                  {user?.loginAlias ? <Badge variant="outline">别名登录</Badge> : null}
                </div>
              </div>
            </div>

            <div className="mt-5 grid gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(event) => uploadAvatar(event.target.files?.[0])}
              />
              <Button variant="outline" className="justify-center gap-2" onClick={() => fileInputRef.current?.click()} disabled={savingAvatar}>
                <Camera className="h-4 w-4" />
                {savingAvatar ? "处理中..." : "上传头像"}
              </Button>
              {user?.hasAvatar ? (
                <Button variant="ghost" className="justify-center gap-2 text-destructive hover:text-destructive" onClick={removeAvatar} disabled={savingAvatar}>
                  <Trash2 className="h-4 w-4" />
                  删除头像
                </Button>
              ) : null}
            </div>
          </aside>

          <div className="max-h-[calc(100vh-9rem)] supports-[height:100dvh]:max-h-[calc(100dvh-9rem)] overflow-y-auto p-5">
            <section className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">个人资料</h3>
                <p className="text-xs text-muted-foreground">姓名和角色由管理员维护。</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>姓名</Label>
                  <Input value={displayName(user)} disabled />
                </div>
                <div className="space-y-1.5">
                  <Label>邮箱账号</Label>
                  <Input value={String(user?.email || user?.username || "")} disabled />
                </div>
                <div className="space-y-1.5">
                  <Label>手机号</Label>
                  <Input value={String(user?.phone || "")} disabled />
                </div>
                <div className="space-y-1.5">
                  <Label>最近登录</Label>
                  <Input value={String(user?.lastLoginAt || "-")} disabled />
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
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
                <div className="space-y-1.5 rounded-lg border bg-amber-50/60 p-3">
                  <Label>MR 对应助理</Label>
                  <Select value={assistantUserId} onValueChange={setAssistantUserId}>
                    <SelectTrigger><SelectValue placeholder="请选择负责你的 MR 助理" /></SelectTrigger>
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
                <Button onClick={saveProfile} disabled={savingProfile}>
                  <Save className="h-4 w-4" />
                  {savingProfile ? "保存中..." : "保存资料"}
                </Button>
              </div>
            </section>

            {canMaintainEngineerSignature ? (
              <>
                <Separator className="my-5" />
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold">手写签名</h3>
                      <p className="text-xs text-muted-foreground">用于系统中需要本人签署的记录，可在此手写、更新或清除。</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {engineerSignature ? (
                        <Badge variant="success"><CheckCircle2 className="h-3 w-3" />已填写</Badge>
                      ) : (
                        <Badge variant="warning">未维护</Badge>
                      )}
                      <Button variant="outline" size="sm" className="gap-1.5" onClick={generateSignatureLink} disabled={generatingLink}>
                        <QrCode className="h-4 w-4" />
                        {generatingLink ? "生成中..." : "手机签名"}
                      </Button>
                    </div>
                  </div>
                  <SignatureCapture value={engineerSignature} onChange={setEngineerSignature} />
                  <div className="flex justify-end">
                    <Button onClick={saveEngineerSignature} disabled={savingSignature}>
                      <Save className="h-4 w-4" />
                      {savingSignature ? "保存中..." : "保存签名"}
                    </Button>
                  </div>
                </section>
              </>
            ) : null}

            <Separator className="my-5" />

            <section className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">修改密码</h3>
                <p className="text-xs text-muted-foreground">修改成功后需要重新登录。</p>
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
                  <Badge key={rule.label} variant={rule.passed ? "success" : "outline"}>
                    {rule.label}
                  </Badge>
                ))}
              </div>
              <div className="flex justify-end">
                <Button variant="outline" onClick={savePassword} disabled={savingPassword}>
                  <KeyRound className="h-4 w-4" />
                  {savingPassword ? "修改中..." : "修改密码"}
                </Button>
              </div>
            </section>

            <Separator className="my-5" />

            {passkeySupported ? (
              <>
                <section className="space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold">通行密钥</h3>
                    <p className="text-xs text-muted-foreground">登记本设备后，登录页可直接使用 Face ID / Touch ID / 指纹 / 人脸验证，无需输密码。</p>
                  </div>
                  <div className="rounded-lg border bg-slate-50/60 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
                    <p><span className="font-medium text-foreground">使用说明</span></p>
                    <p>① 登记：在每台常用设备上点下方「登记本设备」，按提示完成验证各一次（手机、笔记本、台式机都可以）。</p>
                    <p>② 本机登录：输入邮箱点「继续」，已登记设备会直接弹出指纹/人脸/PIN 验证。</p>
                    <p>③ 未登记的电脑：屏幕出现二维码，用已登记的手机扫码、刷脸即可（需打开手机和电脑的蓝牙）。</p>
                    <p>支持方式：iPhone/iPad 的 Face ID、Mac 的 Touch ID 或开机密码、Windows 的 Hello（人脸/指纹/PIN 码）、安卓的指纹或人脸。</p>
                  </div>
                  {passkeys.length ? (
                    <div className="space-y-2">
                      {passkeys.map((item) => (
                        <div key={item.id} className="flex items-center gap-2 rounded-lg border bg-slate-50/60 px-3 py-2">
                          <Fingerprint className="h-4 w-4 shrink-0 text-primary" />
                          {renamingPasskeyId === item.id ? (
                            <>
                              <Input
                                value={passkeyRenameValue}
                                onChange={(event) => setPasskeyRenameValue(event.target.value)}
                                className="h-8 flex-1"
                                maxLength={64}
                                autoFocus
                              />
                              <Button size="sm" variant="outline" className="h-8 gap-1" disabled={passkeyBusy} onClick={() => savePasskeyRename(item.id)}>
                                <Check className="h-3.5 w-3.5" /> 保存
                              </Button>
                              <Button size="sm" variant="ghost" className="h-8" disabled={passkeyBusy} onClick={() => setRenamingPasskeyId(null)}>
                                <X className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          ) : (
                            <>
                              <div className="min-w-0 flex-1">
                                <div title={item.deviceName} className="truncate text-sm font-medium">{item.deviceName}</div>
                                <div className="text-xs text-muted-foreground">
                                  登记于 {formatDateTime(item.createdAt) || "-"}
                                  {item.lastUsedAt ? ` · 最近登录 ${formatDateTime(item.lastUsedAt)}` : ""}
                                </div>
                              </div>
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
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">尚未登记任何设备。</p>
                  )}
                  <div className="flex justify-end">
                    <Button variant="outline" onClick={registerThisDevice} disabled={passkeyBusy}>
                      {passkeyBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />}
                      {passkeyBusy ? "登记中..." : "登记本设备"}
                    </Button>
                  </div>
                </section>

                <Separator className="my-5" />
              </>
            ) : null}

            <section className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">设备授权（推荐）</h3>
                <p className="text-xs text-muted-foreground">AI 工具发起授权请求后，在这里输入短码批准。令牌不会发到聊天里，比直接贴令牌更安全。</p>
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                <div className="space-y-1.5">
                  <Label>短码</Label>
                  <Input value={deviceAuthCode} onChange={(event) => setDeviceAuthCode(event.target.value.toUpperCase())} placeholder="例如：A3B7K9M2" maxLength={8} />
                </div>
                <Button variant="outline" onClick={loadDeviceAuthInfo} disabled={deviceAuthBusy}>
                  {deviceAuthBusy ? "查询中..." : "查询授权请求"}
                </Button>
              </div>
              {deviceAuthInfo ? (
                <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2.5">
                  <p className="text-xs font-medium text-sky-800">授权请求信息</p>
                  <div className="text-xs text-muted-foreground space-y-0.5">
                    <div>工具：{deviceAuthInfo.clientName}</div>
                    <div>IP：{deviceAuthInfo.clientIp || "-"}</div>
                    <div>发起时间：{formatDateTime(deviceAuthInfo.createdAt) || "-"}</div>
                    <div>过期时间：{formatDateTime(deviceAuthInfo.expiresAt) || "-"}</div>
                  </div>
                  <div className="space-y-1.5">
                    <Label>令牌档位</Label>
                    <div className="flex gap-3">
                      {(['readonly', 'edit', 'full'] as const).map((preset) => (
                        <label key={preset} className="flex cursor-pointer items-center gap-1.5 text-xs">
                          <input
                            type="radio"
                            name="device-auth-preset"
                            checked={deviceAuthPreset === preset}
                            onChange={() => setDeviceAuthPreset(preset)}
                          />
                          {API_TOKEN_PRESETS[preset].label}
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => approveDeviceAuth('approve')} disabled={deviceAuthBusy}>
                      批准授权
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => approveDeviceAuth('reject')} disabled={deviceAuthBusy}>
                      拒绝
                    </Button>
                  </div>
                </div>
              ) : null}
              <p className="text-xs text-muted-foreground">提醒：令牌只显示这一次、不要发到群里或公开渠道。</p>
            </section>

            <section className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold">API 令牌</h3>
                <p className="text-xs text-muted-foreground">生成给 AI 助手（如 Muse）代你查数据、存草稿用的令牌。令牌权限不超过你本人的权限，可随时吊销。</p>
              </div>
              {apiTokens.length ? (
                <div className="space-y-2">
                  {(showInactiveTokens ? apiTokens : apiTokens.filter((item) => item.status === "active")).map((item) => (
                    <div key={item.id} className={`flex items-center gap-2 rounded-lg border px-3 py-2 ${item.status === "active" ? "bg-slate-50/60" : "bg-slate-50/30 opacity-60"}`}>
                      <KeyRound className="h-4 w-4 shrink-0 text-primary" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span title={item.name} className="truncate text-sm font-medium">{item.name}</span>
                          <Badge variant={item.status === "active" ? "success" : "outline"}>
                            {item.status === "active" ? "正常" : item.status === "expired" ? "已过期" : "已吊销"}
                          </Badge>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {item.tokenPrefix}… · {presetLabel(scopesToPreset(item.scopes))} · {item.scopes.map((scope) => API_TOKEN_SCOPE_LABELS[scope] || scope).join("、")}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          创建于 {formatDateTime(item.createdAt) || "-"} · 到期 {apiTokenExpiryLabel(item.expiresAt)}
                          {item.lastUsedAt ? ` · 最近使用 ${formatDateTime(item.lastUsedAt)}` : ""}
                        </div>
                      </div>
                      {item.status === "active" ? (
                        confirmRevokeTokenId === item.id ? (
                          <>
                            <Button size="sm" variant="destructive" className="h-8 gap-1" disabled={apiTokenBusy} onClick={() => revokeApiToken(item.id)}>
                              确认吊销
                            </Button>
                            <Button size="sm" variant="ghost" className="h-8" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(null)}>
                              取消
                            </Button>
                          </>
                        ) : (
                          <Button size="sm" variant="ghost" className="h-8 gap-1 text-destructive hover:text-destructive" disabled={apiTokenBusy} onClick={() => setConfirmRevokeTokenId(item.id)}>
                            <Trash2 className="h-3.5 w-3.5" /> 吊销
                          </Button>
                        )
                      ) : null}
                    </div>
                  ))}
                  {apiTokens.some((item) => item.status !== "active") ? (
                    <Button variant="ghost" size="sm" className="h-7 w-full text-xs text-muted-foreground" onClick={() => setShowInactiveTokens((prev) => !prev)}>
                      {showInactiveTokens
                        ? "收起已失效令牌"
                        : `展开已失效令牌（${apiTokens.filter((item) => item.status !== "active").length}）`}
                    </Button>
                  ) : null}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">还没有生成过令牌。</p>
              )}
              {createdTokenPlain ? (
                <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50/60 px-3 py-2.5">
                  <p className="text-xs font-medium text-amber-700">新令牌只显示这一次，请立即复制保存；关闭或刷新后无法再查看。</p>
                  <div className="flex items-center gap-2">
                    <Input value={createdTokenPlain} readOnly className="bg-white text-xs" />
                    <Button variant="outline" className="shrink-0 gap-1.5" onClick={copyCreatedToken}>
                      <Copy className="h-4 w-4" />
                      复制
                    </Button>
                  </div>
                </div>
              ) : null}
              {/* 技能包下载入口 + 使用提示（jian 2026-12-10 追加）：新人签发令牌时一并拿包 */}
              <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50/60 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-sky-800">技能包（给 AI 用的填单/请假助手）
                    <a href="/api/v1/skill/download" download className="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-sky-700 underline underline-offset-2 hover:text-sky-900">
                      <Download className="h-3.5 w-3.5" /> 下载最新技能包
                    </a>
                  </p>
                </div>
                <ol className="list-decimal space-y-0.5 pl-4 text-xs text-muted-foreground">
                  <li>下载技能包并解压；</li>
                  <li>把技能包和这枚令牌一起交给你的 AI，说一句「按包里的说明装一下」；</li>
                  <li>AI 会自动完成配置和自检，之后填工单、请假一句话即可；</li>
                  <li>提醒：令牌只显示这一次、不要发到群里或公开渠道；</li>
                  <li>后续技能包有新版时 AI 会提醒你升级，点一下即可。</li>
                </ol>
              </div>
              <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
                <div className="space-y-1.5">
                  <Label>名称</Label>
                  <Input value={newTokenName} onChange={(event) => setNewTokenName(event.target.value)} placeholder="例如：Muse 填单" maxLength={128} />
                </div>
                <div className="space-y-1.5">
                  <Label>权限范围</Label>
                  {/* 三档预设单选（jian 2026-12-14 拍板）：默认编辑；高级选项展开才逐项勾选细 scope */}
                  <div className="flex h-9 flex-col justify-center gap-1.5 sm:h-auto">
                    <div className="flex flex-col gap-1.5">
                      {(Object.entries(API_TOKEN_PRESETS) as Array<['readonly' | 'edit' | 'full', typeof API_TOKEN_PRESETS.readonly]>).map(([preset, config]) => (
                        <label key={preset} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs">
                          <input
                            type="radio"
                            name="token-preset"
                            checked={newTokenPreset === preset}
                            onChange={() => {
                              setNewTokenPreset(preset);
                              setNewTokenScopes(presetToScopes(preset));
                            }}
                          />
                          {config.label}
                          {preset === 'full' ? (
                            <span className="text-[11px] text-muted-foreground">（仍不含提交工单、审批假勤、删除设备/客户）</span>
                          ) : null}
                        </label>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="mt-1 text-left text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
                      onClick={() => setShowAdvancedScopes((prev) => !prev)}
                    >
                      {showAdvancedScopes ? '收起高级选项' : '高级选项（逐项勾选细 scope）'}
                    </button>
                    {showAdvancedScopes ? (
                      <div className="flex flex-col gap-1.5 border-t border-border/60 pt-1.5">
                        {Object.entries(API_TOKEN_SCOPE_LABELS).map(([scope, label]) => (
                          <label key={scope} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs">
                            <input
                              type="checkbox"
                              checked={newTokenScopes.includes(scope)}
                              onChange={(event) => {
                                setNewTokenPreset('custom');
                                setNewTokenScopes((prev) => event.target.checked
                                  ? [...prev, scope]
                                  : prev.filter((item) => item !== scope));
                              }}
                            />
                            {label}
                          </label>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label>有效期</Label>
                  <Select value={newTokenTtlDays} onValueChange={setNewTokenTtlDays}>
                    <SelectTrigger className="h-9 w-28"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">30 天</SelectItem>
                      <SelectItem value="90">90 天</SelectItem>
                      <SelectItem value="180">180 天</SelectItem>
                      <SelectItem value="365">365 天</SelectItem>
                      <SelectItem value="never">永不过期</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p className="text-xs text-muted-foreground">「永不过期」请谨慎使用：令牌泄露后长期有效，建议优先选择有限期并定期更换。</p>
              <div className="flex justify-end">
                <Button variant="outline" onClick={createApiToken} disabled={apiTokenBusy}>
                  {apiTokenBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                  {apiTokenBusy ? "生成中..." : "生成令牌"}
                </Button>
              </div>
            </section>

            <Separator className="my-5" />

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">账号备注</h3>
              <Textarea value={`角色：${roleLabel || user?.role || "-"}\n权限由管理员在“成员与角色”中维护。`} readOnly className="min-h-[76px] bg-slate-50 text-sm" />
              <div className="flex justify-end">
                <Button variant="ghost" onClick={() => {
                  logout();
                  window.location.replace(`${import.meta.env.BASE_URL}login`);
                }}>
                  <LogOut className="h-4 w-4" />
                  退出登录
                </Button>
              </div>
            </section>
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
