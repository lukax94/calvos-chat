export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:3333";

export type UserProfile = {
  id: string;
  username: string;
  display_name: string;
  displayName?: string;
  avatar_url?: string | null;
  status?: "online" | "offline";
};

export type ChannelItem = {
  id: string;
  server_id: string;
  name: string;
  type: string;
};

export type ServerItem = {
  id: string;
  name: string;
  icon_url?: string | null;
  owner_id: string;
  created_at: string;
  role?: string;
  channels: ChannelItem[];
};

export type DiscoverServerItem = {
  id: string;
  name: string;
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

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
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

export async function fetchMe(token: string) {
  return apiFetch<{ user: UserProfile }>("/auth/me", {}, token);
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
  return apiFetch<{ dmChannelId: string }>(
    "/dms",
    {
      method: "POST",
      body: JSON.stringify({ targetUserId }),
    },
    token
  );
}

export async function fetchServers(token: string) {
  return apiFetch<{ servers: ServerItem[] }>("/servers", {}, token);
}

export async function discoverServers(token: string) {
  return apiFetch<{ servers: DiscoverServerItem[] }>("/servers/discover", {}, token);
}

export async function createServer(token: string, name: string, iconUrl?: string) {
  return apiFetch<{ server: ServerItem }>(
    "/servers",
    {
      method: "POST",
      body: JSON.stringify({ name, iconUrl }),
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

export async function createChannel(token: string, serverId: string, name: string) {
  return apiFetch<{ channel: ChannelItem }>(
    `/servers/${encodeURIComponent(serverId)}/channels`,
    {
      method: "POST",
      body: JSON.stringify({ name }),
    },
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

export const api = {
  login: (payload: { email: string; password: string }) =>
    loginUser(payload.email, payload.password),
  register: registerUser,
  me: fetchMe,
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
  createServer: (name: string, token: string) => createServer(token, name),
  joinServer,
  getServerMembers: (serverId: string, token: string) => fetchServerMembers(token, serverId),
  addServerMember: (serverId: string, username: string, token: string) =>
    addServerMember(token, serverId, { username }),
  createChannel: (serverId: string, name: string, token: string) =>
    createChannel(token, serverId, name),
  getChannelMessages: (channelId: string, token: string) =>
    fetchChannelMessages(token, channelId),
  editChannelMessage: (channelId: string, messageId: string, content: string, token: string) =>
    editChannelMessage(token, channelId, messageId, content),
  deleteChannelMessage: (channelId: string, messageId: string, token: string) =>
    deleteChannelMessage(token, channelId, messageId),
};