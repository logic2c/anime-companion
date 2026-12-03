/**
 * OpenAI 官方「Sign in with ChatGPT (Token Sharing / OSS)」OAuth 2.0 + PKCE 认证模块
 * - 动态客户端注册：首次使用 client_id=dynamic_agent_client，保存下发的 client_id
 * - 持久化 ext_agent_host_id
 * - 纯浏览器插件拦截 http://127.0.0.1:1455/auth/callback，无需启动本地服务器
 * - 自动刷新 access_token 并轮换 refresh_token
 */

const AUTH_STORAGE_KEY = "anime_companion_chatgpt_auth_v1";
const AUTHORIZE_ENDPOINT = "https://auth.openai.com/api/accounts/authorize";
const TOKEN_ENDPOINT = "https://auth.openai.com/api/accounts/oauth/token";
const MODELS_ENDPOINT = "https://api.openai.com/v1/models";
const REDIRECT_URI = "http://127.0.0.1:1455/auth/callback";
const RESOURCE_URI = "https://api.openai.com/v1";
const OAUTH_SCOPE =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const AGENT_NAME_HINT = "Anime Companion";

function base64UrlEncode(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomUrlSafeString(byteLen = 32) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

async function sha256Base64Url(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(hash));
}

function decodeJwtPayload(jwt) {
  try {
    const parts = String(jwt || "").split(".");
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
    const json = decodeURIComponent(
      atob(padded)
        .split("")
        .map((c) => "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2))
        .join("")
    );
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export async function getChatGptAuthState() {
  const stored = await chrome.storage.local.get(AUTH_STORAGE_KEY);
  const state = stored[AUTH_STORAGE_KEY] || {};
  if (!state.extAgentHostId) {
    state.extAgentHostId = `urn:uuid:${crypto.randomUUID()}`;
    await chrome.storage.local.set({ [AUTH_STORAGE_KEY]: state });
  }
  return state;
}

async function saveChatGptAuthState(nextState) {
  await chrome.storage.local.set({ [AUTH_STORAGE_KEY]: nextState });
  return nextState;
}

export async function signOutChatGpt() {
  const prev = await getChatGptAuthState();
  // 保留 extAgentHostId 和已签发 clientId，清除令牌，方便下次快速重登
  const cleared = {
    extAgentHostId: prev.extAgentHostId,
    clientId: prev.clientId || "",
    accessToken: "",
    refreshToken: "",
    idToken: "",
    expiresAt: 0,
    scope: "",
    userEmail: "",
    userName: ""
  };
  await saveChatGptAuthState(cleared);
  return cleared;
}

export async function getPublicAuthSummary() {
  const s = await getChatGptAuthState();
  const hasDirectScope = String(s.scope || "").includes("chatgpt.tokens.use.direct");
  return {
    signedIn: Boolean(s.accessToken || s.refreshToken),
    userEmail: s.userEmail || "",
    userName: s.userName || "",
    hasDirectScope,
    clientId: s.clientId || "",
    expiresAt: s.expiresAt || 0
  };
}

function waitForLoopbackCallback(tabId, expectedState, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
    };

    const finish = (err, payload) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(payload);
    };

    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId !== tabId) return;
      const urlStr = changeInfo.url || tab?.url || "";
      if (!urlStr.startsWith(REDIRECT_URI)) return;

      try {
        const parsed = new URL(urlStr);
        const error = parsed.searchParams.get("error");
        const errorDesc = parsed.searchParams.get("error_description");
        const code = parsed.searchParams.get("code");
        const state = parsed.searchParams.get("state");
        const issuedClientId =
          parsed.searchParams.get("client_id") ||
          parsed.searchParams.get("issued_client_id") ||
          "";

        chrome.tabs.remove(tabId).catch(() => {});

        if (error) {
          finish(new Error(`ChatGPT 授权被取消或失败：${errorDesc || error}`));
          return;
        }
        if (state !== expectedState) {
          finish(new Error("OAuth state 校验失败，请重试登录。"));
          return;
        }
        if (!code) {
          finish(new Error("回调中未收到授权码（code）。"));
          return;
        }
        finish(null, { code, issuedClientId });
      } catch (e) {
        finish(e);
      }
    };

    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId) {
        finish(new Error("登录窗口已关闭，未完成授权。"));
      }
    };

    const timer = setTimeout(() => {
      finish(new Error("登录超时（3 分钟），请重新点击登录。"));
    }, timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

export async function signInWithChatGpt() {
  const prev = await getChatGptAuthState();
  const codeVerifier = randomUrlSafeString(48);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const oauthState = randomUrlSafeString(24);

  const isReturning = Boolean(prev.clientId);
  const params = new URLSearchParams({
    client_id: isReturning ? prev.clientId : "dynamic_agent_client",
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: OAUTH_SCOPE,
    resource: RESOURCE_URI,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
    state: oauthState,
    ext_agent_host_id: prev.extAgentHostId
  });

  if (isReturning) {
    if (prev.idToken) {
      params.set("id_token_hint", prev.idToken);
    }
  } else {
    params.set("agent_name_hint", AGENT_NAME_HINT);
  }

  const authorizeUrl = `${AUTHORIZE_ENDPOINT}?${params.toString()}`;
  const tab = await chrome.tabs.create({ url: authorizeUrl, active: true });
  const { code, issuedClientId } = await waitForLoopbackCallback(tab.id, oauthState);

  const effectiveClientId = issuedClientId || prev.clientId || "dynamic_agent_client";
  const tokenBody = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: effectiveClientId,
    code,
    code_verifier: codeVerifier,
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE_URI
  });

  const tokenRes = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenBody.toString()
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => "");
    throw new Error(`换取 OAuth Token 失败 (${tokenRes.status}): ${errText.slice(0, 240)}`);
  }

  const tokenData = await tokenRes.json();
  const finalClientId = tokenData.client_id || effectiveClientId;
  const idPayload = decodeJwtPayload(tokenData.id_token);

  const nextState = {
    extAgentHostId: prev.extAgentHostId,
    clientId: finalClientId === "dynamic_agent_client" ? "" : finalClientId,
    accessToken: tokenData.access_token || "",
    refreshToken: tokenData.refresh_token || "",
    idToken: tokenData.id_token || "",
    expiresAt: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
    scope: tokenData.scope || "",
    userEmail: idPayload?.email || "",
    userName: idPayload?.name || idPayload?.preferred_username || ""
  };

  await saveChatGptAuthState(nextState);
  return getPublicAuthSummary();
}

export async function getValidChatGptAccessToken(signal) {
  const s = await getChatGptAuthState();
  if (!s.accessToken && !s.refreshToken) {
    throw new Error("尚未登录 ChatGPT，请先在插件设置页点击「使用 ChatGPT 登录」。");
  }

  // 提前 2 分钟刷新，避免请求中途过期
  if (s.accessToken && s.expiresAt && Date.now() < s.expiresAt - 120000) {
    return s.accessToken;
  }

  if (!s.refreshToken) {
    throw new Error("ChatGPT 登录已过期，请重新点击「使用 ChatGPT 登录」。");
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: s.clientId || "dynamic_agent_client",
    refresh_token: s.refreshToken,
    resource: RESOURCE_URI
  });

  const res = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`刷新 ChatGPT 令牌失败 (${res.status})，请重新登录：${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const idPayload = decodeJwtPayload(data.id_token || s.idToken);
  const nextState = {
    ...s,
    accessToken: data.access_token || s.accessToken,
    refreshToken: data.refresh_token || s.refreshToken,
    idToken: data.id_token || s.idToken,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    scope: data.scope || s.scope,
    userEmail: idPayload?.email || s.userEmail,
    userName: idPayload?.name || s.userName
  };
  await saveChatGptAuthState(nextState);
  return nextState.accessToken;
}

export async function fetchChatGptModels() {
  const token = await getValidChatGptAccessToken();
  const res = await fetch(MODELS_ENDPOINT, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`
    }
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`获取 ChatGPT 可用模型失败 (${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = await res.json();
  // 官方 SIWC 文档返回 { models: [{ slug, display_name, visibility }] }，同时兼容 { data: [{ id }] }
  if (Array.isArray(data?.models)) {
    const visible = data.models.filter((m) => !m.visibility || m.visibility === "list");
    return visible.map((m) => ({
      slug: m.slug || m.id,
      displayName: m.display_name || m.slug || m.id
    }));
  }
  if (Array.isArray(data?.data)) {
    return data.data.map((m) => ({
      slug: m.id,
      displayName: m.id
    }));
  }
  return [];
}
