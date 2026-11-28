const API_URL = import.meta.env.VITE_API_URL || "http://localhost:4000";

export interface UserProfile {
  id: string;
  email?: string;
  username: string;
  display_name?: string;
  displayName?: string;
  avatar_url?: string | null;
  status: "online" | "idle" | "dnd" | "offline";
}

export interface FriendItem {
  friendship_id: string;
  id?: string;
  requester_id?: string;
  addressee_id?: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  status: "online" | "idle" | "dnd" | "offline";
}

export interface DmParticipant {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  status: string;
}

export interface DmChannelSummary {
  dm_channel_id: string;
  created_at: string;
  participants: DmParticipant[];
}

export interface ChatMessage {
  id: string;
  dm_channel_id: string;
  author_id: string;
  content: string;
  edited_at: string | null;
  created_at: string;
}

export interface ServerChannel {
  id: string;
  server_id: string;
  name: string;
  type: "text" | "voice";
}

export interface ServerItem {
  id: string;
  name: string;
  icon_url: string | null;
  owner_id: string;
  role: string;
  channels: ServerChannel[];
}

export interface DiscoverServerItem {
  id: string;
  name: string;
  owner_id: string;
  member_count: number;
  is_member: boolean;
}

export interface ServerMemberItem {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  status: "online" | "idle" | "dnd" | "offline";
  role: "owner" | "member" | string;
  joined_at: string;
}

export interface ChannelMessage {
  id: string;
  channel_id: string;
  author_id: string;
  author_username: string;
  author_display_name: string;
  content: string;
  edited_at: string | null;
  created_at: string;
}

async function request<T>(path: string, options: RequestInit = {}, token?: string): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Erro HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  register(payload: { email: string; username: string; displayName: string; password: string }) {
    return request<{ user: UserProfile; token: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  login(payload: { email: string; password: string }) {
    return request<{ user: UserProfile; token: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  me(token: string) {
    return request<{ user: UserProfile }>("/auth/me", {}, token);
  },

  searchUsers(q: string, token: string) {
    return request<{ users: UserProfile[] }>(
      `/users/search?q=${encodeURIComponent(q)}`,
      {},
      token
    );
  },

  getFriends(token: string) {
    return request<{
      friends: FriendItem[];
      incoming: FriendItem[];
      outgoing: FriendItem[];
    }>("/friends", {}, token);
  },

  sendFriendRequest(username: string, token: string) {
    return request(
      "/friends/request",
      {
        method: "POST",
        body: JSON.stringify({ username }),
      },
      token
    );
  },

  acceptFriendRequest(friendshipId: string, token: string) {
    return request(`/friends/${friendshipId}/accept`, { method: "POST" }, token);
  },

  declineFriendRequest(friendshipId: string, token: string) {
    return request(`/friends/${friendshipId}/decline`, { method: "POST" }, token);
  },

  listDms(token: string) {
    return request<{ dms: DmChannelSummary[] }>("/dms", {}, token);
  },

  openOrCreateDm(targetUserId: string, token: string) {
    return request<{ dmChannelId: string; created: boolean }>(
      "/dms",
      {
        method: "POST",
        body: JSON.stringify({ targetUserId }),
      },
      token
    );
  },

  getDmMessages(dmId: string, token: string) {
    return request<{ messages: ChatMessage[] }>(`/dms/${dmId}/messages`, {}, token);
  },

  listServers(token: string) {
    return request<{ servers: ServerItem[] }>("/servers", {}, token);
  },

  discoverServers(token: string) {
    return request<{ servers: DiscoverServerItem[] }>("/servers/discover", {}, token);
  },

  createServer(name: string, token: string) {
    return request<{ server: ServerItem }>(
      "/servers",
      {
        method: "POST",
        body: JSON.stringify({ name }),
      },
      token
    );
  },

  joinServer(serverId: string, token: string) {
    return request<{ joined: boolean; serverId: string }>(
      `/servers/${serverId}/join`,
      { method: "POST" },
      token
    );
  },

  getServerMembers(serverId: string, token: string) {
    return request<{ members: ServerMemberItem[] }>(
      `/servers/${serverId}/members`,
      {},
      token
    );
  },

  addServerMember(serverId: string, username: string, token: string) {
    return request<{ member: ServerMemberItem }>(
      `/servers/${serverId}/members`,
      {
        method: "POST",
        body: JSON.stringify({ username }),
      },
      token
    );
  },

  createChannel(serverId: string, name: string, token: string) {
    return request<{ channel: ServerChannel }>(
      `/servers/${serverId}/channels`,
      {
        method: "POST",
        body: JSON.stringify({ name }),
      },
      token
    );
  },

  getChannelMessages(channelId: string, token: string) {
    return request<{ messages: ChannelMessage[] }>(
      `/channels/${channelId}/messages`,
      {},
      token
    );
  },
};