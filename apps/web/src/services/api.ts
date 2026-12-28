export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3333";

export type UserProfile = {
  id: string;
  username: string;
  display_name: string;
  displayName?: string;
  avatar_url?: string | null;
  status?: "online" | "offline";
};

export type ChannelType = "text" | "voice";

export type ChannelItem = {
  id: string;
  server_id: string;
  name: string;
  type: ChannelType | string;
};

export type ServerItem = {
  id: string;
  name: string;
  icon_url?: string | null;
  owner_id: string;
  created_at: string;
  role?: string;
  temp_ban_reason?: string | null;
  temp_ban_expires_at?: string | null;
  channels: ChannelItem[];
};

export type DiscoverServerItem = {
  id: string;
  name: string;
  icon_url?: string | null;
  owner_id?: string;
  member_count: number;
  is_member: boolean;
};

export type ServerMemberItem = {
  id: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  status: "online" | "offline";
  role: string;
  joined_at: string;
};

export type ServerBanItem = {
  id: string;
  server_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  reason?: string | null;
  expires_at?: string | null;
  created_at: string;
};

export type DmParticipant = {
  id: string;
  username: string;
  display_name?: string;
  displayName?: string;
  avatar_url?: string | null;
  status?: "online" | "offline";
};

export type DmItem = {
  id: string;
  dm_channel_id?: string;
  created_at: string;
  participants: DmParticipant[];
};

export type DmChannelSummary = DmItem & {
  dm_channel_id: string;
};

export type FriendItem = {
  friendship_id: string;
  id?: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  status?: "online" | "offline";
};

export type ChatMessageItem = {
  id: string;
  channel_id?: string;
  dm_id?: string;
  dm_channel_id?: string;
  author_id?: string;
  sender_id?: string;
  author_username?: string;
  author_display_name?: string;
  content: string;
  edited_at?: string | null;
  created_at: string;
};

export type ChatMessage = ChatMessageItem;
export type ChannelMessage = ChatMessageItem;

type OpenDmResponse = {
  dmChannelId?: string;
  dm_channel_id?: string;
  id?: string;
  dm?: {
    id?: string;
    dm_channel_id?: string;
    dmChannelId?: string;
  };
};

async function apiFetch<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };

  if (init.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
  });

  const rawText = await res.text().catch(() => "");
  let data: Record<string, unknown> = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      data = { message: rawText };
    }
  }

  if (!res.ok) {
    const errMsg =
      (typeof data.error === "string" && data.error) ||
      (typeof data.message === "string" && data.message) ||
      `Erro HTTP ${res.status}`;
    throw new Error(errMsg);
  }

  return data as T;
}

export async function loginUser(login: string, password: string) {
  return apiFetch<{ token: string; user: UserProfile }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ login, email: login, password }),
  });
}

export async function registerUser(payload: {
  username: string;
  email: string;
  displayName: string;
  password: string;
}) {
  return apiFetch<{ token: string; user: UserProfile }>("/auth/register", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function forgotPassword(email: string) {
  return apiFetch<{ ok: boolean; message: string }>("/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function resetPassword(token: string, password: string) {
  return apiFetch<{ ok: boolean; message: string }>("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, password }),
  });
}

export async function fetchMe(token: string) {
  return apiFetch<{ user: UserProfile }>("/auth/me", {}, token);
}

export async function updateAvatar(avatarUrl: string | null, token: string) {
  return apiFetch<{ user: UserProfile }>(
    "/users/me/avatar",
    {
      method: "PATCH",
      body: JSON.stringify({ avatarUrl }),
    },
    token
  );
}

export async function fetchFriends(token: string) {
  return apiFetch<{ friends: FriendItem[]; incoming: FriendItem[] }>("/friends", {}, token);
}

export async function sendFriendRequest(username: string, token: string) {
  return apiFetch<{ ok?: boolean }>(
    "/friends/request",
    {
      method: "POST",
      body: JSON.stringify({ username }),
    },
    token
  );
}

export async function acceptFriendRequest(friendshipId: string, token: string) {
  return apiFetch<{ ok?: boolean }>(
    `/friends/${encodeURIComponent(friendshipId)}/accept`,
    { method: "POST" },
    token
  );
}

export async function declineFriendRequest(friendshipId: string, token: string) {
  return apiFetch<{ ok?: boolean }>(
    `/friends/${encodeURIComponent(friendshipId)}/decline`,
    { method: "POST" },
    token
  );
}

export async function searchUsers(query: string, token: string) {
  return apiFetch<{ users: UserProfile[] }>(
    `/users/search?q=${encodeURIComponent(query)}`,
    {},
    token
  );
}

export async function openOrCreateDm(targetUserId: string, token: string) {
  const res = await apiFetch<OpenDmResponse>(
    "/dms",
    {
      method: "POST",
      body: JSON.stringify({ targetUserId, userId: targetUserId }),
    },
    token
  );

  const dmChannelId =
    res.dmChannelId ||
    res.dm_channel_id ||
    res.dm?.dmChannelId ||
    res.dm?.dm_channel_id ||
    res.dm?.id ||
    res.id ||
    "";

  return {
    ...res,
    dmChannelId,
  };
}

export async function fetchServers(token: string) {
  return apiFetch<{ servers: ServerItem[] }>("/servers", {}, token);
}

export async function discoverServers(token: string) {
  return apiFetch<{ servers: DiscoverServerItem[] }>("/servers/discover", {}, token);
}

export async function createServer(token: string, name: string, iconUrl?: string | null) {
  return apiFetch<{ server: ServerItem }>(
    "/servers",
    {
      method: "POST",
      body: JSON.stringify({ name, iconUrl }),
    },
    token
  );
}

export async function updateServerSettings(
  token: string,
  serverId: string,
  payload: { name?: string; iconUrl?: string | null }
) {
  return apiFetch<{ server: ServerItem }>(
    `/servers/${encodeURIComponent(serverId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
    token
  );
}

export async function joinServer(serverId: string, token: string) {
  return apiFetch<{ joined?: boolean; serverId?: string }>(
    `/servers/${encodeURIComponent(serverId)}/join`,
    { method: "POST" },
    token
  );
}

export async function createChannel(
  token: string,
  serverId: string,
  name: string,
  type: ChannelType = "text"
) {
  return apiFetch<{ channel: ChannelItem }>(
    `/servers/${encodeURIComponent(serverId)}/channels`,
    {
      method: "POST",
      body: JSON.stringify({ name, type }),
    },
    token
  );
}

export async function updateChannelName(
  token: string,
  serverId: string,
  channelId: string,
  name: string
) {
  return apiFetch<{ channel: ChannelItem }>(
    `/servers/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name }),
    },
    token
  );
}

export async function deleteChannel(token: string, serverId: string, channelId: string) {
  return apiFetch<{ deleted: boolean; channelId: string }>(
    `/servers/${encodeURIComponent(serverId)}/channels/${encodeURIComponent(channelId)}`,
    { method: "DELETE" },
    token
  );
}

export async function fetchServerMembers(token: string, serverId: string) {
  return apiFetch<{ members: ServerMemberItem[] }>(
    `/servers/${encodeURIComponent(serverId)}/members`,
    {},
    token
  );
}

export async function addServerMember(
  token: string,
  serverId: string,
  payload: { username?: string; targetUserId?: string }
) {
  return apiFetch<{ member: ServerMemberItem }>(
    `/servers/${encodeURIComponent(serverId)}/members`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    token
  );
}

export async function fetchServerBans(token: string, serverId: string) {
  return apiFetch<{ bans: ServerBanItem[] }>(
    `/servers/${encodeURIComponent(serverId)}/bans`,
    {},
    token
  );
}

export async function banServerMember(
  token: string,
  serverId: string,
  payload: { targetUserId: string; reason?: string | null; durationMinutes?: number | null }
) {
  return apiFetch<{ ban: ServerBanItem }>(
    `/servers/${encodeURIComponent(serverId)}/bans`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    token
  );
}

export async function unbanServerMember(token: string, serverId: string, userId: string) {
  return apiFetch<{ unbanned: boolean }>(
    `/servers/${encodeURIComponent(serverId)}/bans/${encodeURIComponent(userId)}`,
    { method: "DELETE" },
    token
  );
}

export async function fetchChannelMessages(token: string, channelId: string, limit = 50) {
  return apiFetch<{ messages: ChatMessageItem[] }>(
    `/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`,
    {},
    token
  );
}

export async function editChannelMessage(
  token: string,
  channelId: string,
  messageId: string,
  content: string
) {
  const res = await apiFetch<{ message: ChatMessageItem }>(
    `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ content }),
    },
    token
  );
  return res.message;
}

export async function deleteChannelMessage(
  token: string,
  channelId: string,
  messageId: string
) {
  return apiFetch<{ deleted: boolean; id: string; channelId: string }>(
    `/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "DELETE",
    },
    token
  );
}

export async function fetchDms(token: string) {
  const res = await apiFetch<{ dms: DmItem[] }>("/dms", {}, token);
  const normalized: DmChannelSummary[] = (res.dms || []).map((d) => ({
    ...d,
    dm_channel_id: d.dm_channel_id || d.id,
  }));
  return { dms: normalized };
}

export async function fetchDmMessages(token: string, dmId: string, limit = 50) {
  return apiFetch<{ messages: ChatMessageItem[] }>(
    `/dms/${encodeURIComponent(dmId)}/messages?limit=${limit}`,
    {},
    token
  );
}

export async function editDmMessage(
  token: string,
  dmId: string,
  messageId: string,
  content: string
) {
  const res = await apiFetch<{ message: ChatMessageItem }>(
    `/dms/${encodeURIComponent(dmId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ content }),
    },
    token
  );
  return res.message;
}

export async function deleteDmMessage(token: string, dmId: string, messageId: string) {
  return apiFetch<{ deleted: boolean; id: string; dmId: string }>(
    `/dms/${encodeURIComponent(dmId)}/messages/${encodeURIComponent(messageId)}`,
    {
      method: "DELETE",
    },
    token
  );
}

export async function deleteServer(token: string, serverId: string) {
  return apiFetch<{ deleted: boolean; serverId: string }>(
    `/servers/${encodeURIComponent(serverId)}`,
    { method: "DELETE" },
    token
  );
}

export async function leaveServer(token: string, serverId: string) {
  return apiFetch<{ left: boolean; serverId: string }>(
    `/servers/${encodeURIComponent(serverId)}/leave`,
    { method: "POST" },
    token
  );
}

export async function updateServerMemberRole(
  token: string,
  serverId: string,
  userId: string,
  role: "admin" | "moderator" | "member"
) {
  return apiFetch<{ member: ServerMemberItem }>(
    `/servers/${encodeURIComponent(serverId)}/members/${encodeURIComponent(userId)}/role`,
    {
      method: "PATCH",
      body: JSON.stringify({ role }),
    },
    token
  );
}

export const api = {
  login: (payload: { email: string; password: string }) =>
    loginUser(payload.email, payload.password),
  register: registerUser,
  forgotPassword,
  resetPassword,
  me: fetchMe,
  updateAvatar: (avatarUrl: string | null, token: string) => updateAvatar(avatarUrl, token),
  getFriends: fetchFriends,
  sendFriendRequest,
  acceptFriendRequest,
  declineFriendRequest,
  searchUsers,
  openOrCreateDm,
  listDms: fetchDms,
  getDmMessages: (dmId: string, token: string) => fetchDmMessages(token, dmId),
  editDmMessage: (dmId: string, messageId: string, content: string, token: string) =>
    editDmMessage(token, dmId, messageId, content),
  deleteDmMessage: (dmId: string, messageId: string, token: string) =>
    deleteDmMessage(token, dmId, messageId),
  listServers: fetchServers,
  discoverServers,
  createServer: (name: string, token: string, iconUrl?: string | null) =>
    createServer(token, name, iconUrl),
  updateServerSettings: (
    serverId: string,
    payload: { name?: string; iconUrl?: string | null },
    token: string
  ) => updateServerSettings(token, serverId, payload),
  joinServer,
  getServerMembers: (serverId: string, token: string) => fetchServerMembers(token, serverId),
  addServerMember: (serverId: string, username: string, token: string) =>
    addServerMember(token, serverId, { username }),
  createChannel: (serverId: string, name: string, token: string, type: ChannelType = "text") =>
    createChannel(token, serverId, name, type),
  updateChannelName: (serverId: string, channelId: string, name: string, token: string) =>
    updateChannelName(token, serverId, channelId, name),
  deleteChannel: (serverId: string, channelId: string, token: string) =>
    deleteChannel(token, serverId, channelId),
  getServerBans: (serverId: string, token: string) => fetchServerBans(token, serverId),
  banServerMember: (
    serverId: string,
    payload: { targetUserId: string; reason?: string | null; durationMinutes?: number | null },
    token: string
  ) => banServerMember(token, serverId, payload),
  unbanServerMember: (serverId: string, userId: string, token: string) =>
    unbanServerMember(token, serverId, userId),
  getChannelMessages: (channelId: string, token: string) =>
    fetchChannelMessages(token, channelId),
  editChannelMessage: (channelId: string, messageId: string, content: string, token: string) =>
    editChannelMessage(token, channelId, messageId, content),
  deleteChannelMessage: (channelId: string, messageId: string, token: string) =>
    deleteChannelMessage(token, channelId, messageId),
  deleteServer: (serverId: string, token: string) => deleteServer(token, serverId),
  leaveServer: (serverId: string, token: string) => leaveServer(token, serverId),
  updateServerMemberRole: (
    serverId: string,
    userId: string,
    role: "admin" | "moderator" | "member",
    token: string
  ) => updateServerMemberRole(token, serverId, userId, role),
};